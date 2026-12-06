import { Router } from 'express';
import { decodeTarget } from '../lib/tracking.js';

/** A one-pixel transparent GIF. */
const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

/**
 * The two addresses that appear inside sent emails: the counting image, and
 * the link redirects that count a click on the way to the real page.
 *
 * They are asked for by mail programs and browsers from anywhere on the
 * internet, so they are mounted before the "this computer only" check — and
 * they expose nothing else: they count, and forward.
 */
export function createTrackingRouter({ app, config, logger = console }) {
    const router = Router();
    const homeFor = () => config.trackingOrigin || config.publicOrigin;

    /** Count one event against the recipient the token belongs to, if any. */
    async function record(token, kind, { targetUrl, userAgent }) {
        const { rows } = await app.query(
            `update recipients set
                 opened_at       = case when $2 = 'open'  then coalesce(opened_at, now())      else opened_at end,
                 open_count      = case when $2 = 'open'  then open_count + 1                  else open_count end,
                 first_click_at  = case when $2 = 'click' then coalesce(first_click_at, now()) else first_click_at end,
                 click_count     = case when $2 = 'click' then click_count + 1                 else click_count end
               where tracking_token = $1
             returning id`,
            [token, kind],
        );
        if (rows[0]) {
            await app.query(
                `insert into recipient_events (recipient_id, kind, target_url, user_agent) values ($1, $2, $3, $4)`,
                [rows[0].id, kind, targetUrl ?? null, String(userAgent || '').slice(0, 300) || null],
            );
        }
    }

    /** A person's mail program asked for this; the answer must never depend on the counting succeeding. */
    async function quietly(promise, req) {
        try {
            await promise;
        } catch (err) {
            logger.warn(`[tracking] could not record ${req.originalUrl}: ${err.message}`);
        }
    }

    router.get('/t/:token', (req, res) => {
        const token = req.params.token.replace(/\.gif$/i, '');
        quietly(record(token, 'open', { userAgent: req.headers['user-agent'] }), req).then(() => {
            res.setHeader('Cache-Control', 'no-store, max-age=0');
            res.setHeader('Content-Type', 'image/gif');
            res.send(PIXEL);
        });
    });

    router.get('/c/:token', (req, res) => {
        const token = req.params.token;
        const target = decodeTarget(req.query.u);
        quietly(record(token, 'click', { targetUrl: target, userAgent: req.headers['user-agent'] }), req).then(() => {
            res.setHeader('Cache-Control', 'no-store');
            res.redirect(302, target || homeFor());
        });
    });

    return router;
}
