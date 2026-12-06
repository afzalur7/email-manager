import { Router } from 'express';
import { asyncRoute, badRequest } from './errors.js';
import { isUuid, uuidList } from '../lib/validate.js';
import { isDay, VIEWS } from '../lib/stats.js';
import { listGroups, listTemplateUse, runStats } from '../services/stats.js';

/** GET /api/stats — statistics over a set of campaigns, combined by one thing at a time. */

/**
 * The campaigns asked for, read from the page's query string:
 *
 *   from, to     days (inclusive), by the day each campaign started
 *   group        a group's name, or "none" for campaigns without one
 *   template     a template's id, or "own" for emails that started from none
 *   ids          campaign ids, comma-separated
 */
function readFilter(query, timeZone) {
    const from = String(query.from || '');
    const to = String(query.to || '');
    if (from && !isDay(from)) throw badRequest('"from" must be a real day written like 2026-12-06.');
    if (to && !isDay(to)) throw badRequest('"to" must be a real day written like 2026-12-06.');
    const group = String(query.group || '');
    const template = String(query.template || '');
    if (template && template !== 'own' && !isUuid(template)) throw badRequest('"template" must be a template, or "own".');
    return {
        timeZone,
        from,
        to,
        group: query.group === 'none' ? null : group || undefined,
        template: template === 'own' ? null : template || undefined,
        ids: uuidList(String(query.ids || '').split(',')),
    };
}

export function createStatsRouter({ app, timeZone }) {
    const router = Router();

    router.get(
        '/',
        asyncRoute(async (req, res) => {
            const by = String(req.query.by || 'campaign');
            if (!(by in VIEWS)) throw badRequest('Unknown statistics view.');
            const filter = readFilter(req.query, timeZone);
            const [rows, overview, groups, templates] = await Promise.all([
                runStats(app, { by, filter }),
                runStats(app, { by: 'total', filter }),
                listGroups(app),
                listTemplateUse(app),
            ]);
            res.json({ by, overview, rows, groups, templates });
        }),
    );

    router.use((req, res) => res.status(404).json({ error: 'Unknown statistics endpoint.' }));
    return router;
}
