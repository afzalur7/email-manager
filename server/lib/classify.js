/**
 * Turns whatever a mail provider throws into one of a few kinds the campaign
 * engine can act on.
 *
 *   sender_auth         Credentials rejected. The inbox is marked as errored
 *                       and drops out of the rotation until it is verified again.
 *   config              The OAuth app itself is not set up (.env). Same effect
 *                       as sender_auth, with a message that says what to fix.
 *   sender_limit        The provider says the mailbox has nothing left today.
 *   sender_cooldown     Rate limited or temporarily blocked. Skip this inbox
 *                       for a while, the others carry on.
 *   recipient_rejected  This address does not accept mail. Never retried and
 *                       put on the suppression list.
 *   policy_blocked      Their mail server refuses this mail as spam/policy
 *                       ("552 5.2.0 Prohibited by policy"). Never retried and
 *                       the address is put on the blocked list for good.
 *   message_rejected    The provider refused this email for good (content or
 *                       policy). Not retried, the address is not blamed.
 *   network             This computer could not reach the mail service, so
 *                       nothing was sent. No email is to blame: the campaign
 *                       waits and tries the same email again when the
 *                       connection is back, however long that takes.
 *   transient           Server trouble, or a send that went out and got no
 *                       answer. Retried with backoff, a few times.
 *   auth_retry          Internal: the access token expired mid-send.
 *
 * The engine needs these to be right, because it acts on them. Where the
 * provider's wording is ambiguous a failure is treated as the sender's
 * problem, never as the recipient's: wrongly blaming an address would put a
 * good contact on the suppression list for good.
 */
export class SendError extends Error {
    constructor(kind, message, extra = {}) {
        super(message);
        this.name = 'SendError';
        this.kind = kind;
        Object.assign(this, extra);
    }
}

const asSendError = (err) => (err instanceof SendError ? err : new SendError('transient', err?.message || 'Unknown error'));

// ── Wording the providers use ─────────────────────────────────────────────

const AUTH_WORDS =
    /\bauth|password|credential|log ?in|user ?name|unauthenticated|5\.7\.(0\b|57|64|139)|invalid (user|login)|sign-in (failed|required)|TenantAttribution|Relay Access Denied|send as another|not permitted to relay|Must issue a STARTTLS/i;
const QUOTA_WORDS =
    /quota|daily (user )?(sending )?limit|rate limit|throttl|too many (e-?mails|messages|recipients|connections|log ?ins)|sending (rate|limit)/i;
/**
 * A refusal that names a spam or policy block for this message. Deliberately
 * narrow, because blaming an address puts it on the blocked list for good:
 * vague wording ("recipient rejected due to policy", "spam-like activity" —
 * which is really about the sending IP) stays a sender-side problem. The
 * clearest cases are Comcast's "552 5.2.0 … Prohibited by policy" and plain
 * "blocked by spam filter" wordings.
 */
const POLICY_WORDS = /prohibited by policy|\b5\.2\.0\b|blocked (?:by|due to) (?:spam|policy|content)|spam filter/i;
const BLOCK_WORDS = /blacklist|blocklist|blocked|spam|reputation|policy|denied|unsolicited|suspicious/i;
const RECIPIENT_WORDS =
    /mailbox|user (is )?(unknown|not found)|no such (user|recipient|address|mailbox)|recipient.{0,40}(rejected|unknown|not found|does not exist|inactive|disabled)|address.{0,40}(not found|invalid|unknown|undeliverable|does not exist|inactive)|does not exist|doesn'?t exist|invalid recipient|undeliverable|5\.1\.[01]\b|5\.1\.10\b/i;

const SMTP_AUTH_CODES = new Set([535, 534, 530, 531, 533, 525, 691, 701]);

/**
 * Error codes of a request that never left this computer: its name could not
 * be looked up (`EAI_…`), the connection could not be made, or the
 * connection's security setup failed. All of them happen before any part of
 * the request is written, so nothing can have reached the mail service.
 */
const NEVER_LEFT_CODES = new Set(['ENOTFOUND', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ENETDOWN', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'EPROTO']);
const NEVER_LEFT_FAMILIES = /^(EAI_|ERR_TLS_|ERR_SSL_|CERT_|UNABLE_TO_|DEPTH_ZERO_|SELF_SIGNED_)/;
/** nodemailer's names for an SMTP session that never started: no name, no connection, no greeting. */
const NO_SESSION_CODES = new Set(['ESOCKET', 'EDNS', 'ETIMEDOUT', 'ECONNECTION', 'ETLS']);

/**
 * A call to a mail service that no answer came to.
 *
 * `mayHaveSent` says whether the email itself may have left already. A sign-in
 * request has sent nothing for certain. A send request is known not to have
 * left only when it never left this computer. When it did go out and no answer
 * came — the time ran out, or the connection dropped — the email may be at its
 * recipient by now, so that stays an ordinary transient problem with its few
 * retries: going on forever could send it again and again.
 *
 * @param {string} service  "Outlook", "Microsoft sign-in", "Gmail" or "Google sign-in"
 * @returns {SendError} kind `network` or `transient`
 */
export function unreachable(service, err, mayHaveSent) {
    const code = err?.cause?.code || '';
    if (!mayHaveSent || NEVER_LEFT_CODES.has(code) || NEVER_LEFT_FAMILIES.test(code)) {
        return new SendError('network', `No connection to ${service} (${err?.cause?.message || err?.message}).`);
    }
    return new SendError('transient', `Could not reach ${service} (${err?.message}).`);
}

/** Classify an error thrown by nodemailer. */
export function classifySmtpError(err) {
    const text = `${err?.message || ''} ${err?.response || ''} ${err?.command ? `(${err.command})` : ''}`;
    const code = Number(err?.responseCode) || null;
    // The mail server's answer, on one line, without its "for more information" tail.
    const answer = short(
        String(err?.response || err?.message || '')
            .split(/\r?\n/)[0]
            .replace(/\s+For more information.*$/i, ''),
        160,
    ).replace(/[.\s]+$/, '');
    const refused = `Mail server rejected the username and password${code ? ` (${code})` : ''}${answer ? `: ${answer}` : ''}.`;

    if (err?.code === 'EAUTH') {
        return new SendError('sender_auth', refused);
    }
    if (err?.command === 'CONN' && NO_SESSION_CODES.has(err?.code)) {
        return new SendError('network', `No connection to the mail server (${short(err.message, 160)}).`);
    }
    if (QUOTA_WORDS.test(text)) {
        return code >= 500
            ? new SendError('sender_limit', `Mailbox over its sending limit: ${short(text)}`)
            : new SendError('sender_cooldown', `Mailbox rate limited: ${short(text)}`);
    }
    // The receiving server says this message, to this recipient, is not
    // wanted: the address is blamed, once, and remembered.
    if (code >= 500 && POLICY_WORDS.test(text)) {
        return new SendError('policy_blocked', `Their mail server blocked the message as spam (policy): ${answer || short(text)}.`);
    }
    if (SMTP_AUTH_CODES.has(code) || (code >= 500 && AUTH_WORDS.test(text))) {
        return new SendError('sender_auth', refused);
    }
    if (code >= 500 && RECIPIENT_WORDS.test(text) && !BLOCK_WORDS.test(text)) {
        return new SendError('recipient_rejected', `Address rejected: ${short(text)}`);
    }
    if (code >= 500) {
        return new SendError('sender_cooldown', `Server refused the email: ${short(text)}`, { cooldownMs: 10 * 60 * 1000 });
    }
    return new SendError('transient', `Temporary server problem: ${short(text)}`);
}

/**
 * What to do about a refused SMTP login, if it can be told. The mail server's
 * wording ("535-5.7.8 Username and Password not accepted") names the problem
 * but not the fix, and the fix depends on who hosts the mailbox.
 *
 * @param {string} host the SMTP server the inbox was tried on
 * @returns {string} a sentence to add to the error, or '' when there is nothing useful to say
 */
export function smtpAdvice(host, error) {
    const text = `${error?.message || ''} ${error?.response || ''}`;
    if (error?.kind !== 'sender_auth' && error?.code !== 'EAUTH' && !/535|5\.7\.(3|8|139)\b/i.test(text)) return '';

    if (/gmail|google/i.test(host || '')) {
        return 'Google does not accept the account password here: use the full email address as the username, and an app password (turn on 2-Step Verification, then create one at myaccount.google.com/apppasswords).';
    }
    if (/office365|outlook|hotmail|live\.com/i.test(host || '')) {
        return 'Microsoft often blocks this kind of sign-in, especially for school (A1) and Microsoft 365 tenants. If SMTP AUTH is allowed for the mailbox, use an app password; otherwise add the inbox with “Sign in with Microsoft”.';
    }
    return 'Check the username and the password. Most mail services want an app password here, not the normal account password.';
}

function short(text, max = 300) {
    const cleaned = String(text).replace(/\s+/g, ' ').trim();
    return cleaned.length > max ? `${cleaned.slice(0, max)}…` : cleaned;
}

async function readJson(res) {
    const raw = await res.text().catch(() => '');
    try {
        return { json: JSON.parse(raw), raw };
    } catch {
        return { json: null, raw };
    }
}

// ── Google (Gmail API) ────────────────────────────────────────────────────

/** Classify an HTTP 400 from Google's token endpoint. */
export function classifyGoogleTokenError(body) {
    const error = body?.error || '';
    const description = body?.error_description || JSON.stringify(body || {});
    if (error === 'invalid_client' || error === 'unauthorized_client') {
        return new SendError('config', 'Google rejected the OAuth app itself. Check GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env.');
    }
    if (error === 'invalid_grant') {
        return new SendError('sender_auth', `Google no longer accepts the saved sign-in for this inbox (${short(description, 120)}). Sign in with it again on the Senders page.`);
    }
    return new SendError('transient', `Google sign-in could not be refreshed (${short(description, 160)}).`);
}

/** Classify a failed Gmail API call. */
export async function classifyGoogleApiError(res) {
    const { json, raw } = await readJson(res);
    const error = json?.error;
    const reason = error?.errors?.[0]?.reason || error?.status || json?.error_description || '';
    const message = error?.message || json?.error_description || json?.error || raw.slice(0, 200) || `HTTP ${res.status}`;

    if (res.status === 401) {
        return new SendError('auth_retry', `Gmail: ${message}`);
    }
    if (typeof json?.error === 'string' && json.error === 'invalid_grant') {
        return new SendError('auth_retry', `Gmail: ${message}`);
    }
    if (res.status === 403) {
        if (/insufficientPermissions|PERMISSION_DENIED|forbidden|access Not configured|usageLimitsAccessNotConfigured/i.test(reason)) {
            return new SendError('sender_auth', `Gmail will not let this app send from the inbox (${short(message, 200)}).`);
        }
        if (/daily|quota/i.test(`${reason} ${message}`)) {
            return new SendError('sender_limit', `Gmail: ${short(message, 200)}`);
        }
        return new SendError('sender_cooldown', `Gmail rate limited: ${short(message, 200)}`, { cooldownMs: 15 * 60 * 1000 });
    }
    if (res.status === 429) {
        return new SendError('sender_cooldown', `Gmail rate limited: ${short(message, 200)}`, { cooldownMs: 15 * 60 * 1000 });
    }
    if (res.status === 400) {
        if (/invalid (to|recipient|address)|recipient address required|does not exist/i.test(message)) {
            return new SendError('recipient_rejected', `Gmail: ${short(message, 200)}`);
        }
        return new SendError('message_rejected', `Gmail refused the email: ${short(message, 200)}`);
    }
    return new SendError('transient', `Gmail: ${short(message, 200)}`);
}

// ── Microsoft (Graph) ─────────────────────────────────────────────────────

/** Classify an HTTP 400 from Microsoft's token endpoint. */
export function classifyMicrosoftTokenError(body) {
    const error = body?.error || '';
    const description = body?.error_description || JSON.stringify(body || {});
    if (error === 'invalid_client' || error === 'unauthorized_client') {
        return new SendError('config', 'Microsoft rejected the OAuth app itself. Check MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET in .env.');
    }
    if (error === 'invalid_grant') {
        return new SendError('sender_auth', `Microsoft no longer accepts the saved sign-in for this inbox (${short(description, 140)}). Sign in with it again on the Senders page.`);
    }
    return new SendError('transient', `Microsoft sign-in could not be refreshed (${short(description, 160)}).`);
}

/** Classify a failed Microsoft Graph call. */
export async function classifyMicrosoftApiError(res) {
    const { json, raw } = await readJson(res);
    const message = json?.error?.message || raw.slice(0, 200) || `HTTP ${res.status}`;
    const code = json?.error?.code || '';

    if (res.status === 401 || /InvalidAuthenticationToken/.test(code)) {
        return new SendError('auth_retry', `Outlook: ${short(message, 200)}`);
    }
    if (res.status === 403 || /TenantAttribution|5\.7\.64|5\.7\.57|Relay Access Denied|SendAs|ErrorAccessDenied|Forbidden/i.test(message)) {
        return new SendError('sender_auth', `Outlook will not let this app send from the inbox (${short(message, 200)}).`);
    }
    if (res.status === 429) {
        return new SendError('sender_cooldown', `Outlook rate limited: ${short(message, 200)}`, { cooldownMs: 15 * 60 * 1000 });
    }
    if (/RecipientNotFound|ErrorMailRecipientNotFound|mailbox.{0,30}(not found|unknown)|5\.1\.10\b|5\.1\.1\b|does not exist|Undeliverable/i.test(message)) {
        return new SendError('recipient_rejected', `Outlook: ${short(message, 200)}`);
    }
    if (/quota|5\.7\.5\d\d|ErrorQuotaExceeded|daily/i.test(message)) {
        return new SendError('sender_limit', `Outlook: ${short(message, 200)}`);
    }
    if (res.status === 400) {
        return new SendError('message_rejected', `Outlook refused the email: ${short(message, 200)}`);
    }
    return new SendError('transient', `Outlook: ${short(message, 200)}`);
}

export { asSendError };
