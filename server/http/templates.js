import { Router } from 'express';
import { asyncRoute, badRequest, notFound } from './errors.js';
import { isUuid } from '../lib/validate.js';

/**
 * The email templates a campaign can start from. They belong to this app
 * alone: made, changed and removed here, and stored in its own database.
 */

const MAX_TEMPLATES = 500;

const tidy = (value) => String(value ?? '').trim();
const cleanTemplate = (body) => {
    const name = tidy(body?.name).slice(0, 120);
    const subject = tidy(body?.subject).slice(0, 500);
    const templateBody = String(body?.body ?? '').trim();
    if (!name) throw badRequest('Give the template a name.');
    if (!subject && !/<img\b/i.test(templateBody)) throw badRequest('Give the template a subject line and a message.');
    return { name, subject, body: templateBody };
};

export function createTemplatesRouter({ app }) {
    const router = Router();

    async function loadTemplate(id) {
        if (!isUuid(id)) throw notFound('Template not found.');
        const { rows } = await app.query('select * from templates where id = $1', [id]);
        if (!rows[0]) throw notFound('Template not found.');
        return rows[0];
    }

    async function listTemplates() {
        const { rows } = await app.query('select id, name, subject, body, updated_at from templates order by lower(name)');
        return { rows };
    }

    router.get(
        '/',
        asyncRoute(async (req, res) => {
            res.json(await listTemplates());
        }),
    );

    router.post(
        '/',
        asyncRoute(async (req, res) => {
            const { count } = (await app.query('select count(*)::int as count from templates')).rows[0];
            if (count >= MAX_TEMPLATES) throw badRequest(`There can be at most ${MAX_TEMPLATES} templates.`);
            const template = cleanTemplate(req.body);
            const { rows } = await app.query(
                `insert into templates (name, subject, body) values ($1, $2, $3) returning *`,
                [template.name, template.subject, template.body],
            );
            res.status(201).json({ template: rows[0], ...(await listTemplates()) });
        }),
    );

    router.patch(
        '/:id',
        asyncRoute(async (req, res) => {
            await loadTemplate(req.params.id);
            const template = cleanTemplate(req.body);
            const { rows } = await app.query(
                `update templates set name = $2, subject = $3, body = $4, updated_at = now() where id = $1 returning *`,
                [req.params.id, template.name, template.subject, template.body],
            );
            res.json({ template: rows[0], ...(await listTemplates()) });
        }),
    );

    router.delete(
        '/:id',
        asyncRoute(async (req, res) => {
            await loadTemplate(req.params.id);
            await app.query('delete from templates where id = $1', [req.params.id]);
            res.json({ deleted: true, ...(await listTemplates()) });
        }),
    );

    router.use((req, res) => res.status(404).json({ error: 'Unknown templates endpoint.' }));
    return router;
}
