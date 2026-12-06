import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import { HttpError } from './errors.js';
import { createPeopleRouter } from './people.js';
import { createSendersRouter } from './senders.js';
import { createCampaignsRouter } from './campaigns.js';
import { createMiscRouter } from './misc.js';
import { createConnectApiRouter, createConnectRouter } from './connect.js';
import { createTemplatesRouter } from './templates.js';
import { createTrackingRouter } from './tracking.js';
import { createStatsRouter } from './stats.js';

/** Host names that always refer to this computer. */
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1']);

/** True for errors that mean a database could not be reached rather than a query was wrong. */
const isConnectionError = (err) => err?.code === 'ECONNREFUSED' || err?.code === '3D000' || /^08|^57P0/.test(err?.code || '');

/**
 * The whole HTTP side: the JSON API under /api and, once built, the web
 * interface.
 *
 * The app has no login screen — it holds working mailboxes — so it is written
 * for a browser on this same computer and refuses everything else:
 *
 *   - requests whose Host is not this machine (stops other devices and
 *     DNS-rebinding pages from reaching the API), unless listed in ALLOWED_HOSTS;
 *   - state-changing requests that did not originate from the app's own page.
 */
export function createHttpApp({ config, people, app, mailer, worker, vault, connect, timeZone, logger = console }) {
    const http = express();
    http.disable('x-powered-by');

    // The counting image and the link redirects inside sent emails come from
    // mail programs and browsers anywhere, so they stand before the "this
    // computer only" check — and they expose nothing else: these two paths
    // count, and forward.
    http.use(createTrackingRouter({ app, config, logger }));

    http.use((req, res, next) => {
        let hostname = '';
        try {
            hostname = new URL(`http://${req.headers.host || ''}`).hostname.toLowerCase();
        } catch {
            return res.status(400).json({ error: 'Bad Host header.' });
        }
        if (!LOCAL_HOSTNAMES.has(hostname) && !config.allowedHosts.includes(hostname)) {
            return res.status(403).json({ error: 'This app only answers to this computer.' });
        }
        next();
    });

    http.use((req, res, next) => {
        if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
        if (req.get('origin') && req.get('origin') !== `${req.protocol}://${req.get('host')}`) {
            return res.status(403).json({ error: 'The request did not come from the Email Manager page.' });
        }
        // A browser form or redirect can produce a body without a preflight; JSON cannot.
        const hasBody = req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] || 0) > 0;
        if (hasBody && !req.is('application/json')) {
            return res.status(415).json({ error: 'Requests to the app must be JSON.' });
        }
        next();
    });
    http.use(express.json({ limit: '64mb' }));

    http.use('/api/people', createPeopleRouter({ people, app }));
    http.use('/api/senders', createSendersRouter({ app, mailer, worker, vault, timeZone }));
    http.use('/api/campaigns', createCampaignsRouter({ config, people, app, worker, timeZone }));
    http.use('/api/templates', createTemplatesRouter({ app }));
    http.use('/api/stats', createStatsRouter({ app, timeZone }));
    http.use('/api', createMiscRouter({ config, people, app, mailer, timeZone, logger, version: readVersion(config.root) }));
    http.use('/api/connect', createConnectApiRouter({ connect }));

    // The way out to Google's and Microsoft's sign-in pages, and the way back.
    http.use('/connect', createConnectRouter({ connect }));

    http.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

    // eslint-disable-next-line no-unused-vars
    http.use(async (err, req, res, next) => {
        if (res.headersSent) return next(err);

        if (err instanceof HttpError) {
            return res.status(err.status).json({ error: err.message, ...err.extra });
        }
        if (err?.type === 'entity.parse.failed') {
            return res.status(400).json({ error: 'The request was not valid JSON.' });
        }
        if (err?.type === 'entity.too.large') {
            return res.status(413).json({ error: 'The selection is too large to send in one request.' });
        }

        // A connection error could come from either database; say which one.
        if (isConnectionError(err)) {
            let peopleReachable = true;
            try {
                await people.query('select 1');
            } catch {
                peopleReachable = false;
            }
            if (!peopleReachable) {
                return res.status(503).json({
                    error: `The people database "${config.peopleDatabase}" cannot be reached. Check that the name in .env is right, that Postgres is running, and that the database exists.`,
                });
            }
        }

        logger.error(`[http] ${req.method} ${req.originalUrl} failed:`, err);
        res.status(500).json({ error: 'Something went wrong on the server. The details are in the terminal where the app is running.' });
    });

    const dist = path.join(config.root, 'dist');
    if (fs.existsSync(path.join(dist, 'index.html'))) {
        http.use(
            express.static(dist, {
                setHeaders: (res, file) => res.setHeader('Cache-Control', file.endsWith('index.html') ? 'no-cache' : 'max-age=31536000, immutable'),
            }),
        );
        http.get('*', (req, res) => res.sendFile(path.join(dist, 'index.html')));
    } else {
        http.get('/', (req, res) =>
            res
                .status(503)
                .type('text')
                .send('The web interface has not been built yet. Run "npm run build" in the project folder, then reload this page.'),
        );
    }

    return http;
}

function readVersion(root) {
    try {
        return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
    } catch {
        return '0.0.0';
    }
}
