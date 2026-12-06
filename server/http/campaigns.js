import { Router } from 'express';
import { asyncRoute, badRequest, notFound } from './errors.js';
import { isUuid, uuidList } from '../lib/validate.js';
import { trackingWorks } from '../lib/tracking.js';
import { resolveSelection } from '../services/selection.js';
import { listGroups, templateOf } from '../services/stats.js';

/**
 * How short the pause between two emails may be. The usual choice is 30–60 s;
 * the floor exists so a typo cannot turn into a burst.
 */
const MIN_DELAY_SEC = 5;
const MAX_DELAY_SEC = 4 * 3600;
const MAX_SENDERS = 25;
const INSERT_BATCH = 2000;

/** An integer from the browser, or `fallback` when it was not given. Out-of-range values are pulled to the edge. */
const clampInt = (value, min, max, fallback) => {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(Math.max(parsed, min), max);
};

/** An integer the caller promised is inside a range; anything else is an error. */
function requireInt(value, min, max, message) {
    const parsed = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN;
    if (!Number.isInteger(parsed) || parsed < min || parsed > max) throw badRequest(message);
    return parsed;
}

/** When the pause after the last email ends. It belongs to the whole app, not to one campaign. */
async function currentPause(app) {
    const { rows } = await app.query(`select value from settings where key = 'next_send_at'`);
    return rows[0]?.value ?? null;
}

/**
 * The campaign the engine is working on: the oldest running one that is not
 * waiting for something. The others queue behind it.
 */
function activeCampaignId(rows) {
    const running = rows
        .filter((row) => row.status === 'sending' && !row.wait_reason)
        .sort((a, b) => new Date(a.started_at || a.created_at) - new Date(b.started_at || b.created_at) || a.id.localeCompare(b.id));
    return running[0]?.id ?? null;
}

function publicCampaign(row) {
    return {
        id: row.id,
        name: row.name,
        status: row.status,
        subject: row.subject,
        body: row.body,
        sender_ids: row.sender_ids,
        min_delay_sec: row.min_delay_sec,
        max_delay_sec: row.max_delay_sec,
        check_mx: row.check_mx,
        total: row.total,
        sent: row.sent,
        failed: row.failed,
        skipped: row.skipped,
        pending: Math.max(row.total - row.sent - row.failed - row.skipped, 0),
        rotation_index: row.rotation_index,
        last_sender_id: row.last_sender_id,
        next_send_at: row.next_send_at,
        wait_until: row.wait_until,
        wait_reason: row.wait_reason,
        tracking_origin: row.tracking_origin,
        group: row.group_name ?? null,
        template_id: row.template_id ?? null,
        template_name: row.template_name ?? null,
        created_at: row.created_at,
        started_at: row.started_at,
        paused_at: row.paused_at,
        finished_at: row.finished_at,
    };
}

function csvCell(value) {
    const text = value == null ? '' : String(value);
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function createCampaignsRouter({ config, people, app, worker, timeZone }) {
    const router = Router();

    /** A campaign's row, with the name of the template its email started from. */
    const CAMPAIGN_SELECT = `select c.*, t.name as template_name
                               from campaigns c
                               left join templates t on t.id = c.template_id`;

    const loadCampaign = async (id) => {
        if (!isUuid(id)) throw notFound('Campaign not found.');
        const { rows } = await app.query(`${CAMPAIGN_SELECT} where c.id = $1`, [id]);
        if (!rows[0]) throw notFound('Campaign not found.');
        return rows[0];
    };

    /** The group's name as it is kept: trimmed, short, and nothing for none. */
    const cleanGroup = (value) => (value == null ? null : String(value).trim().replace(/\s+/g, ' ').slice(0, 60) || null);

    /** Today's counters for the given senders, keyed by id. */
    const dailyFor = async (ids) => {
        if (!ids.length) return new Map();
        const { rows } = await app.query(
            `select s.id, s.email, s.provider, s.status, s.enabled, s.daily_limit,
                    coalesce(d.sent, 0) as sent, coalesce(d.failed, 0) as failed, coalesce(d.capped, false) as capped
               from senders s
               left join sender_daily d on d.sender_id = s.id and d.day = (now() at time zone $2)::date
              where s.id = any($1::uuid[])`,
            [ids, timeZone],
        );
        return new Map(rows.map((row) => [row.id, row]));
    };

    router.get(
        '/',
        asyncRoute(async (req, res) => {
            const { rows } = await app.query(
                `${CAMPAIGN_SELECT} order by coalesce(c.started_at, c.created_at) desc, c.created_at desc limit 200`,
            );
            const daily = await dailyFor([...new Set(rows.flatMap((row) => row.sender_ids))]);
            const senders = Object.fromEntries(
                [...daily.values()].map((row) => [row.id, { email: row.email, provider: row.provider, status: row.status }]),
            );
            res.json({
                rows: rows.map(publicCampaign),
                active_id: activeCampaignId(rows),
                next_send_at: await currentPause(app),
                senders,
            });
        }),
    );

    /** Create a campaign from a selection and either start it or keep it as a draft. */
    router.post(
        '/',
        asyncRoute(async (req, res) => {
            const body = req.body || {};
            const subject = String(body.subject || '').trim();
            const bodyHtml = String(body.body || '').trim();
            const text = bodyHtml.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').trim();
            if (!subject) throw badRequest('The subject line is empty.');
            if (!text && !/<img\b/i.test(bodyHtml)) throw badRequest('The message is empty.');

            const senderIds = uuidList(body.senderIds);
            if (!senderIds.length) throw badRequest('Pick at least one sender inbox.');
            if (senderIds.length > MAX_SENDERS) throw badRequest(`A campaign can rotate at most ${MAX_SENDERS} senders.`);

            // Asked-for range: 30 to 60 seconds unless given. A range that is
            // upside down is refused; one that is only too short is raised to
            // the floor.
            const askedMin = clampInt(body.minDelaySec, 1, MAX_DELAY_SEC, 30);
            const askedMax = clampInt(body.maxDelaySec, 1, MAX_DELAY_SEC, 60);
            if (askedMax < askedMin) throw badRequest('The longest delay cannot be shorter than the shortest delay.');
            const minDelaySec = Math.max(askedMin, MIN_DELAY_SEC);
            const maxDelaySec = Math.max(askedMax, minDelaySec);

            const checkMx = body.checkMx !== false;
            const skipSuppressed = body.skipSuppressed !== false;
            const startNow = body.startNow !== false;

            const { rows: chosen } = await app.query(
                `select id, email, enabled, status from senders where id = any($1::uuid[])`,
                [senderIds],
            );
            if (chosen.length !== senderIds.length) throw badRequest('One of the selected senders no longer exists. Reload the page.');
            const unusable = chosen.filter((row) => !row.enabled || row.status === 'error');
            if (startNow && unusable.length === chosen.length) {
                throw badRequest('None of the selected senders can send right now: each one is switched off or in error. Fix them on the Senders page.');
            }

            const resolved = await resolveSelection(
                { people, app },
                { selection: body.selection || {}, skipSuppressed, skipEmailedDays: body.skipEmailedDays },
            );
            if (!resolved.recipients.length) {
                throw badRequest('None of the selected people can be emailed. See the review for why each one was left out.', {
                    summary: resolved.summary,
                });
            }

            const name = String(body.name || '').trim().slice(0, 120) || subject.slice(0, 80);
            // Remembered for the statistics: the people this went to, as the
            // sender names them, and the template the email started from.
            const group = cleanGroup(body.group);
            const templateId = await templateOf(app, { templateId: body.templateId, body: bodyHtml });
            // Remembered per campaign: a report can then say truthfully whether
            // that campaign's emails were tracked, even if the setting changes later.
            const trackingOrigin = trackingWorks(config.trackingOrigin) ? config.trackingOrigin : null;
            const client = await app.connect();
            let campaign;
            try {
                await client.query('begin');
                const inserted = await client.query(
                    `insert into campaigns (name, status, subject, body, sender_ids, min_delay_sec, max_delay_sec, check_mx,
                                            total, started_at, next_send_at, tracking_origin, group_name, template_id)
                     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
                     returning *`,
                    [
                        name,
                        startNow ? 'sending' : 'draft',
                        subject,
                        bodyHtml,
                        senderIds,
                        minDelaySec,
                        maxDelaySec,
                        checkMx,
                        resolved.recipients.length,
                        startNow ? new Date() : null,
                        startNow ? new Date() : null,
                        trackingOrigin,
                        group,
                        templateId,
                    ],
                );
                campaign = inserted.rows[0];

                for (let offset = 0; offset < resolved.recipients.length; offset += INSERT_BATCH) {
                    const batch = resolved.recipients.slice(offset, offset + INSERT_BATCH).map((person, index) => ({
                        seq: offset + index + 1,
                        entity_type: person.entity_type,
                        entity_id: person.entity_id,
                        name: person.name,
                        email: person.email,
                        school_name: person.school_name,
                        merge_data: person.merge_data,
                    }));
                    await client.query(
                        `insert into recipients (campaign_id, seq, entity_type, entity_id, name, email, school_name, merge_data)
                         select $1, r.seq, r.entity_type, r.entity_id, r.name, r.email, r.school_name, r.merge_data
                           from jsonb_to_recordset($2::jsonb) as
                                r(seq int, entity_type text, entity_id uuid, name text, email text, school_name text, merge_data jsonb)`,
                        [campaign.id, JSON.stringify(batch)],
                    );
                }
                await client.query('commit');
            } catch (err) {
                await client.query('rollback').catch(() => {});
                throw err;
            } finally {
                client.release();
            }

            worker.wake();
            if (campaign.template_id) campaign.template_name = (await app.query('select name from templates where id = $1', [campaign.template_id])).rows[0]?.name ?? null;
            res.status(201).json({
                campaign: publicCampaign(campaign),
                summary: resolved.summary,
                // These were picked but will be left out of the rotation until they are switched on or fixed.
                warnings: { unusable: unusable.map((row) => row.email) },
            });
        }),
    );

    /** The groups campaigns have been given, with how many are in each. */
    router.get(
        '/groups',
        asyncRoute(async (req, res) => {
            res.json({ rows: await listGroups(app) });
        }),
    );

    router.get(
        '/:id',
        asyncRoute(async (req, res) => {
            const campaign = await loadCampaign(req.params.id);
            const [rows, daily, engagement] = await Promise.all([
                app.query(
                    `select sender_id, status, count(*)::int as count
                       from recipients where campaign_id = $1 group by sender_id, status`,
                    [campaign.id],
                ),
                dailyFor(campaign.sender_ids),
                app.query(
                    `select count(*) filter (where status = 'sent')::int as sent,
                            count(*) filter (where opened_at is not null)::int as opened,
                            count(*) filter (where first_click_at is not null)::int as clicked,
                            count(*) filter (where bought_at is not null)::int as bought
                       from recipients where campaign_id = $1`,
                    [campaign.id],
                ),
            ]);
            const stats = new Map();
            for (const row of rows.rows) {
                if (!row.sender_id) continue;
                const entry = stats.get(row.sender_id) || { sent: 0, failed: 0, pending: 0 };
                if (row.status === 'sent') entry.sent = row.count;
                else if (row.status === 'failed') entry.failed = row.count;
                else if (row.status === 'pending') entry.pending = row.count;
                stats.set(row.sender_id, entry);
            }

            const all = await app.query(`select id, email, provider from senders where id = any($1::uuid[])`, [campaign.sender_ids]);
            const allById = new Map(all.rows.map((row) => [row.id, row]));

            const senders = campaign.sender_ids.map((id) => {
                const today = daily.get(id);
                const base = allById.get(id) || { id, email: '(removed)', provider: null };
                return {
                    ...base,
                    ...(stats.get(id) || { sent: 0, failed: 0, pending: 0 }),
                    status: today?.status ?? 'error',
                    enabled: today?.enabled ?? false,
                    daily_limit: today?.daily_limit ?? null,
                    sent_today: Number(today?.sent || 0),
                    capped_today: Boolean(today?.capped),
                };
            });

            const { rows: running } = await app.query(
                `select id, status, wait_reason, started_at, created_at from campaigns where status = 'sending'`,
            );
            res.json({
                campaign: publicCampaign(campaign),
                senders,
                engagement: engagement.rows[0],
                active_id: activeCampaignId(running),
                next_send_at: await currentPause(app),
            });
        }),
    );

    router.get(
        '/:id/recipients',
        asyncRoute(async (req, res) => {
            const campaign = await loadCampaign(req.params.id);
            const status = ['pending', 'sending', 'sent', 'failed', 'skipped'].includes(req.query.status) ? req.query.status : '';
            const q = String(req.query.q || '').trim().slice(0, 120);
            const page = clampInt(req.query.page, 1, 1_000_000, 1);
            const pageSize = clampInt(req.query.pageSize, 10, 200, 50);

            const where = ['campaign_id = $1'];
            const values = [campaign.id];
            if (status) {
                values.push(status);
                where.push(`status = $${values.length}`);
            }
            if (q) {
                values.push(`%${q.replace(/[\\%_]/g, '\\$&')}%`);
                where.push(`(name ilike $${values.length} or email ilike $${values.length} or school_name ilike $${values.length})`);
            }
            const from = `from recipients where ${where.join(' and ')}`;

            const [rows, count] = await Promise.all([
                app.query(
                    `select id, seq, entity_type, entity_id, name, email, school_name, status, skip_reason, sender_id,
                            attempts, last_error, sent_at, opened_at, open_count, first_click_at, click_count, bought_at
                           ${from} order by seq limit $${values.length + 1} offset $${values.length + 2}`,
                    [...values, pageSize, (page - 1) * pageSize],
                ),
                app.query(`select count(*)::int as total ${from}`, values),
            ]);
            res.json({ rows: rows.rows, total: count.rows[0].total, page, pageSize });
        }),
    );

    router.get(
        '/:id/export.csv',
        asyncRoute(async (req, res) => {
            const campaign = await loadCampaign(req.params.id);
            const { rows } = await app.query(
                `select r.seq, r.status, r.name, r.email, r.entity_type, r.school_name, s.email as sender, r.attempts,
                        r.last_error, r.skip_reason, r.sent_at,
                        r.opened_at, r.open_count, r.first_click_at, r.click_count, r.bought_at
                   from recipients r left join senders s on s.id = r.sender_id
                  where r.campaign_id = $1 order by r.seq`,
                [campaign.id],
            );
            const header = [
                'No', 'Status', 'Name', 'Email', 'Type', 'School', 'Sent from', 'Attempts', 'Error', 'Sent at',
                'Opened at', 'Opens', 'First click at', 'Clicks', 'Bought at',
            ];
            const lines = rows.map((row) =>
                [
                    row.seq, row.status, row.name, row.email, row.entity_type, row.school_name, row.sender, row.attempts,
                    row.last_error || row.skip_reason, row.sent_at,
                    row.opened_at, row.open_count, row.first_click_at, row.click_count, row.bought_at,
                ]
                    .map(csvCell)
                    .join(','),
            );
            res.setHeader('Content-Type', 'text/csv; charset=utf-8');
            res.setHeader(
                'Content-Disposition',
                `attachment; filename="campaign-${campaign.name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || campaign.id}.csv"`,
            );
            res.send(`\uFEFF${[header.map(csvCell).join(','), ...lines].join('\r\n')}`);
        }),
    );

    /** Block this person's address by hand, and take them out of this campaign. */
    router.post(
        '/:id/recipients/:rid/block',
        asyncRoute(async (req, res) => {
            const campaign = await loadCampaign(req.params.id);
            const recipientId = Number(req.params.rid);
            if (!Number.isInteger(recipientId)) throw notFound('Recipient not found.');
            const { rows } = await app.query(
                `select email, status from recipients where id = $1 and campaign_id = $2`,
                [recipientId, campaign.id],
            );
            if (!rows[0]) throw notFound('Recipient not found.');
            const email = rows[0].email.toLowerCase();
            const detail = String((req.body || {}).detail || '').trim().slice(0, 300) || 'Blocked from the campaign report.';
            await app.query(
                `insert into suppressions (email, reason, detail, campaign_id) values ($1, 'manual', $2, $3)
                 on conflict (email) do update set reason = case when suppressions.reason = 'manual' then 'manual' else suppressions.reason end, detail = $2`,
                [email, detail, campaign.id],
            );
            // A waiting row never goes out; an email already on its way finishes.
            const flipped = await app.query(
                `update recipients set status = 'skipped', skip_reason = 'Blocked by hand — their address will not be emailed again.', updated_at = now()
                  where id = $1 and status = 'pending' returning 1`,
                [recipientId],
            );
            if (flipped.rowCount) {
                await app.query(`update campaigns set skipped = skipped + $2, updated_at = now() where id = $1`, [campaign.id, flipped.rowCount]);
            }
            worker.wake();
            res.json({ blocked: email });
        }),
    );

    /** Note by hand that this person bought the course — the one thing the app cannot see for itself. */
    router.post(
        '/:id/recipients/:rid/bought',
        asyncRoute(async (req, res) => {
            const campaign = await loadCampaign(req.params.id);
            const recipientId = Number(req.params.rid);
            if (!Number.isInteger(recipientId)) throw notFound('Recipient not found.');
            const bought = Boolean((req.body || {}).bought);
            const { rows } = await app.query(
                `update recipients set bought_at = case when $3 then now() else null end, updated_at = now()
                  where id = $2 and campaign_id = $1
                  returning id, bought_at`,
                [campaign.id, recipientId, bought],
            );
            if (!rows[0]) throw notFound('Recipient not found.');
            res.json({ id: rows[0].id, bought_at: rows[0].bought_at });
        }),
    );

    const transition = async (req, res, action) => {
        const campaign = await loadCampaign(req.params.id);
        const client = await app.connect();
        try {
            await client.query('begin');

            if (action === 'pause') {
                await client.query(
                    `update campaigns set status = 'paused', paused_at = now(), wait_reason = null, wait_until = null, updated_at = now()
                      where id = $1 and status = 'sending'`,
                    [campaign.id],
                );
            } else if (action === 'start' || (action === 'resume' && campaign.status === 'draft')) {
                // Its first email goes out at the engine's next turn.
                await client.query(
                    `update campaigns
                        set status = 'sending', started_at = coalesce(started_at, now()), paused_at = null, next_send_at = now(),
                            wait_reason = null, wait_until = null, updated_at = now()
                      where id = $1 and status = 'draft'`,
                    [campaign.id],
                );
            } else if (action === 'resume') {
                // One normal interval first, so resuming never puts two emails close together.
                await client.query(
                    `update campaigns
                        set status = 'sending', started_at = coalesce(started_at, now()), paused_at = null,
                            next_send_at = now() + make_interval(secs => min_delay_sec + random() * (max_delay_sec - min_delay_sec)),
                            wait_reason = null, wait_until = null, updated_at = now()
                      where id = $1 and status = 'paused'`,
                    [campaign.id],
                );
            } else if (action === 'cancel') {
                const skipped = await client.query(
                    `update recipients set status = 'skipped', skip_reason = 'Campaign cancelled.', updated_at = now()
                      where campaign_id = $1 and status = 'pending' returning 1`,
                    [campaign.id],
                );
                await client.query(
                    `update campaigns set status = 'cancelled', finished_at = now(), skipped = skipped + $2,
                            wait_reason = null, wait_until = null, updated_at = now()
                      where id = $1 and status in ('draft', 'sending', 'paused')`,
                    [campaign.id, skipped.rowCount],
                );
            } else if (action === 'retry') {
                // Give the failed emails another go; the campaign carries on from where it stopped.
                const requeued = await client.query(
                    `update recipients
                        set status = 'pending', attempts = 0, last_error = null, next_attempt_at = null, updated_at = now()
                      where campaign_id = $1 and status = 'failed' returning 1`,
                    [campaign.id],
                );
                if (!requeued.rowCount) throw badRequest('There are no failed emails to retry.');
                await client.query(
                    `update campaigns
                        set status = 'sending', failed = failed - $2, finished_at = null, paused_at = null,
                            next_send_at = now() + make_interval(secs => min_delay_sec + random() * (max_delay_sec - min_delay_sec)),
                            wait_reason = null, wait_until = null, updated_at = now()
                      where id = $1`,
                    [campaign.id, requeued.rowCount],
                );
            }

            await client.query('commit');
        } catch (err) {
            await client.query('rollback').catch(() => {});
            throw err;
        } finally {
            client.release();
        }

        worker.wake();
        const { rows: running } = await app.query(
            `select id, status, wait_reason, started_at, created_at from campaigns where status = 'sending'`,
        );
        res.json({
            campaign: publicCampaign(await loadCampaign(campaign.id)),
            active_id: activeCampaignId(running),
            next_send_at: await currentPause(app),
        });
    };

    for (const action of ['start', 'pause', 'resume', 'cancel', 'retry']) {
        router.post(`/:id/${action}`, asyncRoute((req, res) => transition(req, res, action)));
    }

    /** Name the people a campaign went to — its group — for the statistics. Any time, whatever its state. */
    router.patch(
        '/:id',
        asyncRoute(async (req, res) => {
            const campaign = await loadCampaign(req.params.id);
            if (typeof (req.body || {}).group !== 'string') throw badRequest('Give the campaign a group.');
            const group = cleanGroup(req.body.group);
            await app.query(`update campaigns set group_name = $2, updated_at = now() where id = $1`, [campaign.id, group]);
            res.json({ campaign: publicCampaign(await loadCampaign(campaign.id)) });
        }),
    );

    router.delete(
        '/:id',
        asyncRoute(async (req, res) => {
            const campaign = await loadCampaign(req.params.id);
            if (campaign.status === 'sending') throw badRequest('Pause the campaign before deleting it.');
            await app.query('delete from campaigns where id = $1', [campaign.id]);
            res.json({ deleted: true });
        }),
    );

    router.use((req, res) => res.status(404).json({ error: 'Unknown campaigns endpoint.' }));
    return router;
}

