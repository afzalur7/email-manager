/**
 * Statistics over any set of campaigns: one combined total, and the same
 * numbers combined by one thing at a time — campaign, group, template, day,
 * state and so on.
 *
 * Everything is worked out from what the app itself recorded for each email,
 * so the sender needs to supply one thing only: the group's name.
 */

/** The ways a set of campaigns can be combined, in the order the page lists them. */
export const VIEWS = {
    campaign: 'Each campaign',
    group: 'Group',
    round: 'Mailing round',
    template: 'Template',
    day: 'Day',
    weekday: 'Weekday',
    hour: 'Hour of the day',
    localHour: 'Hour of the day, their time',
    state: 'State or country',
    role: 'Role',
    times: 'First time, or again',
};

/** A real day written as 2026-12-06 — not merely the shape of one ("2026-13-40"). */
export function isDay(text) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
    const date = new Date(`${text}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
}

/**
 * The clock people go by in each US state. A state that spans two zones is
 * given the one most of its people live on; anything else is left unknown
 * rather than guessed.
 */
export const US_STATE_ZONES = {
    CT: 'America/New_York',
    DE: 'America/New_York',
    DC: 'America/New_York',
    FL: 'America/New_York',
    GA: 'America/New_York',
    IN: 'America/Indiana/Indianapolis',
    KY: 'America/New_York',
    ME: 'America/New_York',
    MD: 'America/New_York',
    MA: 'America/New_York',
    MI: 'America/Detroit',
    NH: 'America/New_York',
    NJ: 'America/New_York',
    NY: 'America/New_York',
    NC: 'America/New_York',
    OH: 'America/New_York',
    PA: 'America/New_York',
    RI: 'America/New_York',
    SC: 'America/New_York',
    VT: 'America/New_York',
    VA: 'America/New_York',
    WV: 'America/New_York',
    AL: 'America/Chicago',
    AR: 'America/Chicago',
    IL: 'America/Chicago',
    IA: 'America/Chicago',
    LA: 'America/Chicago',
    MN: 'America/Chicago',
    MS: 'America/Chicago',
    MO: 'America/Chicago',
    OK: 'America/Chicago',
    WI: 'America/Chicago',
    TN: 'America/Chicago',
    TX: 'America/Chicago',
    KS: 'America/Chicago',
    NE: 'America/Chicago',
    ND: 'America/North_Dakota/New_Salem',
    SD: 'America/Chicago',
    AZ: 'America/Phoenix',
    CO: 'America/Denver',
    MT: 'America/Denver',
    NM: 'America/Denver',
    UT: 'America/Denver',
    WY: 'America/Denver',
    ID: 'America/Boise',
    CA: 'America/Los_Angeles',
    NV: 'America/Los_Angeles',
    OR: 'America/Los_Angeles',
    WA: 'America/Los_Angeles',
    AK: 'America/Anchorage',
    HI: 'Pacific/Honolulu',
    PR: 'America/Puerto_Rico',
};

/** The zone a place goes by, or null when it is not known. */
export const zoneFor = (stateCode) => US_STATE_ZONES[String(stateCode || '').trim().toUpperCase()] || null;

/** "1st", "2nd", "3rd", "4th" … */
export function ordinal(n) {
    const value = Number(n);
    const tail = value % 100;
    const suffix = tail >= 11 && tail <= 13 ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[value % 10] || 'th';
    return `${value}${suffix}`;
}

/** What a round number is called: the first time a group was mailed, and so on. */
export const roundLabel = (n) => (Number(n) <= 3 ? `${ordinal(n)} mailing to the group` : 'Fourth mailing or later');

/** The first email a person got from this app, the second, and so on. */
export const timesLabel = (n) => ({ 1: 'First email to the person', 2: 'Second email', 3: 'Third email' }[Number(n)] || 'Fourth email or later');

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const clock = (h) => `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? 'am' : 'pm'}`;

/** "9 am – 10 am" for an hour of the day. */
export const hourLabel = (hour) => `${clock(Number(hour))} – ${clock((Number(hour) + 1) % 24)}`;

// ── the SQL ────────────────────────────────────────────────────────────────

const bag = (name) => `(r.merge_data->'${name}')`;
const text = (...parts) => `nullif(btrim(coalesce(${parts.join(', ')})), '')`;

/** A US state's two letters, whichever kind of record the person came from. */
const STATE_CODE = text(`${bag('candidate')}->>'state_code'`, `${bag('contact')}->>'mailing_state_code'`);
const STATE_NAME = text(`${bag('candidate')}->>'state'`, `${bag('contact')}->>'mailing_state'`);
const COUNTRY = text(`${bag('candidate')}->>'country'`, `${bag('contact')}->>'mailing_country'`, `${bag('school')}->>'mailing_country'`);
/** The place a person is in: their state in the United States, their country anywhere else. */
const PLACE = `case when ${COUNTRY} is null or lower(${COUNTRY}) in ('us', 'usa', 'u.s', 'u.s.', 'united states', 'united states of america')
                   then coalesce(${STATE_CODE}, ${STATE_NAME}) else ${COUNTRY} end`;
const ROLE = text(`${bag('candidate')}->>'primary_domain'`, `${bag('contact')}->>'job_title'`);

/** `case <state> when 'CT' then 'America/New_York' … end`: the zone of a US state. */
const ZONE_OF = `case upper(${STATE_CODE}) ${Object.entries(US_STATE_ZONES)
    .map(([code, zone]) => `when '${code}' then '${zone}'`)
    .join(' ')} end`;

/**
 * The query for one statistics view.
 *
 * `picked` is the set of campaigns asked for — those that sent email, or tried
 * to and failed — and `mail` one row per email of theirs that went out. Opens
 * and clicks are counted over tracked emails only (`counted`): the others went
 * out before anything was counted, and would pull every rate down for no reason.
 *
 * @param {{ by: string, filter: { timeZone: string, from?: string, to?: string, group?: string|null,
 *                                 template?: string|null, ids?: string[] } }} input
 * @returns {{ sql: string, params: any[] }}
 */
export function statsQuery({ by, filter }) {
    const params = [];
    const p = (value) => {
        params.push(value);
        return `$${params.length}`;
    };
    // The app's zone is a parameter only when something in the query uses it.
    let tz = '';
    const zone = () => tz || (tz = p(filter.timeZone));

    const conditions = ['c.sent + c.failed > 0'];
    if (filter.from) conditions.push(`(coalesce(c.started_at, c.created_at) at time zone ${zone()})::date >= ${p(filter.from)}::date`);
    if (filter.to) conditions.push(`(coalesce(c.started_at, c.created_at) at time zone ${zone()})::date <= ${p(filter.to)}::date`);
    if (filter.group === null) conditions.push('c.group_name is null');
    else if (filter.group) conditions.push(`c.group_name = ${p(filter.group)}`);
    if (filter.template === null) conditions.push('c.template_id is null');
    else if (filter.template) conditions.push(`c.template_id = ${p(filter.template)}::uuid`);
    if (filter.ids?.length) conditions.push(`c.id = any(${p(filter.ids)}::uuid[])`);

    const picked = `picked as (
            select c.id, c.name, c.group_name, c.template_id, c.sent, c.failed, c.skipped, c.total,
                   c.tracking_origin is not null as counted, coalesce(c.started_at, c.created_at) as started
              from campaigns c
             where ${conditions.join(' and ')})`;
    // Every mailing every group has had, so a round keeps its number when only some campaigns are picked.
    const rounds = `rounds as (
            select c.id, row_number() over (partition by c.group_name order by coalesce(c.started_at, c.created_at), c.id)::int as round
              from campaigns c
             where c.group_name is not null and c.sent > 0)`;
    // Every email every person has had, so "first time or again" does not depend on what is picked.
    const history = `history as (
            select r.id, row_number() over (partition by lower(r.email) order by r.sent_at, r.id)::int as nth
              from recipients r
             where r.status = 'sent')`;

    const mail = (key, joins = []) => `mail as (
            select r.id, r.campaign_id, lower(r.email) as email, r.sent_at,
                   p.counted, r.opened_at is not null as opened, r.first_click_at is not null as clicked,
                   r.bought_at is not null as bought, ${key}
              from recipients r
              join picked p on p.id = r.campaign_id
              ${joins.join('\n              ')}
             where r.status = 'sent')`;
    const totals = `count(*) filter (where m.opened)::int as opened, count(*) filter (where m.clicked)::int as clicked,
                   count(*) filter (where m.opened or m.clicked)::int as engaged, count(*) filter (where m.bought)::int as bought,
                   count(distinct m.email)::int as people`;

    if (by === 'campaign') {
        const sql = `with ${picked}, ${rounds}, ${mail("''")}
            select p.id, p.name, p.group_name, p.template_id, p.started, p.sent, p.failed, p.skipped, p.total,
                   coalesce(rd.round, 0)::int as round, coalesce(a.counted, 0)::int as counted,
                   coalesce(a.opened, 0)::int as opened, coalesce(a.clicked, 0)::int as clicked,
                   coalesce(a.engaged, 0)::int as engaged, coalesce(a.bought, 0)::int as bought,
                   coalesce(a.people, 0)::int as people, a.first_sent, a.last_sent
              from picked p
              left join rounds rd on rd.id = p.id
              left join (
                  select m.campaign_id, count(*) filter (where m.counted)::int as counted, ${totals},
                         min(m.sent_at) as first_sent, max(m.sent_at) as last_sent
                    from mail m
                   group by m.campaign_id
              ) a on a.campaign_id = p.id
             order by p.started desc, p.id`;
        return { sql, params };
    }

    if (by === 'total') {
        const sql = `with ${picked}, ${mail("''")}
            select (select count(*)::int from picked) as campaigns,
                   (select coalesce(sum(p.sent), 0)::int from picked p) as sent,
                   (select coalesce(sum(p.failed), 0)::int from picked p) as failed,
                   (select coalesce(sum(p.skipped), 0)::int from picked p) as skipped,
                   (select coalesce(sum(p.total), 0)::int from picked p) as total,
                   count(*)::int as emails, count(*) filter (where m.counted)::int as counted, ${totals}
              from mail m`;
        return { sql, params };
    }

    // Each key is made only for the view asked for, so no parameter is supplied that the query does not use.
    const day = (part) => `(${part} at time zone ${zone()})`;
    const views = {
        group: () => "coalesce(p.group_name, '')",
        round: () => 'coalesce(rd.round, 0)::int',
        template: () => "coalesce(p.template_id::text, '')",
        day: () => `to_char(${day('r.sent_at')}, 'YYYY-MM-DD')`,
        weekday: () => `extract(dow from ${day('r.sent_at')})::int`,
        hour: () => `extract(hour from ${day('r.sent_at')})::int`,
        localHour: () => `extract(hour from r.sent_at at time zone (${ZONE_OF}))::int`,
        state: () => PLACE,
        role: () => ROLE,
        times: () => 'least(h.nth, 4)::int',
    };
    /** What each view needs besides the campaigns and their emails. */
    const needs = {
        round: { cte: rounds, join: 'left join rounds rd on rd.id = p.id' },
        localHour: { only: 'm.k is not null' },
        state: { text: true },
        role: { text: true },
        times: { cte: history, join: 'join history h on h.id = r.id' },
    };
    const makeKey = views[by];
    if (!makeKey) throw new Error(`Unknown statistics view: ${by}`);
    const view = { key: makeKey(), ...(needs[by] || {}) };

    // A free-text place or role is grouped without regard to case and spacing; one spelling stands for all.
    const key = view.text ? `lower(${view.key})` : view.key;
    const sql = `with ${picked}${view.cte ? `, ${view.cte}` : ''}, ${mail(`${key} as k${view.text ? `, ${view.key} as spelling` : ''}`, view.join ? [view.join] : [])}
            select ${view.text ? "coalesce(m.k, '')" : 'm.k'} as key, ${view.text ? "min(coalesce(m.spelling, ''))" : 'm.k'} as label,
                   count(distinct m.campaign_id)::int as campaigns, count(*)::int as sent,
                   count(*) filter (where m.counted)::int as counted, ${totals}
              from mail m
             where true${view.only ? ` and ${view.only}` : ''}
             group by 1`;
    return { sql, params };
}
