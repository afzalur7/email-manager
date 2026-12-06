import { Router } from 'express';
import { HttpError, asyncRoute } from './errors.js';
import { cleanEmail, isUuid } from '../lib/validate.js';
import { SendError } from '../lib/classify.js';
import { listTokens, unresolvedTokens } from '../lib/merge.js';
import { loadMergeContext } from '../services/selection.js';
import { renderEmail } from '../services/worker.js';

/** Everything that is not one of the main lists: status, preview, test email, suppression list. */
export function createMiscRouter({ config, people, app, mailer, timeZone, version }) {
    const router = Router();

    router.get('/health', (req, res) => res.json({ ok: true }));

    /** Is the people database there, and how many people does it hold. */
    router.get(
        '/meta',
        asyncRoute(async (req, res) => {
            const [counts, sentRows] = await Promise.all([
                people.query(
                    `select (select count(*)::int from candidates) as candidates,
                            (select count(*)::int from contacts) as contacts,
                            (select count(*)::int from schools) as schools`,
                ),
                app.query(`select count(*)::int as total from campaigns`),
            ]);
            res.json({
                app: { name: 'Email Manager', version },
                timezone: timeZone,
                origin: config.publicOrigin,
                oauth: {
                    google: Boolean(config.google.clientId && config.google.clientSecret),
                    microsoft: Boolean(config.microsoft.clientId && config.microsoft.clientSecret),
                },
                people: {
                    ok: true,
                    database: config.peopleDatabase,
                    counts: counts.rows[0],
                },
                campaigns: sentRows.rows[0].total,
            });
        }),
    );

    const sampleSender = { email: 'sender@example.com', from_name: 'Sender' };

    const contextFor = async (sample) => {
        if (!sample || !isUuid(sample.entityId) || !['candidate', 'contact'].includes(sample.entityType)) return {};
        return (await loadMergeContext(people, sample.entityType, sample.entityId)) || {};
    };

    /** Render a subject and body for one sample record, exactly as it would be sent. */
    router.post(
        '/preview',
        asyncRoute(async (req, res) => {
            const body = req.body || {};
            const { rows } = isUuid(body.senderId)
                ? await app.query('select email, from_name from senders where id = $1', [body.senderId])
                : { rows: [] };
            const [sender, mergeData] = [rows[0] || sampleSender, await contextFor(body.sample)];
            const source = { subject: String(body.subject || ''), body: String(body.body || '') };
            const mail = renderEmail(source, { merge_data: mergeData }, sender, timeZone);
            res.json({
                subject: mail.subject,
                html: mail.html,
                // Fields this sample record has no value for, so they came out empty.
                unresolved: unresolvedTokens(`${source.subject}\n${source.body}`, mergeData, sender, { timeZone }),
                tokens: listTokens(`${source.subject}\n${source.body}`),
            });
        }),
    );

    /** Send one email, from one inbox, to an address the user chooses. */
    router.post(
        '/test-email',
        asyncRoute(async (req, res) => {
            const body = req.body || {};
            if (!isUuid(body.senderId)) throw new HttpError(400, 'Pick a sender inbox.');
            const { email, valid } = cleanEmail(body.to);
            if (!valid) throw new HttpError(400, 'Enter a valid address to send the test to.');

            const { rows } = await app.query('select * from senders where id = $1', [body.senderId]);
            const sender = rows[0];
            if (!sender) throw new HttpError(404, 'Sender not found.');

            const mergeData = await contextFor(body.sample);
            const mail = renderEmail(
                { subject: String(body.subject || ''), body: String(body.body || '') },
                { merge_data: mergeData },
                sender,
                timeZone,
            );
            try {
                const result = await mailer.send(sender, {
                    to: email,
                    subject: mail.subject,
                    html: mail.html,
                    from: sender.from_name ? { name: sender.from_name, address: sender.email } : sender.email,
                });
                res.json({ ok: true, messageId: result.messageId, message: `Test email sent to ${email} from ${sender.email}.` });
            } catch (err) {
                if (err instanceof SendError && ['sender_auth', 'config'].includes(err.kind)) {
                    await app.query(`update senders set status = 'error', error_message = $2, updated_at = now() where id = $1`, [
                        sender.id,
                        err.message,
                    ]);
                }
                res.status(502).json({ ok: false, message: err.message });
            }
        }),
    );

    router.get(
        '/suppressions',
        asyncRoute(async (req, res) => {
            const q = String(req.query.q || '').trim().slice(0, 120);
            const values = [];
            let where = 'true';
            if (q) {
                values.push(`%${q.replace(/[\\%_]/g, '\\$&')}%`);
                where = `(x.email ilike $1 or x.detail ilike $1)`;
            }
            const [rows, count] = await Promise.all([
                app.query(
                    `select x.email, x.reason, x.detail, x.campaign_id, x.created_at from suppressions x
                      where ${where} order by x.created_at desc limit 100`,
                    values,
                ),
                app.query(`select count(*)::int as total from suppressions x where ${where}`, values),
            ]);
            res.json({ rows: rows.rows, total: count.rows[0].total });
        }),
    );

    /** Block an address by hand — e.g. one a bounce named after the send had succeeded. */
    router.post(
        '/suppressions',
        asyncRoute(async (req, res) => {
            const { email, valid } = cleanEmail(req.body?.email);
            if (!valid) throw new HttpError(400, 'Enter a valid email address to block.');
            const detail = String(req.body?.detail || '').trim().slice(0, 300) || 'Added by hand.';
            const { rows } = await app.query(
                `insert into suppressions (email, reason, detail) values ($1, 'manual', $2)
                 on conflict (email) do update set reason = case when suppressions.reason = 'manual' then 'manual' else suppressions.reason end, detail = $2
                 returning email, reason, detail, created_at`,
                [email.toLowerCase(), detail],
            );
            res.status(201).json({ row: rows[0] });
        }),
    );

    router.delete(
        '/suppressions',
        asyncRoute(async (req, res) => {
            const email = String(req.body?.email || '').trim().toLowerCase();
            if (!email) throw new HttpError(400, 'No address given.');
            const result = await app.query('delete from suppressions where email = $1', [email]);
            if (!result.rowCount) throw new HttpError(404, 'That address is not on the list.');
            res.json({ removed: true });
        }),
    );

    return router;
}
