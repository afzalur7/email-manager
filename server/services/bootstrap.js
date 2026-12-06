import { createAppPool, createPeoplePool, ensureDatabase, migrate } from '../db/index.js';
import { createVault } from '../lib/vault.js';
import { createMailer } from '../mail/mailer.js';
import { createConnectService } from './connect.js';
import { createMxChecker } from '../lib/mx.js';
import { resolveTimeZone } from './settings.js';
import { CampaignWorker, recoverAfterRestart } from './worker.js';
import { createBounceScanner } from './bounceScanner.js';
import { rememberTemplates } from './stats.js';
import { createHttpApp } from '../http/app.js';

/** Identifies the "allowed to send" lock, so a second copy of the app never sends too. */
const SENDING_LOCK_ID = 7_311_842_009;

/**
 * Bring the whole app up: databases, sender inboxes, the campaign engine and
 * the HTTP side. Returns everything, plus `close()`.
 */
export async function startServices(config, { logger = console, fetchImpl = fetch, checkTtlMs } = {}) {
    const started = Date.now();

    await ensureDatabase(config);
    const app = createAppPool(config);
    await migrate(app);
    // Campaigns that have no template remembered are given the one their email is.
    const templated = await rememberTemplates(app);

    // The zone daily limits are counted in: this computer's, decided once.
    const zone = await resolveTimeZone(app, logger);

    const vault = createVault(config.dataDir);
    const people = createPeoplePool(config);
    const mailer = createMailer({ config, vault, app, fetchImpl });
    const connect = createConnectService({ config, app, vault, logger, fetchImpl, ...(checkTtlMs === undefined ? {} : { checkTtlMs }) });
    const mx = createMxChecker();
    const worker = new CampaignWorker({ app, mailer, mx, timeZone: zone, logger });
    const bounces = createBounceScanner({ app, mailer, config, logger, fetchImpl });

    // The people database is allowed to be missing: the app still starts, and
    // every list simply reports that it cannot be reached. Nothing is brought
    // across from anywhere: the inboxes are the ones signed in to this app.
    let peopleReady = false;
    try {
        await people.query('select 1');
        peopleReady = true;
    } catch (err) {
        logger.warn(`[start] people database "${config.peopleDatabase}" is not reachable yet (${err.message}).`);
    }

    // Only one running copy may send. A second copy that is started by
    // mistake can still be used to look at campaigns, but it must leave the
    // queue alone: tidying up an interrupted email is only safe in the copy
    // that actually sends, so the lock is taken first.
    const lockClient = await app.connect();
    const { rows: lockRows } = await lockClient.query('select pg_try_advisory_lock($1) as held', [SENDING_LOCK_ID]);
    const canSend = lockRows[0].held;

    const released = canSend ? await recoverAfterRestart(app) : 0;
    if (canSend) worker.start();
    bounces.start();

    const express = createHttpApp({ config, people, app, mailer, worker, vault, connect, timeZone: zone, logger });

    logger.log(
        `[start] app database "${config.appDatabase}" ready` +
            (peopleReady ? `; people database "${config.peopleDatabase}" connected` : '') +
            `; daily limits reset at midnight ${zone}` +
            (released ? `; ${released} interrupted email(s) put back in the queue` : '') +
            (templated ? `; ${templated} campaign(s) matched to their template` : '') +
            ` (${Date.now() - started} ms)`,
    );
    if (!canSend) logger.warn('[start] Another copy of Email Manager is already sending. This copy will not send anything.');

    return {
        config,
        app,
        people,
        mailer,
        worker,
        bounces,
        vault,
        timeZone: zone,
        express,
        canSend,
        peopleReady,
        async close() {
            bounces.stop();
            await worker.stop();
            if (canSend) await lockClient.query('select pg_advisory_unlock($1)', [SENDING_LOCK_ID]).catch(() => {});
            lockClient.release();
            await Promise.all([app.end(), people.end().catch(() => {})]);
        },
    };
}
