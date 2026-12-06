import { authorizeAddress, callbackAddress, createProofKey, createSigninState, explainSigninError, hasGrantedScope, readSigninPage } from '../lib/oauth.js';
import { cleanEmail } from '../lib/validate.js';

const PROVIDER_NAMES = { google: 'Google', microsoft: 'Microsoft' };
/** How the app stores each kind of inbox. */
const SENDER_KIND = { google: 'gmail', microsoft: 'outlook' };
/** A sign-in started but not finished is forgotten after this. */
const SIGNIN_LIFETIME_MS = 10 * 60 * 1000;
/** How long the answer of "is the app's return address registered?" is trusted. */
const SETUP_CHECK_TTL_MS = 10 * 60 * 1000;

/** A sign-in that cannot be completed, with the reason to show. */
class SignInFailure extends Error {
    constructor(kind, reason) {
        super(reason);
        this.kind = kind;
    }
}

/**
 * Adding an inbox by signing in to it, through this app's own Google and
 * Microsoft sign-in apps:
 *
 *   1. the browser is sent to the sign-in page, with a one-time secret;
 *   2. it comes back to /connect/<provider>/callback with a code;
 *   3. the code is exchanged, with that secret, for a lasting sign-in;
 *   4. the address of the account is read, and the inbox is saved.
 *
 * Nothing is sent. The app asks for permission to send, to know the address it
 * just signed in to, and to read bounce notices so refused addresses can be
 * blocked. Nothing else is read.
 */
export function createConnectService({ config, app, vault, logger = console, fetchImpl = fetch, checkTtlMs = SETUP_CHECK_TTL_MS }) {
    /** state → what is needed to finish that sign-in. */
    const pending = new Map();
    const setupChecks = new Map();

    const forgetExpired = () => {
        const now = Date.now();
        for (const [state, attempt] of pending) if (attempt.expiresAt < now) pending.delete(state);
    };

    async function readJson(provider, url, options) {
        let response;
        try {
            response = await fetchImpl(url, { ...options, signal: AbortSignal.timeout(20000) });
        } catch (err) {
            throw new SignInFailure('network', `${PROVIDER_NAMES[provider]} could not be reached (${err.message}).`);
        }
        return { ok: response.ok, status: response.status, body: await response.json().catch(() => ({})) };
    }

    /** Where a code is exchanged for a sign-in. */
    const tokenEndpoint = (settings, provider) => (provider === 'google' ? settings.tokenUrl : `${settings.authBase}/${settings.tenant}/oauth2/v2.0/token`);

    /** Step 1: where the browser should be sent. */
    function begin(provider) {
        const settings = config[provider];
        const name = PROVIDER_NAMES[provider];
        if (!settings.clientId || !settings.clientSecret) {
            throw new SignInFailure('app', `The ${name} app is not configured in .env, so inboxes cannot sign in with ${name}.`);
        }
        forgetExpired();
        const { verifier, challenge } = createProofKey();
        const state = createSigninState();
        pending.set(state, { provider, verifier, expiresAt: Date.now() + SIGNIN_LIFETIME_MS });
        return { url: authorizeAddress(config, provider, { state, challenge }) };
    }

    /** Step 3: the address of the account that just signed in. */
    async function accountOf(provider, accessToken) {
        const name = PROVIDER_NAMES[provider];
        const settings = config[provider];
        const request = { headers: { Authorization: `Bearer ${accessToken}` } };
        const account =
            provider === 'google'
                ? await readJson(provider, settings.userinfoUrl, request)
                : await readJson(provider, `${settings.graphBase}/v1.0/me?$select=mail,userPrincipalName,displayName`, request);
        if (!account.ok) {
            throw new SignInFailure('account', `${name} signed in, but would not say which account it was (${account.status}).`);
        }
        const email = cleanEmail(provider === 'google' ? account.body.email : account.body.mail || account.body.userPrincipalName);
        if (!email.valid) {
            throw new SignInFailure('account', `${name} signed in, but that account has no usable email address.`);
        }
        return { email: email.email.toLowerCase(), name: account.body.name || account.body.displayName || null };
    }

    /** Step 4: keep the inbox, or refresh one that already exists. */
    async function save(provider, account, refreshToken) {
        const { rows } = await app.query(
            `insert into senders (email, provider, from_name, secret_enc, daily_limit, enabled, status, last_verified_at)
             values ($1, $2, $3, $4, 150, true, 'ok', now())
             on conflict (email) do update set
                 provider = excluded.provider,
                 from_name = coalesce(senders.from_name, excluded.from_name),
                 secret_enc = excluded.secret_enc,
                 token_enc = null,
                 status = 'ok',
                 error_message = null,
                 enabled = true,
                 last_verified_at = now(),
                 updated_at = now()
             returning *`,
            [account.email, SENDER_KIND[provider], account.name, vault.encrypt({ refreshToken })],
        );
        return rows[0];
    }

    /** Steps 2–4, once the browser has come back. */
    async function finish(provider, query) {
        const name = PROVIDER_NAMES[provider];
        if (query.error) {
            const cancelled = ['access_denied', 'cancelled'].includes(query.error);
            return { ok: false, cancelled, reason: cancelled ? `The ${name} sign-in was cancelled.` : `${name} reported: ${query.error_description || query.error}` };
        }

        forgetExpired();
        const attempt = pending.get(query.state);
        pending.delete(query.state);
        if (!attempt || attempt.provider !== provider || !query.code) {
            return {
                ok: false,
                reason: `This ${name} sign-in was not started from Email Manager, or it took longer than 10 minutes. Start again from the Senders page.`,
            };
        }

        try {
            const settings = config[provider];
            const tokens = await readJson(provider, tokenEndpoint(settings, provider), {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                    code: query.code,
                    client_id: settings.clientId,
                    client_secret: settings.clientSecret,
                    redirect_uri: callbackAddress(config, provider),
                    grant_type: 'authorization_code',
                    code_verifier: attempt.verifier,
                }).toString(),
            });
            if (!tokens.ok || !tokens.body.access_token) {
                const refusal = explainSigninError(provider, tokens.body);
                throw new SignInFailure(refusal.kind, refusal.reason);
            }
            if (!tokens.body.refresh_token) {
                return {
                    ok: false,
                    reason: `${name} signed in but did not give a lasting sign-in, so the inbox could not be kept. Try again; if it keeps happening, remove this app's access in the ${name} account's security settings first.`,
                };
            }
            // Google's permissions page lets a person switch "Send email on your
            // behalf" off. A sign-in without it is useless: catch it here, with
            // what to do about it, rather than failing half-way through a campaign.
            const SEND_SCOPE = { google: 'https://www.googleapis.com/auth/gmail.send', microsoft: 'Mail.Send' };
            if (tokens.body.scope && !hasGrantedScope(tokens.body.scope, SEND_SCOPE[provider])) {
                return {
                    ok: false,
                    kind: 'consent',
                    reason:
                        provider === 'google'
                            ? 'Google signed in, but permission to send email was switched off. Sign in again and leave "Send email on your behalf" switched on, on the permissions page.'
                            : 'Microsoft signed in, but permission to send mail was switched off. Sign in again and tick "Send mail as you" on the consent page.',
                };
            }
            const account = await accountOf(provider, tokens.body.access_token);
            await save(provider, account, tokens.body.refresh_token);
            return { ok: true, email: account.email };
        } catch (err) {
            if (err instanceof SignInFailure) return { ok: false, kind: err.kind, reason: err.message };
            throw err;
        }
    }

    /**
     * Does the sign-in page recognise this app's return address? If not, the
     * person would only find out after signing in, on an error page. Asking
     * for the page without signing in answers that beforehand.
     */
    async function check(provider) {
        const settings = config[provider];
        const base = { configured: Boolean(settings.clientId && settings.clientSecret), redirectUri: callbackAddress(config, provider) };
        if (!base.configured) return { ...base, setupNeeded: null };

        const cached = setupChecks.get(provider);
        if (cached && cached.at > Date.now() - checkTtlMs) return { ...base, ...cached.result };

        let result;
        try {
            const url = authorizeAddress(config, provider, { state: 'check', challenge: createProofKey().challenge });
            const response = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(15000) });
            result = readSigninPage(provider, await response.text());
        } catch (err) {
            logger.warn(`[connect] Could not check the ${PROVIDER_NAMES[provider]} sign-in page: ${err.message}`);
            result = { setupNeeded: null, detail: `${PROVIDER_NAMES[provider]} could not be reached to check.` };
        }
        setupChecks.set(provider, { at: Date.now(), result });
        return { ...base, ...result };
    }

    return {
        begin,
        finish,
        check,
        callbackAddress: (provider) => callbackAddress(config, provider),
    };
}
