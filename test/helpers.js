/**
 * Local stand-ins for the outside world, so the whole send pipeline can be
 * exercised without touching a real mailbox:
 *
 *   - a minimal SMTP server that accepts any login and keeps every message;
 *   - one HTTP server that answers as Google's and Microsoft's sign-in and
 *     mail endpoints.
 */
import http from 'node:http';
import net from 'node:net';

const CRLF = '\r\n';

/**
 * A tiny SMTP server: no TLS, any username and password, every message kept.
 *
 * `rejectAddresses` and `refuseLoginFor` are live lists: add an address or a
 * login to make the sink refuse it from then on, remove it to accept again.
 */
export function startSmtpSink({ port = 0 } = {}) {
    const messages = [];
    const logins = [];
    const rejectAddresses = [];
    const refuseLoginFor = [];
    /** Addresses the sink refuses with a spam/policy answer, like Comcast does. */
    const policyRefuseAddresses = [];
    const server = net.createServer((socket) => {
        let buffer = '';
        let inData = false;
        let current = null;
        let awaiting = null;

        const write = (line) => socket.write(line + CRLF);

        const handle = (line) => {
            if (inData) {
                if (line === '.') {
                    inData = false;
                    messages.push({ ...current, receivedAt: Date.now() });
                    current = null;
                    write('250 2.0.0 OK: queued as SINK' + messages.length);
                } else {
                    current.raw += line + '\n';
                }
                return;
            }
            if (awaiting) {
                const { field } = awaiting;
                awaiting = null;
                if (field === 'user') {
                    current.authUser = Buffer.from(line, 'base64').toString('utf8');
                    awaiting = { field: 'pass' };
                    write('334 UGFzc3dvcmQ6');
                } else {
                    const password = Buffer.from(line, 'base64').toString('utf8');
                    logins.push({ user: current.authUser, password });
                    if (refuseLoginFor.includes(current.authUser)) write('535 5.7.8 Authentication Required: Bad username or password');
                    else write('235 2.7.0 Authentication successful');
                }
                return;
            }

            const space = line.indexOf(' ');
            const command = (space < 0 ? line : line.slice(0, space)).toUpperCase();
            const arg = space < 0 ? '' : line.slice(space + 1);

            switch (command) {
                case 'EHLO':
                    write('250-sink.local');
                    write('250-AUTH PLAIN LOGIN');
                    write('250 OK');
                    break;
                case 'HELO':
                    write('250 sink.local');
                    break;
                case 'AUTH': {
                    const [mechanism, initial] = arg.split(' ');
                    if (mechanism === 'PLAIN' && initial) {
                        const [, user, password] = Buffer.from(initial, 'base64').toString('utf8').split('\0');
                        logins.push({ user, password });
                        write(refuseLoginFor.includes(user) ? '535 5.7.8 Authentication Required: Bad username or password' : '235 2.7.0 Authentication successful');
                    } else if (mechanism === 'LOGIN') {
                        awaiting = { field: 'user' };
                        write('334 VXNlcm5hbWU6');
                    } else {
                        write('504 Unrecognized authentication type');
                    }
                    break;
                }
                case 'MAIL':
                    current = { from: arg.replace(/^FROM:/i, '').trim(), to: [], raw: '', rejected: [] };
                    write('250 2.1.0 OK');
                    break;
                case 'RCPT': {
                    const address = arg.replace(/^TO:/i, '').replace(/[<>]/g, '').trim();
                    if (policyRefuseAddresses.includes(address)) {
                        current.rejected.push(address);
                        write('552 5.2.0 XP5fxiBc312yGXP5fxBabr Prohibited by policy');
                    } else if (rejectAddresses.includes(address)) {
                        current.rejected.push(address);
                        write(`550 5.1.1 <${address}>: Recipient address rejected: User unknown in local recipient table`);
                    } else {
                        current.to.push(address);
                        write('250 2.1.5 OK');
                    }
                    break;
                }
                case 'DATA':
                    if (!current.to.length) {
                        write('554 5.5.1 Error: no valid recipients');
                        break;
                    }
                    inData = true;
                    write('354 End data with <CR><LF>.<CR><LF>');
                    break;
                case 'RSET':
                    current = null;
                    write('250 2.0.0 OK');
                    break;
                case 'QUIT':
                    write('221 2.0.0 Bye');
                    socket.end();
                    break;
                case 'STARTTLS':
                    write('454 TLS not available');
                    break;
                default:
                    write('250 2.0.0 OK');
            }
        };

        socket.on('data', (chunk) => {
            buffer += chunk.toString('utf8');
            let end;
            while ((end = buffer.indexOf(CRLF)) >= 0) {
                const line = buffer.slice(0, end);
                buffer = buffer.slice(end + CRLF.length);
                if (line) handle(line);
            }
        });
        socket.on('error', () => {});
        write('220 sink.local ESMTP ready');
    });

    return new Promise((resolve) => {
        server.listen(port, '127.0.0.1', () => {
            resolve({
                port: server.address().port,
                messages,
                logins,
                rejectAddresses,
                refuseLoginFor,
                policyRefuseAddresses,
                messageFor: (address) => messages.find((message) => message.to.includes(address)),
                close: () => new Promise((done) => server.close(done)),
            });
        });
    });
}

/** Extract a header from a raw message. */
export function header(raw, name) {
    const match = String(raw).match(new RegExp(`^${name}:\\s*(.*)$`, 'mi'));
    return match ? match[1].trim() : null;
}

/**
 * Answers as Google and Microsoft: their sign-in pages, token endpoints and
 * mail APIs. Everything it is asked can be made to fail on demand through
 * `control`. No real account is ever involved.
 */
export function startFakeProviders() {
    const control = {
        /** Refresh tokens that Google / Microsoft will refuse. */
        revoked: new Set(),
        /** Access tokens that are rejected once, as an expired one would be. */
        staleOnce: new Set(),
        /** Inbox addresses whose Graph sendMail is refused. */
        graphRefuse: new Set(),
        /** Addresses that Graph answers "recipient not found" for. */
        graphNoRecipient: new Set(),
        /** The account that "signs in": google gives { email, name }, microsoft { mail, userPrincipalName, displayName }. */
        googleAccount: { email: 'person@gmail.com', name: 'Google Person', verified_email: true },
        microsoftAccount: { mail: 'teacher@school.edu', userPrincipalName: 'teacher@school.edu', displayName: 'School Teacher' },
        /** Sign-in services whose page says this app's return address is not registered. */
        mismatch: new Set(),
        /** Sign-in services that leave the lasting sign-in out of the answer. */
        noRefreshToken: new Set(),
        /** Sign-in services whose token covers the identity only, without permission to send. */
        noSendScope: new Set(),
        /** Codes the token endpoint refuses. */
        badCodes: new Set(),
        /** Bounce notices the fake Gmail inbox holds: { to, code?, subject? }. */
        gmailBounces: [],
        /** The code the fake sign-in page hands back. */
        nextCode: { google: 'google-code-1', microsoft: 'microsoft-code-1' },
    };
    const seen = { googleTokens: [], googleSends: [], microsoftTokens: [], microsoftSends: [], codeExchanges: [], signins: [] };
    let counter = 0;

    const SIGNIN = {
        google: { page: '/google/auth', submit: '/google/signin', name: 'Google', account: () => control.googleAccount.email },
        microsoft: { page: '/ms/common/oauth2/v2.0/authorize', submit: '/ms/signin', name: 'Microsoft', account: () => control.microsoftAccount.mail },
    };

    /** The page a person sees before signing in, with a way to go on and a way to cancel. */
    function signinPage(provider, url, res) {
        const forward = ['redirect_uri', 'state', 'code_challenge']
            .map((key) => `${key}=${encodeURIComponent(url.searchParams.get(key) || '')}`)
            .join('&');
        const back = url.searchParams.get('redirect_uri');
        const state = encodeURIComponent(url.searchParams.get('state') || '');
        const html = (text) => {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(`<!doctype html><html><body style="font-family:sans-serif;padding:40px">${text}</body></html>`);
        };
        if (control.mismatch.has(provider)) {
            return html(
                provider === 'google'
                    ? '<h2>Error 400: redirect_uri_mismatch</h2><p>You can\'t sign in to this app because it doesn\'t comply with Google\'s OAuth 2.0 policy.</p>'
                    : "<h2>Sign-in error</h2><p>AADSTS50011: The redirect URI specified in the request does not match the redirect URIs configured for the application.</p>",
            );
        }
        seen.signins.push(provider);
        html(
            `<h2>Sign in with ${SIGNIN[provider].name} (test stand-in)</h2><p>No real account is involved.</p>` +
                `<p><a id="signin" href="${SIGNIN[provider].submit}?${forward}">Sign in as ${SIGNIN[provider].account()}</a></p>` +
                `<p><a id="cancel" href="${back}?error=access_denied&state=${state}">Cancel</a></p>`,
        );
    }

    const server = http.createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks).toString('utf8');
        const json = (status, value) => {
            res.writeHead(status, { 'Content-Type': 'application/json' });
            res.end(value === undefined ? '' : JSON.stringify(value));
        };
        const redirect = (location) => {
            res.writeHead(302, { Location: location });
            res.end();
        };
        const url = new URL(req.url, 'http://local');
        const { pathname } = url;
        const bearer = String(req.headers.authorization || '').replace(/^Bearer /, '');

        // ── sign-in pages ──────────────────────────────────────────────
        for (const provider of ['google', 'microsoft']) {
            if (pathname === SIGNIN[provider].page) return signinPage(provider, url, res);
            if (pathname === SIGNIN[provider].submit) {
                const back = new URL(url.searchParams.get('redirect_uri'));
                back.searchParams.set('code', control.nextCode[provider]);
                back.searchParams.set('state', url.searchParams.get('state') || '');
                return redirect(back.toString());
            }
        }

        if (pathname === '/google/userinfo') {
            if (!bearer.startsWith('ga-')) return json(401, { error: 'invalid_token' });
            return json(200, control.googleAccount);
        }

        if (pathname === '/graph/v1.0/me') {
            if (!bearer.startsWith('ms-')) return json(401, { error: { code: 'InvalidAuthenticationToken' } });
            return json(200, control.microsoftAccount);
        }

        // ── token endpoints ───────────────────────────────────────────
        if (pathname === '/google/token' || pathname === '/ms/common/oauth2/v2.0/token') {
            const provider = pathname === '/google/token' ? 'google' : 'microsoft';
            const form = new URLSearchParams(body);
            const goodClient =
                form.get('client_id') === (provider === 'google' ? 'google-client' : 'microsoft-client') &&
                form.get('client_secret') === (provider === 'google' ? 'google-secret' : 'microsoft-secret');

            // What the answer says was allowed, the way real services do.
            const scopeOf = () =>
                control.noSendScope.has(provider)
                    ? provider === 'google'
                        ? 'openid https://www.googleapis.com/auth/userinfo.email'
                        : 'https://graph.microsoft.com/User.Read offline_access openid profile'
                    : provider === 'google'
                        ? 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.send'
                        : 'https://graph.microsoft.com/Mail.Send https://graph.microsoft.com/User.Read offline_access openid profile';

            if (form.get('grant_type') === 'authorization_code') {
                seen.codeExchanges.push({
                    provider,
                    code: form.get('code'),
                    redirectUri: form.get('redirect_uri'),
                    hasVerifier: Boolean(form.get('code_verifier')),
                });
                if (!goodClient) {
                    return json(400, provider === 'google' ? { error: 'invalid_client' } : { error: 'invalid_client', error_description: 'AADSTS700027: The client assertion failed.' });
                }
                if (control.badCodes.has(form.get('code'))) {
                    return json(400, { error: 'invalid_grant', error_description: 'The provided value for the code is not valid.' });
                }
                const answer = { access_token: `${provider === 'google' ? 'ga' : 'ms'}-${(counter += 1)}`, expires_in: 3599, token_type: 'Bearer', scope: scopeOf() };
                if (!control.noRefreshToken.has(provider)) answer.refresh_token = provider === 'google' ? `grt-${form.get('code')}` : `mrt-${counter}`;
                return json(200, answer);
            }

            seen[provider === 'google' ? 'googleTokens' : 'microsoftTokens'].push({ refreshToken: form.get('refresh_token'), clientId: form.get('client_id'), secret: form.get('client_secret') });
            if (!goodClient) {
                return json(400, provider === 'google' ? { error: 'invalid_client' } : { error: 'invalid_client', error_description: 'AADSTS7000215: Invalid client secret is provided.' });
            }
            if (control.revoked.has(form.get('refresh_token'))) {
                return json(400, {
                    error: 'invalid_grant',
                    error_description: provider === 'google' ? 'Token has been expired or revoked.' : "AADSTS70000: The provided value for the 'refresh_token' is not valid.",
                });
            }
            // Microsoft hands back a new refresh token on every use.
            const answer = { access_token: `${provider === 'google' ? 'ga' : 'ms'}-${(counter += 1)}`, expires_in: provider === 'google' ? 3600 : 3599, token_type: 'Bearer', scope: scopeOf() };
            if (provider === 'microsoft') answer.refresh_token = `mrt-${counter}`;
            return json(200, answer);
        }

        // The bounce scanner's two reads: the search, and one message.
        if (pathname === '/google/gmail/v1/users/me/messages' && req.method === 'GET') {
            if (!bearer.startsWith('ga-')) return json(401, { error: { code: 401, message: 'Invalid Credentials' } });
            // The search's "after:" is honoured, the way Gmail would.
            const after = Number(url.searchParams.get('q')?.match(/after:(\d+)/)?.[1] || 0) * 1000;
            const visible = control.gmailBounces.filter((bounce) => (bounce.at ?? Date.now()) > after);
            return json(200, { messages: visible.map((bounce, index) => ({ id: `bounce-${index}` })), resultSizeEstimate: visible.length });
        }
        const bounceRead = pathname.match(/^\/google\/gmail\/v1\/users\/me\/messages\/bounce-(\d+)$/);
        if (bounceRead && req.method === 'GET') {
            const bounce = control.gmailBounces[Number(bounceRead[1])];
            if (!bounce) return json(404, { error: { code: 404, message: 'Not Found' } });
            const code = bounce.code || '552 5.2.0 XP5fxiBc312yGXP5fxBabr Prohibited by policy';
            const text = `Your message to ${bounce.to} has been blocked. See technical details below for more information.\nThe response from the remote server was:\n\n${code}`;
            return json(200, {
                id: `bounce-${bounceRead[1]}`,
                internalDate: String(bounce.at ?? Date.now()),
                payload: {
                    headers: [
                        { name: 'From', value: 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>' },
                        { name: 'Subject', value: bounce.subject || 'Delivery Status Notification (Failure)' },
                        { name: 'To', value: bearer },
                    ],
                    parts: [{ mimeType: 'text/plain', body: { data: Buffer.from(text).toString('base64url') } }],
                },
            });
        }

        if (pathname === '/google/gmail/v1/users/me/messages/send') {
            if (control.staleOnce.has(bearer)) {
                control.staleOnce.delete(bearer);
                return json(401, { error: { code: 401, message: 'Invalid Credentials', errors: [{ reason: 'authError', domain: 'global', message: 'Invalid Credentials' }] } });
            }
            if (!bearer.startsWith('ga-')) {
                return json(401, { error: { code: 401, message: 'Invalid Credentials', errors: [{ reason: 'authError', domain: 'global' }] } });
            }
            const { raw } = JSON.parse(body);
            seen.googleSends.push({ token: bearer, raw: Buffer.from(raw, 'base64url').toString('utf8'), at: Date.now() });
            return json(200, { id: `gmail-${seen.googleSends.length}`, threadId: `thread-${seen.googleSends.length}` });
        }

        if (pathname === '/graph/v1.0/me/sendMail') {
            if (control.staleOnce.has(bearer)) {
                control.staleOnce.delete(bearer);
                return json(401, { error: { code: 'InvalidAuthenticationToken', message: 'Access token has expired.' } });
            }
            const payload = JSON.parse(body);
            const from = payload.message?.from?.emailAddress?.address;
            const to = payload.message?.toRecipients?.[0]?.emailAddress?.address;
            seen.microsoftSends.push({ token: bearer, from, to, payload, at: Date.now() });
            if (control.graphNoRecipient.has(to)) {
                return json(550, { error: { code: 'ErrorMailRecipientNotFound', message: `The recipient ${to} wasn't found by sender address validation.` } });
            }
            if (control.graphRefuse.has(from)) {
                return json(403, { error: { code: 'ErrorSendAsDenied', message: 'SendAsDenied; the account does not have permission to send as this address.' } });
            }
            return json(202);
        }

        json(404, { error: `no route for ${pathname}` });
    });

    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            const base = `http://127.0.0.1:${port}`;
            resolve({
                base,
                control,
                seen,
                close: () => new Promise((done) => server.close(done)),
                /** The whole service goes away, as when this computer loses its connection, and comes back on the same address. */
                async down() {
                    const closed = new Promise((done) => server.close(done));
                    server.closeAllConnections();
                    await closed;
                },
                up: () => new Promise((done) => server.listen(port, '127.0.0.1', done)),
            });
        });
    });
}
