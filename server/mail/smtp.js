import nodemailer from 'nodemailer';
import { SendError, classifySmtpError } from '../lib/classify.js';
import { htmlToText } from '../lib/htmlText.js';

/**
 * Any mailbox that can be reached over SMTP with a username and an app
 * password: Gmail and Google Workspace (smtp.gmail.com), Outlook and
 * Microsoft 365 (smtp.office365.com), or any other provider.
 */

function transportOptions(smtp, { allowPlaintext }) {
    const secure = Boolean(smtp.secure);
    return {
        host: smtp.host,
        port: smtp.port,
        secure,
        auth: { user: smtp.user, pass: smtp.pass },
        connectionTimeout: 20000,
        greetingTimeout: 15000,
        socketTimeout: 60000,
        // On a plain port the password is only sent after the connection has
        // been upgraded with STARTTLS. The switch exists for the local test sink.
        requireTLS: !secure && !allowPlaintext,
    };
}

/** Log in and let the server close the connection, without sending anything. */
export async function verifySmtp(smtp, options) {
    const transporter = nodemailer.createTransport(transportOptions(smtp, options));
    try {
        await transporter.verify();
        return true;
    } catch (err) {
        throw classifySmtpError(err);
    } finally {
        transporter.close();
    }
}

export async function sendViaSmtp(smtp, mail, options) {
    const transporter = nodemailer.createTransport(transportOptions(smtp, options));
    try {
        const info = await transporter.sendMail({ ...mail, text: mail.text ?? htmlToText(mail.html) });
        if (info.rejected?.length) {
            throw new SendError('recipient_rejected', 'Address rejected by the receiving server.');
        }
        return { messageId: info.messageId || null };
    } catch (err) {
        throw classifySmtpError(err);
    } finally {
        transporter.close();
    }
}
