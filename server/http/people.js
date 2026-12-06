import { Router } from 'express';
import { asyncRoute, notFound } from './errors.js';
import { cleanEmail, cleanText } from '../lib/validate.js';
import { resolveSelection } from '../services/selection.js';

/**
 * Read-only lists of the candidates, contacts and schools in the people
 * database, with search, filters and paging. Nothing here writes.
 */

// Same test the recipient list uses, so "has an email address" means one thing app-wide.
const EMAIL_RE_SQL = String.raw`'^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$'`;

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const str = (value, max = 120) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
/** Escape LIKE wildcards so a search for "100%" or "a_b" is literal. */
const like = (text) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

/**
 * Turn a search into SQL: every word must appear in at least one of the
 * columns, so "special education" finds "Director of Special Education" and
 * "smith boston" finds the Smiths in Boston.
 */
function searchClause(query, columns, values) {
    return query
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 6)
        .map((word) => {
            values.push(like(word));
            return `(${columns.map((column) => `${column} ilike $${values.length}`).join(' or ')})`;
        })
        .join(' and ');
}

function paging(query) {
    return {
        q: str(query.q),
        state: str(query.state, 2).toUpperCase(),
        sort: str(query.sort, 20),
        page: clamp(Number.parseInt(query.page, 10) || 1, 1, 1_000_000),
        pageSize: clamp(Number.parseInt(query.pageSize, 10) || 50, 10, 200),
    };
}

// Most candidates arrived in one import, so "newest" says little: the name comes first.
const CANDIDATE_SORTS = {
    name: 'c.last_name asc nulls last, c.first_name asc nulls last, c.id',
    newest: 'c.created_at desc, c.id',
    oldest: 'c.created_at asc, c.id',
    state: 'upper(c.state_code) asc nulls last, c.last_name asc nulls last, c.first_name asc nulls last, c.id',
};

const CONTACT_SORTS = {
    newest: 'c.created_at desc, c.id',
    oldest: 'c.created_at asc, c.id',
    name: 'c.last_name asc nulls last, c.first_name asc nulls last, c.id',
    state: 'upper(c.mailing_state_code) asc nulls last, c.last_name asc nulls last, c.first_name asc nulls last, c.id',
};

const SCHOOL_SORTS = {
    newest: 's.created_at desc, s.id',
    oldest: 's.created_at asc, s.id',
    name: 's.school_name asc, s.id',
    state: 'upper(s.mailing_state_code) asc nulls last, s.school_name asc, s.id',
    emailed: 's.school_name asc, s.id',
};
const SPECS = {
    candidates: {
        label: 'candidates',
        alias: 'c',
        filter(p, extra) {
            const where = [];
            const values = [];
            // primary_domain is how candidates are grouped ("SPED teacher",
            // "Speech Language Pathologist"); the specialisation text is empty.
            if (p.q) where.push(searchClause(p.q, ['c.first_name', 'c.last_name', 'c.email', 'c.city', 'c.primary_domain'], values));
            if (/^[A-Z]{2}$/.test(p.state)) {
                values.push(p.state);
                where.push(`upper(c.state_code) = $${values.length}`);
            }
            if (extra) {
                values.push(extra);
                where.push(`c.primary_domain = $${values.length}`);
            }
            return { where: where.join(' and ') || 'true', values };
        },
        select: `c.id, c.first_name, c.last_name, c.email, c.city, c.state_code, c.primary_domain, c.created_at`,
        from: 'from candidates c',
        sorts: CANDIDATE_SORTS,
        extraKey: 'domain',
    },

    contacts: {
        label: 'contacts',
        alias: 'c',
        filter(p, extra) {
            const where = [];
            const values = [];
            if (p.q) where.push(searchClause(p.q, ['c.first_name', 'c.last_name', 'c.email', 'c.job_title', 'c.school_name'], values));
            if (/^[A-Z]{2}$/.test(p.state)) {
                values.push(p.state);
                where.push(`upper(c.mailing_state_code) = $${values.length}`);
            }
            return { where: where.join(' and ') || 'true', values };
        },
        select: `c.id, c.first_name, c.last_name, c.email, c.job_title, c.school_id, c.school_name,
                 c.mailing_city, c.mailing_state_code, c.contact_status, c.created_at`,
        from: 'from contacts c',
        sorts: CONTACT_SORTS,
    },

    schools: {
        label: 'schools',
        alias: 's',
        filter(p, extra, flags = {}) {
            const where = [];
            const values = [];
            if (p.q) where.push(searchClause(p.q, ['s.school_name', 's.mailing_city', 's.mailing_zip', 's.mailing_county', 's.website'], values));
            if (/^[A-Z]{2}$/.test(p.state)) {
                values.push(p.state);
                where.push(`upper(s.mailing_state_code) = $${values.length}`);
            }
            if (extra) {
                values.push(extra);
                where.push(`s.school_type = $${values.length}`);
            }
            // Schools without a contact address cannot be emailed at all.
            if (flags.emailableOnly) {
                where.push(
                    `exists (select 1 from contacts x where x.school_id = s.id and x.email ~* ${EMAIL_RE_SQL})`,
                );
            }
            return { where: where.join(' and ') || 'true', values };
        },
        select: `s.id, s.school_name, s.mailing_city, s.mailing_state, s.mailing_state_code, s.mailing_county,
                 s.mailing_zip, s.school_type, s.status, s.website, s.created_at,
                 (select count(*)::int from contacts x where x.school_id = s.id and x.email ~* ${EMAIL_RE_SQL})
                     as email_contacts`,
        from: 'from schools s',
        sorts: SCHOOL_SORTS,
        extraKey: 'type',
        // Shown by default; `emailable=0` lists every school.
        extraFlag: { key: 'emailable', isOn: (value) => value !== '0', name: 'emailableOnly' },
    },
};

export function createPeopleRouter({ people, app }) {
    const router = Router();

    /** When this app last sent something to each address on the page. */
    async function lastSentHere(rows) {
        const emails = [...new Set(rows.map((row) => cleanEmail(row.email).email).filter(Boolean))];
        if (!emails.length) return new Map();
        const { rows: sent } = await app.query(
            `select email, max(sent_at) as sent_at from recipients
              where status = 'sent' and email = any($1::text[])
              group by email`,
            [emails],
        );
        return new Map(sent.map((row) => [row.email, row.sent_at]));
    }

    async function list(type, req, res) {
        const spec = SPECS[type];
        const p = paging(req.query);
        const sort = spec.sorts[p.sort] ? p.sort : 'name';
        const flags = spec.extraFlag ? { [spec.extraFlag.name]: spec.extraFlag.isOn(req.query[spec.extraFlag.key]) } : {};
        const { where, values } = spec.filter(p, str(req.query[spec.extraKey], 80), flags);
        const from = `${spec.from} where ${where}`;
        const order = spec.sorts[sort];

        const [page, count] = await Promise.all([
            people.query(`select ${spec.select} ${from} order by ${order} limit $${values.length + 1} offset $${values.length + 2}`, [
                ...values,
                p.pageSize,
                (p.page - 1) * p.pageSize,
            ]),
            people.query(`select count(*)::int as total ${from}`, values),
        ]);

        const sentHere = await lastSentHere(page.rows);
        const rows = page.rows.map((row) => ({
            ...row,
            first_name: cleanText(row.first_name),
            last_name: cleanText(row.last_name),
            email: cleanEmail(row.email).email ?? row.email,
            app_last_emailed: sentHere.get(String(row.email).toLowerCase()) || null,
        }));
        res.json({ rows, total: count.rows[0].total, page: p.page, pageSize: p.pageSize });
    }

    async function ids(type, req, res) {
        const spec = SPECS[type];
        const p = paging(req.query);
        const flags = spec.extraFlag ? { [spec.extraFlag.name]: spec.extraFlag.isOn(req.query[spec.extraFlag.key]) } : {};
        const { where, values } = spec.filter(p, str(req.query[spec.extraKey], 80), flags);
        const { rows } = await people.query(`select ${spec.alias}.id ${spec.from} where ${where} order by ${spec.alias}.id`, values);
        res.json({ ids: rows.map((row) => row.id), total: rows.length });
    }

    for (const type of Object.keys(SPECS)) {
        router.get(`/${type}`, asyncRoute((req, res) => list(type, req, res)));
        router.get(`/${type}/ids`, asyncRoute((req, res) => ids(type, req, res)));
    }

    // Values for the filter dropdowns. They change rarely, so they are cached for a while.
    let filterCache = null;
    router.get(
        '/filters',
        asyncRoute(async (req, res) => {
            if (filterCache && Date.now() - filterCache.at < 10 * 60 * 1000) return res.json(filterCache.data);

            const states = (column, table) =>
                people.query(
                    `select upper(${column}) as value, count(*)::int as count from ${table}
                      where ${column} is not null and ${column} <> ''
                      group by 1 order by 2 desc, 1`,
                );
            const [candidateStates, contactStates, schoolStates, domains, schoolTypes] = await Promise.all([
                states('state_code', 'candidates'),
                states('mailing_state_code', 'contacts'),
                states('mailing_state_code', 'schools'),
                people.query(
                    `select primary_domain as value, count(*)::int as count from candidates
                      where primary_domain is not null and primary_domain <> ''
                      group by 1 order by 2 desc, 1`,
                ),
                people.query(
                    `select school_type as value, count(*)::int as count from schools
                      where school_type is not null and school_type <> ''
                      group by 1 order by 2 desc, 1`,
                ),
            ]);
            const data = {
                candidates: { states: candidateStates.rows, domains: domains.rows },
                contacts: { states: contactStates.rows },
                schools: { states: schoolStates.rows, types: schoolTypes.rows },
            };
            filterCache = { at: Date.now(), data };
            res.json(data);
        }),
    );

    /**
     * Work out who a selection will actually reach: the addresses that are
     * duplicated, unreadable, suppressed or emailed recently are left out and
     * reported, so the user sees the real number before starting a campaign.
     */
    router.post(
        '/resolve',
        asyncRoute(async (req, res) => {
            const body = req.body || {};
            const resolved = await resolveSelection(
                { people, app },
                {
                    selection: body.selection || {},
                    skipSuppressed: body.skipSuppressed !== false,
                    skipEmailedDays: Number(body.skipEmailedDays) || 0,
                },
            );
            const first = (list) => list.slice(0, 50);
            res.json({
                summary: resolved.summary,
                sample: resolved.recipients.slice(0, 100).map(({ origin, ...person }) => person),
                excluded: {
                    invalid: first(resolved.excluded.invalid),
                    suppressed: first(resolved.excluded.suppressed),
                    recentlyEmailed: first(resolved.excluded.recentlyEmailed),
                    duplicate: resolved.excluded.duplicate,
                },
            });
        }),
    );

    router.use((req, res) => res.status(404).json({ error: notFound('Unknown people list.').message }));
    return router;
}
