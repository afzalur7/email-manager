import { SendError, classifyMicrosoftApiError, classifyMicrosoftTokenError, unreachable } from '../lib/classify.js';
import { hasGrantedScope } from '../lib/oauth.js';

/**
 * Outlook inboxes (personal Outlook.com and Microsoft 365 mailboxes alike) are
 * sent through Microsoft Graph.
 */

/** Exchange a saved refresh token for a fresh access token. */
export async function refreshMicrosoftToken(microsoft, refreshToken, fetchImpl) {
    if (!microsoft.clientId || !microsoft.clientSecret) {
        throw new SendError('config', 'Microsoft sign-in is not set up. Fill MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET in .env.');
    }

    let res;
    try {
        res = await fetchImpl(`${microsoft.authBase}/${microsoft.tenant}/oauth2/v2.0/token`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                client_id: microsoft.clientId,
                client_secret: microsoft.clientSecret,
                refresh_token: refreshToken,
                grant_type: 'refresh_token',
                // No scope is asked for: the new token then covers the same
                // permissions the inbox originally agreed to.
            }).toString(),
            signal: AbortSignal.timeout(20000),
        });
    } catch (err) {
        // A sign-in request that got no answer has sent nothing, whatever went wrong.
        throw unreachable('Microsoft sign-in', err, false);
    }

    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.access_token) throw classifyMicrosoftTokenError(body);
    if (body.scope && !hasGrantedScope(body.scope, 'Mail.Send')) {
        throw new SendError(
            'sender_auth',
            'This Microsoft sign-in cannot send mail. Sign in with the inbox again on the Senders page.',
        );
    }
    return {
        accessToken: body.access_token,
        expiresIn: Number(body.expires_in) || 3600,
        // Microsoft hands back a new refresh token on every use; keep it.
        refreshToken: body.refresh_token || null,
    };
}

/** The JSON body of Graph's sendMail call. */
export function outlookSendMailPayload(mail) {
    const recipients = (list) =>
        (Array.isArray(list) ? list : String(list || '').split(','))
            .map((address) => String(address).trim())
            .filter(Boolean)
            .map((address) => ({ emailAddress: { address } }));

    return {
        message: {
            subject: mail.subject,
            body: { contentType: 'HTML', content: mail.html },
            toRecipients: recipients(mail.to),
            ...(mail.cc ? { ccRecipients: recipients(mail.cc) } : {}),
            ...(mail.bcc ? { bccRecipients: recipients(mail.bcc) } : {}),
            ...(mail.from ? { from: { emailAddress: { address: mail.from.address, name: mail.from.name || undefined } } } : {}),
            ...(mail.replyTo ? { replyTo: recipients(mail.replyTo) } : {}),
        },
        saveToSentItems: true,
    };
}

export async function sendViaOutlook(microsoft, accessToken, mail, fetchImpl) {
    let res;
    try {
        res = await fetchImpl(`${microsoft.graphBase}/v1.0/me/sendMail`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(outlookSendMailPayload(mail)),
            signal: AbortSignal.timeout(60000),
        });
    } catch (err) {
        throw unreachable('Outlook', err, true);
    }

    // Graph answers 202 with an empty body; it does not return a message id.
    if (!res.ok) throw await classifyMicrosoftApiError(res);
    return { messageId: null };
}
