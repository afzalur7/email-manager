import { SendError } from '../lib/classify.js';
import { refreshGoogleToken, sendViaGmail } from './gmail.js';
import { refreshMicrosoftToken, sendViaOutlook } from './outlook.js';
import { sendViaSmtp, verifySmtp } from './smtp.js';

const TOKEN_EXPIRY_MARGIN_MS = 60 * 1000;

/**
 * One `send(sender, mail)` for all three kinds of inbox.
 *
 * `sender` is a row from the senders table, including the encrypted columns.
 * For Gmail and Outlook the access token is cached per sender and refreshed
 * from the stored refresh token shortly before it expires, so a 200-email day
 * costs a handful of sign-ins rather than 200.
 */
export function createMailer({ config, vault, app, fetchImpl = fetch }) {
    const secretOf = (sender) => vault.decrypt(sender.secret_enc) || {};

    async function loadToken(senderId) {
        const { rows } = await app.query('select token_enc from senders where id = $1', [senderId]);
        return vault.decrypt(rows[0]?.token_enc) || null;
    }

    async function saveToken(senderId, token) {
        await app.query('update senders set token_enc = $2, updated_at = now() where id = $1', [senderId, vault.encrypt(token)]);
    }

    async function refreshToken(sender, force = false) {
        const cached = await loadToken(sender.id);
        if (!force && cached?.accessToken && cached.expiresAt - TOKEN_EXPIRY_MARGIN_MS > Date.now()) {
            return cached.accessToken;
        }

        const refreshToken = cached?.refreshToken || secretOf(sender).refreshToken;
        if (!refreshToken) {
            throw new SendError('sender_auth', 'This inbox has no saved sign-in. Sign in with it again on the Senders page.');
        }

        const fresh =
            sender.provider === 'gmail'
                ? await refreshGoogleToken(config.google, refreshToken, fetchImpl)
                : await refreshMicrosoftToken(config.microsoft, refreshToken, fetchImpl);

        const token = {
            accessToken: fresh.accessToken,
            // Microsoft rotates the token on every use; Google leaves it alone.
            refreshToken: fresh.refreshToken || refreshToken,
            expiresAt: Date.now() + fresh.expiresIn * 1000,
        };
        await saveToken(sender.id, token);
        return token.accessToken;
    }

    async function sendOAuth(sender, mail, retried = false) {
        const accessToken = await refreshToken(sender, retried);
        try {
            return sender.provider === 'gmail'
                ? await sendViaGmail(config.google, accessToken, mail, fetchImpl)
                : await sendViaOutlook(config.microsoft, accessToken, mail, fetchImpl);
        } catch (err) {
            // The cached token was rejected: fetch a new one and try once more.
            if (err.kind === 'auth_retry' && !retried) return sendOAuth(sender, mail, true);
            if (err.kind === 'auth_retry') {
                throw new SendError('sender_auth', `${err.message} A fresh sign-in did not help; sign in with this inbox again on the Senders page.`);
            }
            throw err;
        }
    }

    const smtpOf = (sender) => ({
        host: sender.smtp_host,
        port: sender.smtp_port,
        secure: sender.smtp_secure,
        user: sender.smtp_user,
        pass: secretOf(sender).password,
    });
    const smtpOptions = { allowPlaintext: config.smtpAllowPlaintext };

    return {
        /** @returns {Promise<{ messageId: string|null }>}  Throws SendError when the email was not accepted. */
        async send(sender, mail) {
            if (sender.provider === 'smtp') return sendViaSmtp(smtpOf(sender), mail, smtpOptions);
            return sendOAuth(sender, mail);
        },

        /** Prove the inbox can send, without sending anything. Throws SendError when it cannot. */
        async verify(sender) {
            if (sender.provider === 'smtp') {
                await verifySmtp(smtpOf(sender), smtpOptions);
                return 'SMTP login accepted.';
            }
            await refreshToken(sender, true);
            return sender.provider === 'gmail' ? 'Google sign-in accepted.' : 'Microsoft sign-in accepted.';
        },

        /** A working access token for reading (bounce notices), without sending. Null for SMTP. */
        async accessToken(sender) {
            if (sender.provider === 'smtp') return null;
            return refreshToken(sender, false);
        },
    };
}
