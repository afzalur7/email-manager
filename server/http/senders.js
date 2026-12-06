import { Router } from 'express';
import { asyncRoute, badRequest, notFound } from './errors.js';
import { cleanEmail, isUuid } from '../lib/validate.js';
import { SendError, smtpAdvice } from '../lib/classify.js';

const MAX_DAILY_LIMIT = 5000;
const SENDER_COLUMNS = `
    s.id, s.email, s.from_name, s.provider, s.daily_limit, s.enabled, s.status,
    s.error_message, s.last_verified_at, s.created_at, s.smtp_host, s.smtp_port, s.smtp_secure, s.smtp_user,
    (s.secret_enc is not null) as has_credentials`;

/** The sender as the browser may see it: never the stored tokens or passwords. */
function toPublic(row, daily) {
    return {
        id: row.id,
        email: row.email,
        from_name: row.from_name,
        provider: row.provider,
        daily_limit: row.daily_limit,
        enabled: row.enabled,
        status: row.status,
        error_message: row.error_message,
        last_verified_at: row.last_verified_at,
        created_at: row.created_at,
        smtp: row.provider === 'smtp' ? { host: row.smtp_host, port: row.smtp_port, secure: row.smtp_secure, user: row.smtp_user } : null,
        has_credentials: row.has_credentials,
        sent_today: Number(daily?.sent || 0),
        failed_today: Number(daily?.failed || 0),
        capped_today: Boolean(daily?.capped),
        remaining_today: Math.max(Number(row.daily_limit) - Number(daily?.sent || 0), 0),
    };
}

const clampInt = (value, min, max, fallback) => {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(Math.max(parsed, min), max);
};

/** Delete inboxes the user asked to remove. */
async function removeInboxes(app, senders) {
    const client = await app.connect();
    try {
        await client.query('begin');
        for (const sender of senders) {
            await client.query('delete from senders where id = $1', [sender.id]);
        }
        await client.query('commit');
    } catch (err) {
        await client.query('rollback').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

export function createSendersRouter({ app, mailer, worker, vault, timeZone }) {
    const router = Router();

    async function loadSender(id) {
        if (!isUuid(id)) throw notFound('Sender not found.');
        const { rows } = await app.query(
            `select ${SENDER_COLUMNS}, s.secret_enc, coalesce(d.sent, 0) as sent, coalesce(d.failed, 0) as failed,
                    coalesce(d.capped, false) as capped
               from senders s
               left join sender_daily d on d.sender_id = s.id and d.day = (now() at time zone $2)::date
              where s.id = $1`,
            [id, timeZone],
        );
        if (!rows[0]) throw notFound('Sender not found.');
        return rows[0];
    }

    async function listSenders() {
        const rows = await app.query(
            `select ${SENDER_COLUMNS}, d.sent, d.failed, d.capped
               from senders s
               left join sender_daily d on d.sender_id = s.id and d.day = (now() at time zone $1)::date
              order by lower(s.email)`,
            [timeZone],
        );
        return {
            rows: rows.rows.map((row) => toPublic(row, row)),
            daily_reset: `${timeZone} midnight`,
        };
    }

    /** Try the login and record the outcome. For SMTP, say what to do about a refusal. */
    async function checkSender(sender) {
        let outcome;
        try {
            outcome = { ok: true, message: await mailer.verify(sender) };
        } catch (err) {
            // Trouble that is not the inbox's — the service's, or this computer's connection — leaves its standing as it was.
            const transient = err instanceof SendError && ['transient', 'network'].includes(err.kind);
            const advice = !transient && sender.provider === 'smtp' ? smtpAdvice(sender.smtp_host, err) : '';
            outcome = { ok: false, transient, message: [err.message, advice].filter(Boolean).join(' ') };
        }
        if (sender.id) {
            await app.query(
                `update senders
                    set status = case when $2 then 'ok'
                                     when $3 then status
                                     else 'error' end,
                        error_message = case when $2 then null else $4 end,
                        last_verified_at = now(), updated_at = now()
                  where id = $1`,
                [sender.id, outcome.ok, outcome.transient, outcome.message],
            );
        }
        return outcome;
    }

    router.get(
        '/',
        asyncRoute(async (req, res) => {
            res.json(await listSenders());
        }),
    );

    /** Add a mailbox that is reached over SMTP with a username and an app password. */
    router.post(
        '/',
        asyncRoute(async (req, res) => {
            const { email, valid } = cleanEmail(req.body?.email);
            const host = String(req.body?.host || '').trim().toLowerCase();
            // Mail services identify the mailbox by its address, so the username is the address unless told otherwise.
            const user = String(req.body?.user || '').trim() || email;
            const password = String(req.body?.password || '');
            const port = clampInt(req.body?.port, 1, 65535, 0);
            const secure = Boolean(req.body?.secure);
            const dailyLimit = clampInt(req.body?.dailyLimit, 1, MAX_DAILY_LIMIT, 150);
            const fromName = String(req.body?.fromName || '').trim().slice(0, 80) || null;

            if (!valid) throw badRequest('Enter a valid email address for the inbox.');
            if (!/^[a-z0-9.-]+$/.test(host)) throw badRequest('Enter the SMTP host, for example smtp.gmail.com.');
            if (!port) throw badRequest('Enter the SMTP port, usually 587 or 465.');
            if (!password) throw badRequest('Enter the app password.');

            // Addresses are stored in lower case: Gmail and Microsoft ignore case,
            // and the same inbox must not sneak in twice under two spellings.
            const address = email.toLowerCase();

            // An address that is already in the list is updated, not refused,
            // so a wrong password or username can simply be typed again.
            const { rows } = await app.query(
                `insert into senders (email, from_name, provider, secret_enc, smtp_host, smtp_port, smtp_secure,
                                      smtp_user, daily_limit, status)
                 values ($1, $2, 'smtp', $3, $4, $5, $6, $7, $8, 'unverified')
                 on conflict (email) do update set
                     provider = 'smtp',
                     from_name = coalesce(nullif(senders.from_name, ''), excluded.from_name),
                     secret_enc = excluded.secret_enc,
                     token_enc = null,
                     smtp_host = excluded.smtp_host,
                     smtp_port = excluded.smtp_port,
                     smtp_secure = excluded.smtp_secure,
                     smtp_user = excluded.smtp_user,
                     status = 'unverified',
                     error_message = null,
                     updated_at = now()
                 returning *`,
                [address, fromName, vault.encrypt({ password }), host, port, secure, user, dailyLimit],
            );

            // Prove the login works straight away, so a typo is caught now rather than mid-campaign.
            const verification = await checkSender(rows[0]);
            const fresh = await loadSender(rows[0].id);
            res.status(201).json({ sender: toPublic(fresh, fresh), verification });
        }),
    );

    router.patch(
        '/:id',
        asyncRoute(async (req, res) => {
            const sender = await loadSender(req.params.id);
            const body = req.body || {};
            const sets = [];
            const values = [sender.id];

            if ('from_name' in body) {
                values.push(String(body.from_name || '').trim().slice(0, 80) || null);
                sets.push(`from_name = $${values.length}`);
            }
            if ('daily_limit' in body) {
                const limit = Number(body.daily_limit);
                if (!Number.isInteger(limit) || limit < 1 || limit > MAX_DAILY_LIMIT) {
                    throw badRequest(`The daily limit must be a whole number from 1 to ${MAX_DAILY_LIMIT}.`);
                }
                values.push(limit);
                sets.push(`daily_limit = $${values.length}`);
            }
            if ('enabled' in body) {
                values.push(Boolean(body.enabled));
                sets.push(`enabled = $${values.length}`);
            }
            if (sender.provider === 'smtp') {
                const smtp = body.smtp;
                if (smtp && typeof smtp === 'object') {
                    const host = String(smtp.host ?? sender.smtp_host).trim().toLowerCase();
                    const user = String(smtp.user ?? sender.smtp_user).trim();
                    const password = String(smtp.password ?? '');
                    if (!/^[a-z0-9.-]+$/.test(host)) throw badRequest('Enter the SMTP host, for example smtp.gmail.com.');
                    if (!user) throw badRequest('Enter the SMTP username.');
                    values.push(host, clampInt(smtp.port ?? sender.smtp_port, 1, 65535, 0), Boolean(smtp.secure ?? sender.smtp_secure), user);
                    sets.push(`smtp_host = $${values.length - 3}`, `smtp_port = $${values.length - 2}`, `smtp_secure = $${values.length - 1}`, `smtp_user = $${values.length}`);
                    if (password) {
                        values.push(vault.encrypt({ password }));
                        sets.push(`secret_enc = $${values.length}`);
                    }
                    sets.push(`status = 'unverified'`, `error_message = null`);
                }
            }
            if (!sets.length) throw badRequest('Nothing to change.');

            await app.query(`update senders set ${sets.join(', ')}, updated_at = now() where id = $1`, values);
            // A changed limit or switch may let a waiting campaign continue.
            worker.wake();
            const fresh = await loadSender(sender.id);
            res.json(toPublic(fresh, fresh));
        }),
    );

    /** Remove one inbox. */
    router.delete(
        '/:id',
        asyncRoute(async (req, res) => {
            const sender = await loadSender(req.params.id);
            await removeInboxes(app, [sender]);
            worker.wake();
            res.json({ deleted: true, email: sender.email });
        }),
    );

    /** Remove every inbox at once. */
    router.post(
        '/remove-all',
        asyncRoute(async (req, res) => {
            const { rows } = await app.query('select id, email from senders');
            if (rows.length) await removeInboxes(app, rows);
            worker.wake();
            res.json({ deleted: rows.length, ...(await listSenders()) });
        }),
    );

    /** Check that the inbox can send, without sending anything. */
    router.post(
        '/:id/verify',
        asyncRoute(async (req, res) => {
            res.json(await checkSender(await loadSender(req.params.id)));
        }),
    );

    /** Send a short email from this inbox to an address of the user's choosing. */
    router.post(
        '/:id/test',
        asyncRoute(async (req, res) => {
            const sender = await loadSender(req.params.id);
            const { email, valid } = cleanEmail(req.body?.to);
            if (!valid) throw badRequest('Enter a valid address to send the test to.');

            const mail = {
                to: email,
                subject: 'Test email from Email Manager',
                html: '<p>If you are reading this, <b>' + sender.email.replace(/[<>&]/g, '') + '</b> can send email.</p>',
                from: sender.from_name ? { name: sender.from_name, address: sender.email } : sender.email,
            };
            try {
                const result = await mailer.send(sender, mail);
                res.json({ ok: true, messageId: result.messageId, message: `Test email sent to ${email} from ${sender.email}.` });
            } catch (err) {
                const message = [err.message, sender.provider === 'smtp' ? smtpAdvice(sender.smtp_host, err) : '']
                    .filter(Boolean)
                    .join(' ');
                if (err instanceof SendError && ['sender_auth', 'config'].includes(err.kind)) {
                    await app.query(`update senders set status = 'error', error_message = $2, updated_at = now() where id = $1`, [sender.id, message]);
                }
                res.status(502).json({ ok: false, message });
            }
        }),
    );

    router.use((req, res) => res.status(404).json({ error: 'Unknown senders endpoint.' }));
    return router;
}
