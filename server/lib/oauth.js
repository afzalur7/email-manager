import crypto from 'node:crypto';

/**
 * Pieces of the sign-in handshakes with Google and Microsoft that don't touch
 * the network or the database.
 */

const PROVIDER_NAMES = { google: 'Google', microsoft: 'Microsoft' };

export const isSignInProvider = (provider) => provider in PROVIDER_NAMES;

/**
 * A PKCE pair. The secret stays with this app; only its hash travels in the
 * sign-in request, so a stolen code is useless without the secret.
 */
export function createProofKey() {
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    return { verifier, challenge };
}

/** Ties one sign-in attempt to this app, so a code obtained for another attempt cannot be handed in here. */
export const createSigninState = () => crypto.randomBytes(24).toString('base64url');

/** The address Google and Microsoft send the browser back to after a sign-in. */
export function callbackAddress(config, provider) {
    return `${config.publicOrigin}/connect/${provider}/callback`;
}

/** Where the browser is sent to sign in. */
export function authorizeAddress(config, provider, { state, challenge }) {
    const settings = config[provider];
    const base = provider === 'google' ? settings.authorizeUrl : `${settings.authBase}/${settings.tenant}/oauth2/v2.0/authorize`;
    const url = new URL(base);
    const params = {
        client_id: settings.clientId,
        response_type: 'code',
        redirect_uri: callbackAddress(config, provider),
        scope: settings.scopes.join(' '),
        state,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        ...(provider === 'google' ? { access_type: 'offline', prompt: 'consent' } : { response_mode: 'query' }),
    };
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return url.toString();
}

/**
 * Whether a token response's space-separated scope list really includes one
 * permission. Written for both spellings: Google returns whole addresses
 * (https://www.googleapis.com/auth/gmail.send), Microsoft sometimes short
 * names (Mail.Send), and Mail.Send.Shared must not count as Mail.Send.
 */
export function hasGrantedScope(scope, name) {
    const wanted = String(name).toLowerCase();
    return String(scope || '')
        .split(/\s+/)
        .filter(Boolean)
        .some((granted) => {
            const one = granted.toLowerCase();
            return one === wanted || one.endsWith(`/${wanted}`);
        });
}

/** The first part of a sign-in service's explanation, without trace ids. */
function summaryOf(body) {
    return String(body?.error_description || body?.error || '')
        .replace(/\s+/g, ' ')
        .split(/ Trace ID| Correlation ID| Timestamp:/)[0]
        .trim()
        .slice(0, 220);
}

/**
 * Turn a refusal from Google or Microsoft into a short reason and a kind the
 * page can act on:
 *
 *   setup     this app's return address is not registered for the app yet
 *   app       the app id or secret in .env is not accepted
 *   consent   an administrator of the account's organisation must allow the app
 *   account   the app is not open to that account's organisation
 *   expired   the attempt took too long, or was already used
 *   scope     sending mail was not allowed for that account
 *   other
 */
export function explainSigninError(provider, body = {}) {
    const name = PROVIDER_NAMES[provider] || 'The sign-in service';
    const text = `${body.error || ''} ${body.error_description || ''}`;
    const summary = summaryOf(body);

    if (/redirect_uri|AADSTS50011/i.test(text)) {
        return { kind: 'setup', reason: `${name} does not know this app's return address yet. Register it once (the Senders page shows the address), then try again.` };
    }
    if (/invalid_client|deleted_client|unauthorized_client|AADSTS700027|AADSTS7000218|AADSTS700016|AADSTS7000222/i.test(text)) {
        return { kind: 'app', reason: `${name} did not accept the app configured in .env. ${summary}`.trim() };
    }
    if (/AADSTS65001|AADSTS65002|AADSTS90094|AADSTS900432|consent|admin approval/i.test(text)) {
        return { kind: 'consent', reason: `${name} wants an administrator of that account's organisation to allow this app once. ${summary}`.trim() };
    }
    if (/AADSTS50020|AADSTS90019|AADSTS50034/i.test(text)) {
        return { kind: 'account', reason: `${name} would not sign in that account. ${summary}`.trim() };
    }
    if (/invalid_grant/i.test(text)) {
        return { kind: 'expired', reason: 'The sign-in took too long, or was already used. Start again from the Senders page.' };
    }
    if (/invalid_scope|AADSTS70011/i.test(text)) {
        return { kind: 'scope', reason: `${name} did not allow this app to send mail for that account. ${summary}`.trim() };
    }
    return { kind: 'other', reason: `${name} did not complete the sign-in. ${summary}`.trim() };
}

/**
 * What the sign-in page says when this app asks for it without signing in:
 * either it appears, or it names what is missing.
 */
export function readSigninPage(provider, page) {
    const text = String(page || '');
    const microsoftCode = text.match(/AADSTS(\d+)/);
    if (provider === 'google') {
        if (/redirect_uri_mismatch/i.test(text)) return { setupNeeded: true, detail: "Google does not have this app's return address yet." };
        if (/deleted_client|invalid_client|disabled_client/i.test(text)) return { setupNeeded: false, detail: 'Google reports a problem with the app configured in .env.', problem: 'app' };
        return { setupNeeded: false };
    }
    if (microsoftCode?.[1] === '50011') return { setupNeeded: true, detail: "Microsoft does not have this app's return address yet." };
    if (microsoftCode) return { setupNeeded: false, detail: `Microsoft reports ${microsoftCode[0]}.`, problem: 'other' };
    return { setupNeeded: false };
}
