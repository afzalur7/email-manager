/** Small key/value store in the app database (currently only the time zone). */

export async function getSetting(app, key, fallback = null) {
    const { rows } = await app.query('select value from settings where key = $1', [key]);
    return rows[0] ? rows[0].value : fallback;
}

export async function setSetting(app, key, value) {
    await app.query(
        `insert into settings (key, value) values ($1, $2)
         on conflict (key) do update set value = excluded.value, updated_at = now()`,
        [key, JSON.stringify(value)],
    );
}

/**
 * Zone names JavaScript likes to report that Postgres may not know, because
 * newer Linux systems ship them only as legacy aliases.
 */
const LEGACY_NAMES = {
    'Asia/Calcutta': 'Asia/Kolkata',
    'Asia/Saigon': 'Asia/Ho_Chi_Minh',
    'Asia/Rangoon': 'Asia/Yangon',
    'Asia/Katmandu': 'Asia/Kathmandu',
    'Asia/Dacca': 'Asia/Dhaka',
    'Asia/Chungking': 'Asia/Chongqing',
    'Asia/Ulan_Bator': 'Asia/Ulaanbaatar',
    'Asia/Thimbu': 'Asia/Thimphu',
    'Asia/Ashkhabad': 'Asia/Ashgabat',
    'America/Godthab': 'America/Nuuk',
    'Europe/Kiev': 'Europe/Kyiv',
    'US/Eastern': 'America/New_York',
    'US/Central': 'America/Chicago',
    'US/Mountain': 'America/Denver',
    'US/Pacific': 'America/Los_Angeles',
};

async function postgresKnows(app, zone) {
    try {
        await app.query(`select now() at time zone $1`, [zone]);
        return true;
    } catch {
        return false;
    }
}

/** Minutes east of UTC that a zone is at a given instant, as JavaScript sees it. */
function jsOffsetMinutes(zone, instant) {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
    }).formatToParts(instant);
    const get = (type) => Number(parts.find((part) => part.type === type).value);
    const wallClock = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
    return Math.round((wallClock - instant.getTime()) / 60000);
}

/** The same, according to Postgres. */
async function postgresOffsetMinutes(app, zone, instant) {
    const { rows } = await app.query(
        `select extract(epoch from (($2::timestamptz at time zone $1) - ($2::timestamptz at time zone 'UTC'))) / 60 as minutes`,
        [zone, instant],
    );
    return Math.round(Number(rows[0].minutes));
}

/**
 * Find a zone name Postgres accepts that behaves like `detected`: the name
 * itself, its modern spelling, or failing that a zone with the same clock all
 * year round in the same part of the world.
 */
async function findUsableZone(app, detected, logger) {
    const candidates = [detected, LEGACY_NAMES[detected]].filter(Boolean);
    for (const candidate of candidates) {
        if (await postgresKnows(app, candidate)) {
            if (candidate !== detected) logger?.warn(`[start] Using time zone "${candidate}" in place of "${detected}", which Postgres does not know.`);
            return candidate;
        }
    }

    // Fall back: same offset now, then confirm it matches through the year.
    const area = detected.includes('/') ? `${detected.split('/')[0]}/%` : '%';
    const now = new Date();
    let offset;
    try {
        offset = jsOffsetMinutes(detected, now);
    } catch {
        return 'UTC';
    }
    const { rows } = await app.query(
        `select name from pg_timezone_names where name like $1 and utc_offset = make_interval(mins => $2) order by length(name), name`,
        [area, offset],
    );
    const samples = [0, 90, 180, 270].map((days) => new Date(now.getTime() + days * 24 * 3600 * 1000));
    for (const { name } of rows) {
        let same = true;
        for (const instant of samples) {
            if ((await postgresOffsetMinutes(app, name, instant)) !== jsOffsetMinutes(detected, instant)) {
                same = false;
                break;
            }
        }
        if (same) {
            logger?.warn(`[start] Using time zone "${name}" in place of "${detected}", which Postgres does not know. They keep the same clock.`);
            return name;
        }
    }
    logger?.warn(`[start] No usable match for time zone "${detected}"; daily limits will reset at midnight UTC.`);
    return 'UTC';
}

/**
 * The zone "today" is counted in, i.e. when daily sending limits reset.
 * Detected from this computer's clock setting the first time, then stored.
 * `APP_TIMEZONE` in .env overrides it with an explicit name.
 */
export async function resolveTimeZone(app, logger = console) {
    const stored = await getSetting(app, 'timezone');
    if (typeof stored === 'string' && stored && (await postgresKnows(app, stored))) return stored;

    const zone = await findUsableZone(app, process.env.APP_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', logger);
    await setSetting(app, 'timezone', zone);
    return zone;
}
