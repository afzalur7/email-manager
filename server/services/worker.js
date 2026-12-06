import { SendError, asSendError } from '../lib/classify.js';
import { mergeEmailTemplate } from '../lib/merge.js';
import { quillClassesToInlineStyles } from '../lib/quillInline.js';
import { addTracking, trackingWorks } from '../lib/tracking.js';
import { domainOf } from '../lib/validate.js';

/** Delivery attempts for a transient problem before an email is given up on. */
export const MAX_TRANSIENT_ATTEMPTS = 3;
/**
 * How many times one email may be handed back because of a sender-side
 * problem (bad login, rate limit) before it is failed instead of looping.
 */
export const MAX_SENDER_FAILURES = 12;
const TRANSIENT_BACKOFF_MS = 60 * 1000;
/** How long to wait before trying the connection again while this computer has none. */
const NETWORK_RETRY_MS = 45 * 1000;
/** How long to sleep when there is nothing to do and nothing to wait for. */
const IDLE_MS = 2000;

/**
 * Pick the next sender in a strict round-robin.
 *
 * `ids` is the rotation in the order the user chose, holding only the senders
 * that can send right now. When a sender drops out or comes back the list
 * changes length under the cursor; the one rule that must survive is that the
 * same inbox never sends two emails in a row while another one is available.
 *
 * @returns {{ pick: string|null, nextIndex: number }}
 */
export function nextRotation(index, lastSenderId, ids) {
    const count = ids.length;
    if (count === 0) return { pick: null, nextIndex: 0 };
    let i = ((index % count) + count) % count;
    if (count > 1 && ids[i] === lastSenderId) i = (i + 1) % count;
    return { pick: ids[i], nextIndex: (i + 1) % count };
}

/** A random waiting time between two emails, in milliseconds. */
export function randomDelayMs(minDelaySec, maxDelaySec, random = Math.random) {
    const seconds = minDelaySec + random() * Math.max(maxDelaySec - minDelaySec, 0);
    return Math.round(seconds * 1000);
}

/** Fill the tags and convert editor formatting to inline styles, as it will go out. */
export function renderEmail(campaign, recipient, sender, timeZone) {
    const senderBag = { name: sender.from_name || '', email: sender.email };
    const subject = mergeEmailTemplate(campaign.subject, recipient.merge_data, senderBag, { timeZone, html: false });
    const html = quillClassesToInlineStyles(
        mergeEmailTemplate(campaign.body, recipient.merge_data, senderBag, { timeZone, html: true }),
    );
    return { subject, html };
}

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

/**
 * The campaign engine.
 *
 * One email at a time, for the whole app. Each tick sends at most one email:
 *
 *   1. take the running campaigns in the order they were started, and use the
 *      first one that can send right now (one that has to wait — for a limit,
 *      a retry or the connection — steps aside);
 *   2. take its next recipient whose retry time has come;
 *   3. make sure at least one of the campaign's senders can send;
 *   4. wait out the random pause that follows every email, whoever sent it;
 *   5. skip the address if its domain has no mail server;
 *   6. send it from the next sender in the rotation.
 *
 * Every step is recorded in the database before the next one, so a campaign
 * survives a restart exactly where it stopped.
 */
export class CampaignWorker {
    constructor({ app, mailer, mx, timeZone, logger = console, random = Math.random }) {
        this.app = app;
        this.mailer = mailer;
        this.mx = mx;
        this.timeZone = timeZone;
        this.logger = logger;
        this.random = random;
        this.networkRetryMs = NETWORK_RETRY_MS;

        this.stopped = true;
        this.timer = null;
        this.resolveSleep = null;
        this.inFlight = false;
        /** sender id → earliest time it may be used again (rate limits, temporary blocks). */
        this.cooldowns = new Map();
    }

    // ── lifecycle ──────────────────────────────────────────────────────

    start() {
        this.stopped = false;
        this.runPromise = this.loop();
    }

    /** Interrupt the current wait so the next tick runs straight away. */
    wake() {
        if (!this.resolveSleep) return;
        const resolve = this.resolveSleep;
        this.resolveSleep = null;
        clearTimeout(this.timer);
        resolve();
    }

    /** Stop after the email currently being sent has finished. */
    async stop() {
        this.stopped = true;
        this.wake();
        if (this.runPromise) await this.runPromise;
    }

    sleep(ms) {
        return new Promise((resolve) => {
            this.resolveSleep = resolve;
            this.timer = setTimeout(() => {
                this.resolveSleep = null;
                resolve();
            }, ms);
        });
    }

    async loop() {
        while (!this.stopped) {
            let wait = 2000;
            try {
                wait = await this.tick();
            } catch (err) {
                this.logger.error('[worker] tick failed:', err);
                wait = 5000;
            }
            if (this.stopped) break;
            await this.sleep(clamp(wait, 250, 60000));
        }
    }

    // ── one step ───────────────────────────────────────────────────────

    async tick() {
        const now = Date.now();
        const { rows: campaigns } = await this.app.query(
            `select * from campaigns where status = 'sending' order by coalesce(started_at, created_at), id`,
        );
        if (!campaigns.length) return IDLE_MS;

        // Walk the running campaigns in the order they were started and take
        // the first one that can send right now. A campaign that is waiting
        // for a limit, a retry or a sender to be switched on steps aside
        // instead of holding up the ones behind it.
        let ready = null;
        let recheck = Infinity;
        for (const campaign of campaigns) {
            // Waiting for the connection to come back: the same email is next when it has.
            const offlineUntil = campaign.wait_reason === 'network' ? new Date(campaign.wait_until).getTime() : 0;
            if (offlineUntil > now) {
                recheck = Math.min(recheck, offlineUntil - now);
                continue;
            }

            const next = await this.nextDue(campaign.id);
            if (!next) {
                const pending = await this.scalar(`select count(*)::int from recipients where campaign_id = $1 and status = 'pending'`, campaign.id);
                if (pending === 0) {
                    await this.finish(campaign.id);
                    continue;
                }
                // Everything left is waiting out a retry.
                const until = await this.scalar(
                    `select min(next_attempt_at) from recipients where campaign_id = $1 and status = 'pending'`,
                    campaign.id,
                );
                recheck = Math.min(recheck, this.waitFor(campaign, new Date(until).getTime(), 'backoff', now));
                continue;
            }

            const senders = await this.loadSenders(campaign.sender_ids);
            if (!senders.some((sender) => this.isAvailable(sender, now))) {
                const { until, reason } = this.whenAvailable(senders, now);
                recheck = Math.min(recheck, this.waitFor(campaign, until, reason, now));
                continue;
            }
            if (campaign.wait_reason) await this.clearWait(campaign.id);

            // Still inside its own start or resume interval: a later campaign may go first.
            const own = new Date(campaign.next_send_at).getTime();
            if (own > now) {
                recheck = Math.min(recheck, own - now);
                continue;
            }

            ready = { campaign, next, senders };
            break;
        }
        if (!ready) return Number.isFinite(recheck) ? recheck : IDLE_MS;

        // The pause belongs to the whole app, not to one campaign, so two
        // running campaigns can never put two emails closer together than it.
        const pauseUntil = await this.pauseUntil();
        if (pauseUntil > now) return pauseUntil - now;

        const { campaign, next, senders } = ready;
        const available = senders.filter((sender) => this.isAvailable(sender, now));

        // Blocked for good: their server refused our mail as spam before, or
        // the address was blocked by hand. Never sent again, whatever the
        // campaign's settings said when it was created.
        const blocked = await this.app.query(
            `select reason from suppressions where email = $1 and reason in ('policy', 'manual')`,
            [next.email.toLowerCase()],
        );
        if (blocked.rows[0]) {
            await this.skip(
                next.id,
                blocked.rows[0].reason === 'manual'
                    ? 'Blocked by hand earlier — not sent again.'
                    : 'Their mail server marked our mail as spam earlier — not sent again.',
            );
            return 0;
        }

        if (campaign.check_mx) {
            const domain = domainOf(next.email);
            if ((await this.mx.check(domain)) === 'no-mx') {
                await this.skip(next.id, `No mail server found for ${domain}.`);
                return 0;
            }
        }

        const { pick, nextIndex } = nextRotation(campaign.rotation_index, campaign.last_sender_id, available.map((s) => s.id));
        const sender = available.find((candidate) => candidate.id === pick);
        const mail = renderEmail(campaign, next, sender, this.timeZone);
        // A campaign started with a public address carries its own counting
        // image and links, each mail marked with its recipient's token.
        const html =
            campaign.tracking_origin && trackingWorks(campaign.tracking_origin)
                ? addTracking(mail.html, { origin: campaign.tracking_origin, token: next.tracking_token })
                : mail.html;

        // Claim the recipient: the "still pending" condition makes this a
        // compare-and-set, so the same email can never be sent twice.
        const claim = await this.app.query(
            `update recipients
                set status = 'sending', sender_id = $2, attempts = attempts + 1, subject = $3, updated_at = now()
              where id = $1 and status = 'pending'
              returning attempts`,
            [next.id, sender.id, mail.subject],
        );
        if (claim.rowCount === 0) return 0;
        const attempts = claim.rows[0].attempts;

        let outcome;
        this.inFlight = true;
        try {
            const result = await this.mailer.send(sender, {
                to: next.email,
                subject: mail.subject,
                html,
                from: sender.from_name ? { name: sender.from_name, address: sender.email } : sender.email,
            });
            outcome = { status: 'sent', messageId: result.messageId };
            await this.noteSenderHealthy(sender.id);
            await this.countDaily(sender.id, 'sent');
        } catch (err) {
            const failure = asSendError(err);
            outcome = await this.handleFailure(campaign, next, sender, attempts, failure);
            // No connection is nobody's failed attempt.
            if (failure.kind !== 'network') await this.countDaily(sender.id, 'failed');
        } finally {
            this.inFlight = false;
        }

        const delayMs = outcome.status === 'sent' ? randomDelayMs(campaign.min_delay_sec, campaign.max_delay_sec, this.random) : 0;
        await this.record(campaign.id, next, outcome, nextIndex, sender.id, delayMs);
        return delayMs;
    }

    /** When, at the earliest, the next email may go out: the last send plus its random pause. */
    async pauseUntil() {
        const { rows } = await this.app.query(`select value from settings where key = 'next_send_at'`);
        const time = rows[0]?.value ? new Date(rows[0].value).getTime() : 0;
        return Number.isFinite(time) ? time : 0;
    }

    /** How long to wait before the connection is tried again. */
    networkPause() {
        return this.networkRetryMs * (0.75 + this.random() * 0.5);
    }

    // ── pieces of a step ───────────────────────────────────────────────

    async nextDue(campaignId) {
        const { rows } = await this.app.query(
            `select * from recipients
              where campaign_id = $1 and status = 'pending'
                and (next_attempt_at is null or next_attempt_at <= now())
              order by seq limit 1`,
            [campaignId],
        );
        return rows[0] || null;
    }

    /**
     * The campaign's senders, in rotation order, with today's counters.
     * The whole row comes along, stored credentials included: this is the
     * object the mailer sends with.
     */
    async loadSenders(senderIds) {
        if (!senderIds?.length) return [];
        const { rows } = await this.app.query(
            `select s.*, coalesce(d.sent, 0) as sent, coalesce(d.failed, 0) as failed, coalesce(d.capped, false) as capped
               from senders s
               left join sender_daily d on d.sender_id = s.id and d.day = (now() at time zone $2)::date
              where s.id = any($1::uuid[])`,
            [senderIds, this.timeZone],
        );
        const byId = new Map(rows.map((row) => [row.id, row]));
        return senderIds.map((id) => byId.get(id)).filter(Boolean);
    }

    isAvailable(sender, now) {
        if (!sender.enabled || sender.status === 'error' || sender.capped) return false;
        if (sender.sent >= sender.daily_limit) return false;
        return (this.cooldowns.get(sender.id) || 0) <= now;
    }

    /** Why nothing can be sent right now, and the earliest that changes. */
    whenAvailable(senders, now) {
        const midnight = this.nextMidnight(now);
        const options = [];
        for (const sender of senders) {
            if (!sender.enabled || sender.status === 'error') continue;
            const coolingUntil = this.cooldowns.get(sender.id) || 0;
            if (coolingUntil > now) options.push({ until: coolingUntil, reason: 'rate_limit' });
            else if (sender.capped || sender.sent >= sender.daily_limit) options.push({ until: midnight, reason: 'daily_limit' });
        }
        if (options.length) return options.sort((a, b) => a.until - b.until)[0];
        // Every sender is switched off or in error: only the user can change that, so just keep looking.
        return { until: now + 30000, reason: 'no_senders' };
    }

    /** Start of the next local day, when daily counters reset. */
    nextMidnight(now) {
        const localDate = (time) => new Date(time).toLocaleDateString('en-CA', { timeZone: this.timeZone });
        const today = localDate(now);

        // Walk forward until the local date changes, then home in on the
        // boundary. Works for any zone, including half-hour offsets.
        let t = now;
        while (localDate(t) === today) t += 6 * 3600 * 1000;
        // `t` is now some time tomorrow; step back while it still would be.
        for (const step of [3600 * 1000, 60 * 1000, 1000]) {
            while (localDate(t - step) !== today) t -= step;
        }
        return t;
    }

    async waitFor(campaign, until, reason, now) {
        if (campaign.wait_reason !== reason || !campaign.wait_until || new Date(campaign.wait_until).getTime() !== until) {
            await this.app.query(`update campaigns set wait_until = $2, wait_reason = $3, updated_at = now() where id = $1`, [
                campaign.id,
                new Date(until),
                reason,
            ]);
        }
        return clamp(until - now, 1000, 60000);
    }

    async clearWait(campaignId) {
        await this.app.query(
            `update campaigns set wait_until = null, wait_reason = null, updated_at = now() where id = $1`,
            [campaignId],
        );
    }

    /**
     * Decide what a failed send means. Returns the recipient's new state.
     * `status: 'requeued'` hands the email back to be tried from another sender.
     */
    async handleFailure(campaign, recipient, sender, attempts, err) {
        this.logger.warn(`[worker] ${sender.email} → ${recipient.email}: ${err.kind}: ${err.message}`);

        switch (err.kind) {
            case 'sender_auth':
            case 'config':
                await this.noteSenderError(sender.id, err.message);
                break;
            case 'sender_limit':
                await this.app.query(
                    `insert into sender_daily (sender_id, day, capped) values ($1, (now() at time zone $2)::date, true)
                     on conflict (sender_id, day) do update set capped = true`,
                    [sender.id, this.timeZone],
                );
                break;
            case 'sender_cooldown':
                this.cooldowns.set(sender.id, Date.now() + (err.cooldownMs || 15 * 60 * 1000));
                break;
            case 'recipient_rejected':
                await this.app.query(
                    `insert into suppressions (email, reason, detail, campaign_id) values ($1, 'rejected', $2, $3)
                     on conflict (email) do nothing`,
                    [recipient.email.toLowerCase(), err.message, campaign.id],
                );
                return { status: 'failed', error: err.message };
            case 'policy_blocked':
                // Their server said this message is not wanted: blaming the
                // address is the point here, and it is remembered for good.
                await this.app.query(
                    `insert into suppressions (email, reason, detail, campaign_id) values ($1, 'policy', $2, $3)
                     on conflict (email) do update set reason = 'policy', detail = $2`,
                    [recipient.email.toLowerCase(), err.message, campaign.id],
                );
                return { status: 'failed', error: err.message };
            case 'message_rejected':
                return { status: 'failed', error: err.message };
            case 'network':
                // This computer could not reach the mail service, so nothing was
                // sent and no email is to blame. The email goes back to the head
                // of the queue and the campaign waits a little; then the same
                // email is tried again. Nothing is failed while the connection
                // is away, however long that is.
                return { status: 'requeued', offline: true, error: `${err.message} Nothing was sent; it waits for the connection.` };
            default: {
                // transient
                if (attempts >= MAX_TRANSIENT_ATTEMPTS) {
                    return {
                        status: 'failed',
                        error: `Gave up after ${MAX_TRANSIENT_ATTEMPTS} attempts. Last error: ${err.message}`,
                    };
                }
                const backoff = TRANSIENT_BACKOFF_MS * 2 ** (attempts - 1);
                return {
                    status: 'requeued',
                    retryAt: new Date(Date.now() + backoff * (0.75 + this.random() * 0.5)),
                    error: err.message,
                };
            }
        }

        // The email itself was not accepted, so it is nobody's failed attempt:
        // it goes back in the queue and will be sent from the next sender.
        if (attempts >= MAX_SENDER_FAILURES) {
            return { status: 'failed', error: `No sender could send this email after ${attempts} tries. Last error: ${err.message}` };
        }
        return { status: 'requeued', error: err.message };
    }

    /**
     * Write the outcome of one send: the recipient, the campaign counters,
     * the rotation cursor and, for a sent email, when the next one may go.
     */
    async record(campaignId, recipient, outcome, nextIndex, senderId, delayMs) {
        const client = await this.app.connect();
        try {
            await client.query('begin');

            if (outcome.status === 'sent') {
                await client.query(
                    `update recipients
                        set status = 'sent', sent_at = now(), provider_message_id = $2,
                            last_error = null, next_attempt_at = null, updated_at = now()
                      where id = $1`,
                    [recipient.id, outcome.messageId],
                );
                // Delivered, so the address is good after all: take it off the
                // suppression list, where an earlier rejection may have put it.
                await client.query('delete from suppressions where email = $1', [recipient.email.toLowerCase()]);
                await client.query(
                    `update campaigns
                        set sent = sent + 1, rotation_index = $2, last_sender_id = $3,
                            wait_reason = null, wait_until = null, updated_at = now()
                      where id = $1`,
                    [campaignId, nextIndex, senderId],
                );
                // The pause before the next email, for every campaign alike.
                await client.query(
                    `insert into settings (key, value) values ('next_send_at', to_jsonb($1::timestamptz))
                     on conflict (key) do update set value = excluded.value, updated_at = now()`,
                    [new Date(Date.now() + delayMs)],
                );
            } else if (outcome.status === 'failed') {
                await client.query(
                    `update recipients set status = 'failed', last_error = $2, updated_at = now() where id = $1`,
                    [recipient.id, outcome.error],
                );
                await client.query(
                    `update campaigns set failed = failed + 1, rotation_index = $2, last_sender_id = $3, updated_at = now()
                      where id = $1`,
                    [campaignId, nextIndex, senderId],
                );
            } else {
                await client.query(
                    `update recipients
                        set status = 'pending', sender_id = null, last_error = $2, next_attempt_at = $3,
                            attempts = attempts - $4, updated_at = now()
                      where id = $1`,
                    [recipient.id, outcome.error, outcome.retryAt || null, outcome.offline ? 1 : 0],
                );
                await client.query(
                    `update campaigns
                        set rotation_index = $2, last_sender_id = $3, wait_reason = $4, wait_until = $5, updated_at = now()
                      where id = $1`,
                    [
                        campaignId,
                        nextIndex,
                        senderId,
                        ...(outcome.offline ? ['network', new Date(Date.now() + this.networkPause())] : [null, null]),
                    ],
                );
            }

            await client.query('commit');
        } catch (err) {
            await client.query('rollback').catch(() => {});
            throw err;
        } finally {
            client.release();
        }

        const { rows } = await this.app.query(`select total, sent, failed, skipped, status from campaigns where id = $1`, [campaignId]);
        const campaign = rows[0];
        if (campaign.status === 'sending' && campaign.sent + campaign.failed + campaign.skipped >= campaign.total) {
            await this.finish(campaignId);
        }
    }

    async skip(recipientId, reason) {
        const client = await this.app.connect();
        try {
            await client.query('begin');
            const skipped = await client.query(
                `update recipients set status = 'skipped', skip_reason = $2, updated_at = now()
                  where id = $1 and status = 'pending' returning campaign_id`,
                [recipientId, reason],
            );
            if (skipped.rowCount) {
                await client.query(
                    `update campaigns set skipped = skipped + 1, updated_at = now() where id = $1`,
                    [skipped.rows[0].campaign_id],
                );
            }
            await client.query('commit');
        } catch (err) {
            await client.query('rollback').catch(() => {});
            throw err;
        } finally {
            client.release();
        }
    }

    async finish(campaignId) {
        await this.app.query(
            `update campaigns
                set status = 'completed', finished_at = now(), wait_reason = null, wait_until = null, next_send_at = null,
                    updated_at = now()
              where id = $1 and status = 'sending'`,
            [campaignId],
        );
    }

    async noteSenderHealthy(senderId) {
        await this.app.query(
            `update senders
                set status = 'ok', error_message = null,
                    last_verified_at = coalesce(last_verified_at, now()), updated_at = now()
              where id = $1 and status <> 'ok'`,
            [senderId],
        );
    }

    async noteSenderError(senderId, message) {
        await this.app.query(`update senders set status = 'error', error_message = $2, updated_at = now() where id = $1`, [
            senderId,
            message,
        ]);
    }

    async countDaily(senderId, column) {
        await this.app.query(
            `insert into sender_daily (sender_id, day, ${column}) values ($1, (now() at time zone $2)::date, 1)
             on conflict (sender_id, day) do update set ${column} = sender_daily.${column} + 1`,
            [senderId, this.timeZone],
        );
    }

    async scalar(sql, ...params) {
        const { rows } = await this.app.query(sql, params);
        return rows[0][Object.keys(rows[0])[0]];
    }
}

/**
 * Called once at start-up. An email that was being sent when the process
 * stopped is put back in the queue. The pause that follows every email is
 * stored, so it still applies across the restart.
 */
export async function recoverAfterRestart(app) {
    const released = await app.query(
        `update recipients set status = 'pending', updated_at = now() where status = 'sending' returning id`,
    );
    return released.rowCount;
}
