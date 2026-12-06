import { gmailBounceText, looksLikeBounce, parseBounce } from '../lib/bounce.js';

/**
 * Watches the connected inboxes for bounce notices — the "Message blocked" /
 * "Undeliverable" replies mail servers send back after they accepted a
 * message and then refused it at delivery. A refused address goes on the
 * blocked list, with the same reason it would have had if the refusal had
 * happened at send time.
 *
 * The app asks for no more permission than reading these: every inbox is
 * searched for mail from mailer-daemon/postmaster since the last look, and
 * nothing else is read. Inboxes whose sign-in predates the read permission
 * are skipped quietly until they are signed in again.
 */

const PAGE = 25;

const stripTags = (html) =>
    String(html || '')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]*>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/\s+/g, ' ');

async function readJson(fetchImpl, url, token) {
    const res = await fetchImpl(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(20000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(body?.error?.message || `HTTP ${res.status}`), { status: res.status });
    return body;
}

/** The recent bounce notices in a Gmail inbox, as { subject, from, text, at } */
async function gmailBounces({ fetchImpl, token, apiBase, sinceMs }) {
    const after = Math.floor(sinceMs / 1000);
    const q = `from:(mailer-daemon OR postmaster) after:${after}`;
    const listed = await readJson(
        fetchImpl,
        `${apiBase}/gmail/v1/users/me/messages?q=${encodeURIComponent(q)}&maxResults=${PAGE}`,
        token,
    );
    const out = [];
    for (const { id } of listed.messages || []) {
        const message = await readJson(fetchImpl, `${apiBase}/gmail/v1/users/me/messages/${id}?format=full`, token);
        const header = (name) => (message.payload?.headers || []).find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || '';
        out.push({
            subject: header('Subject'),
            from: header('From'),
            text: gmailBounceText(message.payload),
            at: Number(message.internalDate) || sinceMs,
        });
    }
    return out;
}

/** The recent bounce notices in an Outlook inbox. */
async function microsoftBounces({ fetchImpl, token, graphBase, sinceMs }) {
    const since = new Date(sinceMs).toISOString();
    const listed = await readJson(
        fetchImpl,
        `${graphBase}/v1.0/me/mailFolders/inbox/messages` +
            `?$filter=receivedDateTime ge ${since}&$orderby=receivedDateTime asc&$top=${PAGE}` +
            `&$select=subject,from,body,receivedDateTime`,
        token,
    );
    return (listed.value || []).map((message) => ({
        subject: message.subject || '',
        from: message.from?.emailAddress?.address || '',
        text: stripTags(message.body?.content),
        at: new Date(message.receivedDateTime).getTime() || sinceMs,
    }));
}

export function createBounceScanner({ app, mailer, config, logger = console, fetchImpl = fetch, now = Date.now }) {
    /** One look at every inbox that can read. Safe to run while campaigns send. */
    async function scanOnce() {
        const { rows: senders } = await app.query(
            `select id, email, provider, last_bounce_scan, secret_enc, token_enc from senders where provider in ('gmail', 'outlook')`,
        );
        let found = 0;
        for (const sender of senders) {
            // Where the last look ended; a first look reaches back only a few
            // days, so a fresh permission does not trawl a whole mailbox.
            const sinceMs = sender.last_bounce_scan ? new Date(sender.last_bounce_scan).getTime() : now() - 3 * 24 * 3600 * 1000;
            let messages;
            try {
                const token = await mailer.accessToken(sender);
                if (!token) continue;
                const source =
                    sender.provider === 'gmail'
                        ? gmailBounces({ fetchImpl, token, apiBase: config.google.apiBase, sinceMs })
                        : microsoftBounces({ fetchImpl, token, graphBase: config.microsoft.graphBase, sinceMs });
                messages = await source;
            } catch (err) {
                // No read permission yet, or the inbox is unreachable: try again next cycle.
                logger.warn(`[bounce] could not read ${sender.email} (${err.message})`);
                continue;
            }

            for (const message of messages) {
                if (!looksLikeBounce(message.from, message.subject)) continue;
                const verdict = parseBounce({ subject: message.subject, text: message.text, senderEmail: sender.email });
                if (!verdict) continue;
                await app.query(
                    `insert into suppressions (email, reason, detail) values ($1, $2, $3)
                     on conflict (email) do update set
                         reason = case when suppressions.reason in ('policy', 'manual') then suppressions.reason else excluded.reason end,
                         detail = case when suppressions.reason in ('policy', 'manual') then suppressions.detail else excluded.detail end`,
                    [verdict.recipient, verdict.kind, `Bounce into ${sender.email}: ${verdict.status} — ${message.subject || 'delivery failed'}`],
                );
                found += 1;
            }
            // The look ends here even if nothing was found, so old mail is not
            // searched again and again.
            await app.query(`update senders set last_bounce_scan = $2, updated_at = now() where id = $1`, [sender.id, new Date(now())]);
        }
        if (found) logger.log(`[bounce] ${found} refused address(es) put on the blocked list`);
        return found;
    }

    let timer = null;
    return {
        scanOnce,
        start() {
            if (!config.bounceScanMs) return;
            timer = setInterval(() => scanOnce().catch((err) => logger.warn(`[bounce] scan failed: ${err.message}`)), config.bounceScanMs);
            timer.unref?.();
        },
        stop() {
            if (timer) clearInterval(timer);
        },
    };
}
