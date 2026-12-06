import { cleanEmail, cleanText, uuidList } from '../lib/validate.js';

/**
 * Turn a selection of candidates, contacts and schools into the list of people
 * an email can actually be sent to.
 *
 * Schools hold no address of their own, so a selected school contributes its
 * contacts. Contacts are linked to a school by school_id, and a few only by
 * the school's name on the record; both are followed. The address the email
 * goes to is always the contact's.
 *
 * The people come from the people database, which this app only ever reads.
 */

const CANDIDATE_COLUMNS = `
    c.id, c.first_name, c.last_name, c.email, c.secondary_email, c.mobile, c.alternate_mobile,
    c.city, c.state, c.state_code, c.zip_code, c.country, c.primary_domain, c.additional_domain,
    c.candidate_status, c.candidate_stage, c.marketed_status, c.source,
    c.specialisation_grades_subjects, c.is_certified, c.experience_years,
    c.current_salary, c.expected_salary, c.current_hourly_rate, c.expected_hourly_rate`;

const CONTACT_COLUMNS = `
    c.id, c.first_name, c.last_name, c.job_title, c.email, c.secondary_email, c.mobile, c.work_phone,
    c.fax, c.department, c.description, c.contact_status, c.school_status,
    c.mailing_city, c.mailing_state, c.mailing_zip, c.mailing_country, c.mailing_state_code,
    c.school_id, c.school_name`;

const SCHOOL_COLUMNS = `
    s.id as s_id, s.school_name as s_school_name, s.status as s_status, s.school_type as s_school_type,
    s.hiring_process as s_hiring_process, s.contact_number as s_contact_number,
    s.contact_extension as s_contact_extension, s.website as s_website, s.mailing_street as s_mailing_street,
    s.mailing_city as s_mailing_city, s.mailing_state as s_mailing_state, s.mailing_zip as s_mailing_zip,
    s.mailing_county as s_mailing_county, s.mailing_country as s_mailing_country`;

const CONTACT_KEYS = [
    'first_name', 'last_name', 'job_title', 'email', 'secondary_email', 'mobile', 'work_phone', 'fax',
    'department', 'description', 'contact_status', 'school_status', 'mailing_city', 'mailing_state',
    'mailing_zip', 'mailing_country', 'mailing_state_code', 'school_name',
];

const SCHOOL_KEYS = {
    s_id: 'id',
    s_school_name: 'school_name',
    s_status: 'status',
    s_school_type: 'school_type',
    s_hiring_process: 'hiring_process',
    s_contact_number: 'contact_number',
    s_contact_extension: 'contact_extension',
    s_website: 'website',
    s_mailing_street: 'mailing_street',
    s_mailing_city: 'mailing_city',
    s_mailing_state: 'mailing_state',
    s_mailing_zip: 'mailing_zip',
    s_mailing_county: 'mailing_county',
    s_mailing_country: 'mailing_country',
};

const CANDIDATES_SQL = `select ${CANDIDATE_COLUMNS} from candidates c where c.id = any($1::uuid[])`;

const CONTACTS_SQL = `
    select ${CONTACT_COLUMNS}, ${SCHOOL_COLUMNS}
    from contacts c
    left join schools s on s.id = c.school_id
    where c.id = any($1::uuid[])`;

const SCHOOL_CONTACTS_BY_ID_SQL = `
    select ${CONTACT_COLUMNS}, ${SCHOOL_COLUMNS}
    from contacts c
    join schools s on s.id = c.school_id
    where c.school_id = any($1::uuid[])`;

// Contacts whose record carries only the school's name. Matching goes through
// schools.school_name_norm, which is indexed, against the same normalisation
// applied to the contact's own text.
const SCHOOL_CONTACTS_BY_NAME_SQL = `
    select ${CONTACT_COLUMNS}, ${SCHOOL_COLUMNS}
    from contacts c
    join schools s on s.school_name_norm = lower(regexp_replace(btrim(c.school_name), '\\s+', ' ', 'g'))
    where c.school_id is null and s.id = any($1::uuid[])`;

const pick = (source, keys) => Object.fromEntries(keys.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]));

function schoolBag(row) {
    if (!row?.s_id) return null;
    return Object.fromEntries(Object.entries(SCHOOL_KEYS).map(([column, key]) => [key, row[column]]));
}

const fullName = (row) => `${cleanText(row.first_name) || ''} ${cleanText(row.last_name) || ''}`.trim();
const byName = (a, b) => a.name.localeCompare(b.name) || a.email.localeCompare(b.email);

/** Which way a person got into the list. A direct selection outranks one that came through a school. */
const ORIGIN_RANK = { candidate: 0, contact: 1, school: 2 };

async function loadPeople(people, selection) {
    const candidateIds = uuidList(selection.candidateIds);
    const contactIds = uuidList(selection.contactIds);
    const schoolIds = uuidList(selection.schoolIds);

    const [candidates, contacts, schoolContacts] = await Promise.all([
        candidateIds.length ? people.query(CANDIDATES_SQL, [candidateIds]).then((result) => result.rows) : [],
        contactIds.length ? people.query(CONTACTS_SQL, [contactIds]).then((result) => result.rows) : [],
        schoolIds.length
            ? Promise.all([
                  people.query(SCHOOL_CONTACTS_BY_ID_SQL, [schoolIds]).then((result) => result.rows),
                  people.query(SCHOOL_CONTACTS_BY_NAME_SQL, [schoolIds]).then((result) => result.rows),
              ]).then((groups) => groups.flat())
            : [],
    ]);

    return { candidateIds, contactIds, schoolIds, candidates, contacts, schoolContacts };
}

/**
 * @param {{ selection: { candidateIds: string[], contactIds: string[], schoolIds: string[] },
 *            skipSuppressed?: boolean, skipEmailedDays?: number|null }} input
 * @returns {Promise<{ summary: object, recipients: object[], excluded: object }>}
 */
export async function resolveSelection({ people: peopleDb, app }, input) {
    const selection = input.selection || {};
    const { candidateIds, contactIds, schoolIds, candidates, contacts, schoolContacts } = await loadPeople(peopleDb, selection);

    const excluded = { invalid: [], duplicate: 0, suppressed: [], recentlyEmailed: [] };
    const found = [];

    const add = (origin, entityType, row, school) => {
        const { email, valid, reason } = cleanEmail(row.email);
        const name = fullName(row);
        if (!valid) {
            excluded.invalid.push({ name, email: row.email, reason });
            return;
        }
        found.push({
            origin,
            entity_type: entityType,
            entity_id: row.id,
            name,
            email,
            school_name:
                entityType === 'candidate' ? null : school?.s_school_name || row.school_name || null,
            merge_data:
                entityType === 'candidate'
                    ? { candidate: row }
                    : {
                          contact: pick(row, CONTACT_KEYS),
                          school: school || (row.school_name ? { school_name: row.school_name } : null),
                      },
        });
    };

    for (const row of candidates) add('candidate', 'candidate', row, null);
    for (const row of contacts) add('contact', 'contact', row, schoolBag(row));
    for (const row of schoolContacts) add('school', 'contact', row, schoolBag(row));

    // One email per address: the same person can be picked up twice, as a
    // contact and again through their school, or as both candidate and contact.
    const seen = new Set();
    let people = [];
    for (const person of found) {
        const key = person.email.toLowerCase();
        if (seen.has(key)) {
            excluded.duplicate += 1;
            continue;
        }
        seen.add(key);
        people.push(person);
    }
    people.sort((a, b) => ORIGIN_RANK[a.origin] - ORIGIN_RANK[b.origin] || byName(a, b));

    const emails = () => people.map((person) => person.email.toLowerCase());

    // Blocked for good: their server marked our mail as spam, or the address
    // was blocked by hand. Left out whatever the toggle says; only the plain
    // "address refused" kind can be included again by turning the toggle off.
    if (people.length) {
        const { rows } = await app.query(`select email, reason from suppressions where email = any($1::text[])`, [emails()]);
        const blocked = new Map(rows.map((row) => [row.email, row.reason]));
        const hard = (reason) => reason === 'policy' || reason === 'manual';
        if (blocked.size) {
            const leftOut = people
                .filter((person) => blocked.has(person.email.toLowerCase()))
                .filter((person) => hard(blocked.get(person.email.toLowerCase())) || input.skipSuppressed)
                .map((person) => ({ name: person.name, email: person.email, reason: blocked.get(person.email.toLowerCase()) }));
            if (leftOut.length) {
                excluded.suppressed = [...(excluded.suppressed || []), ...leftOut];
                const gone = new Set(leftOut.map((person) => person.email.toLowerCase()));
                people = people.filter((person) => !gone.has(person.email.toLowerCase()));
            }
        }
    }

    // Addresses this app emailed recently.
    const days = Math.min(Math.max(Number(input.skipEmailedDays) || 0, 0), 365);
    if (days > 0 && people.length) {
        const interval = `${days} days`;
        const recentlyEmailed = new Set();

        const sentHere = await app.query(
            `select distinct email from recipients
             where status = 'sent' and sent_at > now() - $2::interval and email = any($1::text[])`,
            [emails(), interval],
        );
        for (const row of sentHere.rows) recentlyEmailed.add(String(row.email).toLowerCase());

        if (recentlyEmailed.size) {
            excluded.recentlyEmailed = people
                .filter((person) => recentlyEmailed.has(person.email.toLowerCase()))
                .map((person) => ({ name: person.name, email: person.email }));
            people = people.filter((person) => !recentlyEmailed.has(person.email.toLowerCase()));
        }
    }

    const summary = {
        selected: { candidates: candidateIds.length, contacts: contactIds.length, schools: schoolIds.length },
        schoolContactsFound: schoolContacts.length,
        invalid: excluded.invalid.length,
        duplicate: excluded.duplicate,
        suppressed: excluded.suppressed.length,
        recentlyEmailed: excluded.recentlyEmailed.length,
        recipients: people.length,
    };

    return { summary, recipients: people, excluded };
}

/** The merge context for one person's record — used by the preview and the test email. */
export async function loadMergeContext(people, entityType, entityId) {
    if (entityType === 'candidate') {
        const { rows } = await people.query(CANDIDATES_SQL, [[entityId]]);
        return rows[0] ? { candidate: rows[0] } : null;
    }
    const { rows } = await people.query(CONTACTS_SQL, [[entityId]]);
    if (!rows[0]) return null;
    return { contact: pick(rows[0], CONTACT_KEYS), school: schoolBag(rows[0]) };
}
