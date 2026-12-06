import { Router } from 'express';
import { asyncRoute } from './errors.js';
import { isSignInProvider } from '../lib/oauth.js';

/** Repeated parameters are not expected; one value is taken. */
const single = (value) => (Array.isArray(value) ? value[0] : value);

/**
 * The two addresses the browser itself visits when an inbox is added by
 * signing in to it:
 *
 *   /connect/<google|microsoft>/start      the way out, to the sign-in page
 *   /connect/<google|microsoft>/callback   the way back, with a code
 *
 * Both end in a redirect. The way back lands on the Senders page, which says
 * how it went.
 */
export function createConnectRouter({ connect }) {
    const router = Router();

    router.get('/:provider/start', (req, res) => {
        const { provider } = req.params;
        if (!isSignInProvider(provider)) return res.status(404).type('text').send('Unknown sign-in service.');
        try {
            res.redirect(302, connect.begin(provider).url);
        } catch (err) {
            res.status(503).type('text').send(err.message);
        }
    });

    router.get(
        '/:provider/callback',
        asyncRoute(async (req, res) => {
            const { provider } = req.params;
            if (!isSignInProvider(provider)) return res.status(404).type('text').send('Unknown sign-in service.');
            const query = Object.fromEntries(Object.entries(req.query).map(([key, value]) => [key, single(value)]));
            const result = await connect.finish(provider, query);

            const back = new URLSearchParams();
            if (result.ok) back.set('connected', result.email);
            else {
                back.set('connectError', result.reason);
                if (result.kind) back.set('connectKind', result.kind);
            }
            res.redirect(302, `/senders?${back.toString()}`);
        }),
    );

    return router;
}

/** What the Senders page asks before offering the sign-in buttons. */
export function createConnectApiRouter({ connect }) {
    const router = Router();

    router.get(
        '/setup',
        asyncRoute(async (req, res) => {
            res.json({
                google: { redirectUri: connect.callbackAddress('google') },
                microsoft: { redirectUri: connect.callbackAddress('microsoft') },
            });
        }),
    );

    router.get(
        '/:provider/status',
        asyncRoute(async (req, res) => {
            const { provider } = req.params;
            if (!isSignInProvider(provider)) return res.status(404).json({ error: 'Unknown sign-in service.' });
            res.json(await connect.check(provider));
        }),
    );

    return router;
}
