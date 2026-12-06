import { hourLabel, roundLabel, statsQuery, timesLabel, WEEKDAYS } from '../lib/stats.js';

/**
 * Statistics over a set of campaigns: one combined total, and the same
 * numbers combined by one thing at a time. The query itself is in
 * lib/stats.js; this runs it and names what comes back.
 */

/**
 * Give every campaign the template its email is, where that can be told.
 * Campaigns made before the template was remembered are matched to a template
 * whose email is exactly theirs. Safe to run again.
 *
 * @returns {Promise<number>} how many campaigns were given a template
 */
export async function rememberTemplates(app) {
    const { rowCount } = await app.query(
        `update campaigns c
            set template_id = t.id
           from (select distinct on (body) id, body from templates order by body, name) t
          where c.template_id is null and c.body = t.body`,
    );
    return rowCount;
}

/**
 * The template an email started from: the one picked, or else — when none was
 * picked — a template whose email is exactly this one.
 *
 * @returns {Promise<string|null>} the template's id
 */
export async function templateOf(app, { templateId, body }) {
    const picked = await app.query('select id from templates where id = $1', [templateId]);
    if (picked.rows[0]) return picked.rows[0].id;
    const same = await app.query('select id from templates where body = $1 order by name limit 1', [body]);
    return same.rows[0]?.id ?? null;
}

const bySent = (a, b) => b.sent - a.sent || String(a.key).localeCompare(String(b.key));
const noneLast = (none) => (a, b) => Number(none(a)) - Number(none(b)) || bySent(a, b);
const byKey = (a, b) => Number(a.key) - Number(b.key);
const mondayFirst = (a, b) => ((Number(a.key) + 6) % 7) - ((Number(b.key) + 6) % 7);

/** The order each view reads best in. */
const ORDER = {
    group: noneLast((row) => row.key === ''),
    round: noneLast((row) => Number(row.key) === 0),
    template: noneLast((row) => row.key === ''),
    day: (a, b) => String(a.key).localeCompare(String(b.key)),
    weekday: mondayFirst,
    hour: byKey,
    localHour: byKey,
    state: noneLast((row) => row.key === ''),
    role: noneLast((row) => row.key === ''),
    times: byKey,
};

/**
 * One statistics view over the campaigns picked by `filter`.
 *
 * `by` is a view of lib/stats.js, or `total` for the combined figures.
 * `label` is null where a row stands for "none" (no group, no template, no
 * round); the page says so in its own words.
 */
export async function runStats(app, { by, filter }) {
    const { sql, params } = statsQuery({ by, filter });
    const { rows } = await app.query(sql, params);

    if (by === 'total') {
        return { ...rows[0], uncounted: rows[0].emails - rows[0].counted };
    }

    if (by === 'campaign') {
        const { rows: templates } = await app.query('select id, name from templates');
        const names = new Map(templates.map((row) => [row.id, row.name]));
        return rows.map((row) => ({ ...row, campaigns: 1, group: row.group_name, template_name: names.get(row.template_id) ?? null }));
    }

    const names = new Map();
    if (by === 'template') {
        const { rows: templates } = await app.query('select id, name from templates');
        for (const row of templates) names.set(row.id, row.name);
    }
    const named = rows.map((row) => {
        if (by === 'group') return { ...row, label: row.key || null };
        if (by === 'round') return { ...row, label: Number(row.key) > 0 ? roundLabel(row.key) : null };
        if (by === 'times') return { ...row, label: timesLabel(row.key) };
        if (by === 'weekday') return { ...row, label: WEEKDAYS[row.key] };
        if (by === 'hour' || by === 'localHour') return { ...row, label: hourLabel(row.key) };
        if (by === 'template') return { ...row, label: names.get(row.key) || (row.key ? 'Deleted template' : null) };
        return row;
    });
    return named.sort(ORDER[by]);
}

/** The groups campaigns have been given, for picking one. */
export async function listGroups(app) {
    const { rows } = await app.query(
        `select group_name as name, count(*)::int as campaigns from campaigns
          where group_name is not null group by group_name order by group_name`,
    );
    return rows;
}

/** The templates and how many campaigns started from each. */
export async function listTemplateUse(app) {
    const { rows } = await app.query(
        `select t.id, t.name, count(c.id)::int as campaigns
           from templates t
           left join campaigns c on c.template_id = t.id
          group by t.id, t.name
          order by lower(t.name)`,
    );
    const own = await app.query(`select count(*)::int as campaigns from campaigns where template_id is null`);
    return { rows, own: own.rows[0].campaigns };
}
