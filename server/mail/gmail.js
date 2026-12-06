import nodemailer from 'nodemailer';
import { SendError, classifyGoogleApiError, classifyGoogleTokenError, unreachable } from '../lib/classify.js';
import { htmlToText } from '../lib/htmlText.js';
import { hasGrantedScope } from '../lib/oauth.js';

/**
 * Gmail inboxes (personal Gmail and Google Workspace mailboxes alike) are
 * sent through the Gmail REST API.
 */

/** Exchange a saved refresh token for a fresh access token. */
export async function refreshGoogleToken(google, refreshToken, fetchImpl) {
    if (!google.clientId || !google.clientSecret) {
        throw new SendError('config', 'Google sign-in is not set up. Fill GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env.');
    }

    let res;
    try {
        res = await fetchImpl(google.tokenUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                client_id: google.clientId,
                client_secret: google.clientSecret,
                refresh_token: refreshToken,
                grant_type: 'refresh_token',
            }).toString(),
            signal: AbortSignal.timeout(20000),
        });
    } catch (err) {
        // A sign-in request that got no answer has sent nothing, whatever went wrong.
        throw unreachable('Google sign-in', err, false);
    }

    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.access_token) throw classifyGoogleTokenError(body);
    // The sign-in was allowed to see the address but not to send: Google would
    // answer every send with "insufficient authentication scopes" otherwise.
    if (body.scope && !hasGrantedScope(body.scope, 'https://www.googleapis.com/auth/gmail.send')) {
        throw new SendError(
            'sender_auth',
            'This Google sign-in can see the address, but cannot send email. Sign in with the inbox again on the Senders page, and leave "Send email on your behalf" switched on.',
        );
    }
    return {
        accessToken: body.access_token,
        expiresIn: Number(body.expires_in) || 3600,
        // Google keeps the same refresh token; Microsoft does not.
        refreshToken: body.refresh_token || null,
    };
}

/** Build the full MIME message and encode it the way the Gmail API expects. */
export async function buildRawMessage(mail) {
    const transporter = nodemailer.createTransport({ streamTransport: true, newline: 'windows', buffer: true });
    const info = await transporter.sendMail({ ...mail, text: mail.text ?? htmlToText(mail.html) });
    return info.message
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
}

export async function sendViaGmail(google, accessToken, mail, fetchImpl) {
    const raw = await buildRawMessage(mail);

    let res;
    try {
        res = await fetchImpl(`${google.apiBase}/gmail/v1/users/me/messages/send`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ raw }),
            signal: AbortSignal.timeout(60000),
        });
    } catch (err) {
        throw unreachable('Gmail', err, true);
    }

    if (!res.ok) throw await classifyGoogleApiError(res);
    const data = await res.json().catch(() => ({}));
    return { messageId: data.id || null };
}
