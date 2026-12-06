/**
 * Reading a bounce notice — the "Message blocked" / "Undeliverable" reply a
 * mail server sends back to the sender's inbox after it accepted a message
 * and then refused it at delivery. The app sends, it does not normally read;
 * the bounce scanner fetches exactly these notices and nothing else, and
 * hands the refused address to the blocked list.
 */

/** Does this message look like it came from a mail system reporting a delivery problem? */
export function isBounceSender(from) {
    return /mailer-daemon|postmaster|mail-delivery|mdaemon|mail delivery subsystem|delivery subsystem/i.test(String(from || ''));
}

const BOUNCE_SUBJECTS =
    /delivery status notification|undeliverable|mail delivery failed|delivery notification|returned mail|message blocked|delivery failure/i;

/** A bounce either comes from a mail system or announces itself in the subject. */
export function looksLikeBounce(from, subject) {
    return isBounceSender(from) || BOUNCE_SUBJECTS.test(String(subject || ''));
}

/**
 * Which address did the bounce refuse, and does it deserve the blocked list?
 *
 * Returns null when nothing can be told. `kind` is one of:
 *   'policy'   the message was refused as spam/by policy ("552 5.2.0
 *              Prohibited by policy") — the address goes on the list for good
 *   'rejected' the address does not exist ("5.1.1 User unknown")
 * Transient replies (4.x.x) and sender-side blocks (5.7.1 from reputation
 * filters) blame nobody and return null.
 */
export function parseBounce({ subject = '', text = '', senderEmail = '' } = {}) {
    if (!looksLikeBounce('', subject) && !/delivery|blocked|failed|undeliverable|prohibited/i.test(String(text).slice(0, 600))) {
        return null;
    }
    const body = `${subject}\n${text}`;

    const own = String(senderEmail || '').toLowerCase();
    // Where the refused address hides, in the wordings the big systems use.
    const patterns = [
        /Your message to ([^\s<",;]+@[^\s<",;]+)/i, // Gmail: "Your message to a@b has been blocked"
        /Delivery to the following recipient(?:s)? failed:?[\s<]*([^\s<",;]+@[^\s<",;]+)/i,
        /Final-Recipient:\s*(?:rfc822;)?\s*([^\s<",;]+@[^\s<",;]+)/i,
        /Original-Recipient:\s*(?:rfc822;)?\s*([^\s<",;]+@[^\s<",;]+)/i,
        /Diagnostic-Code:\s*(?:smtp;)?[^]*?\b([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/i,
    ];
    let recipient = null;
    for (const pattern of patterns) {
        const match = text.match(pattern) || body.match(pattern);
        if (match?.[1]) {
            recipient = match[1].replace(/[.,;)]+$/, '').toLowerCase();
            break;
        }
    }
    // Outlook's diagnostic dump puts the refused address on a line of its own.
    if (!recipient || recipient === own) {
        for (const line of text.split(/\r?\n/)) {
            const alone = line.trim().match(/^<?([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})>?$/);
            if (alone?.[1] && alone[1].toLowerCase() !== own) {
                recipient = alone[1].toLowerCase();
                break;
            }
        }
    }
    if (!recipient || recipient === own) return null;

    const codeMatch = text.match(/\b([45]\d{2})\s(\d\.\d{1,3}\.\d{1,3})\b/) || text.match(/\b(\d\.\d{1,3}\.\d{1,3})\b/);
    const status = codeMatch?.[2] || '';
    if (/\b4\.\d/.test(status)) return null; // temporary — try again later says nothing permanent

    if (/prohibited by policy|5\.2\.0|spam filter|blocked (?:by|due to) (?:spam|policy|content)/i.test(text)) {
        return { recipient, status: status || '5.2.0', kind: 'policy' };
    }
    if (/\b5\.1\.[01]\b/.test(status) || /user unknown|does not exist|no such (?:user|recipient|address|mailbox)|invalid recipient/i.test(text)) {
        return { recipient, status: status || '5.1.1', kind: 'rejected' };
    }
    return null;
}

/** The readable text of a Gmail message payload (its plain parts, decoded). */
export function gmailBounceText(payload) {
    const parts = [];
    const walk = (node) => {
        if (!node) return;
        if (node.mimeType === 'text/plain' && node.body?.data) {
            parts.push(Buffer.from(node.body.data, 'base64url').toString('utf8'));
        }
        for (const child of node.parts || []) walk(child);
    };
    walk(payload);
    if (!parts.length && payload?.body?.data) parts.push(Buffer.from(payload.body.data, 'base64url').toString('utf8'));
    return parts.join('\n');
}
