/**
 * End to end: the real server, reading people from the real people database
 * on this machine (which it must only ever read), sending through a local
 * SMTP sink and fake Google / Microsoft endpoints. No real mailbox is ever
 * touched.
 *
 * Its own database, email_manager_test, is dropped and rebuilt on every run.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { loadConfig } from '../server/config.js';
import { createPeoplePool } from '../server/db/index.js';
import { startServices } from '../server/services/bootstrap.js';
import { recoverAfterRestart } from '../server/services/worker.js';
import { rememberTemplates } from '../server/services/stats.js';
import { header, startFakeProviders, startSmtpSink } from './helpers.js';

const TEST_DB = 'email_manager_test';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A raw HTTP request, for the checks the browser's fetch will not let us make. */
function rawRequest(port, requestPath, { method = 'GET', headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, method, path: requestPath, headers }, (res) => {
            let data = '';
            res.on('data', (chunk) => (data += chunk));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: data }));
        });
        req.on('error', reject);
        if (body) req.write(body);
        req.end();
    });
}

test('end to end', { timeout: 240_000 }, async (t) => {
    const admin = new pg.Client({ host: '/var/run/postgresql', user: os.userInfo().username, database: 'postgres' });
    await admin.connect();

    const peopleDb = new pg.Client({ host: '/var/run/postgresql', user: os.userInfo().username, database: 'crm_mirror' });
    try {
        await peopleDb.connect();
        await peopleDb.end();
    } catch {
        await admin.end();
        return t.skip('The people database (crm_mirror) is not reachable on this machine.');
    }

    // ── bring everything up ───────────────────────────────────────────────

    await admin.query(`drop database if exists ${TEST_DB} with (force)`);
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'em-e2e-'));
    const sink = await startSmtpSink();
    const fake = await startFakeProviders();
    const quiet = { log() {}, warn() {}, error: console.error };

    const config = loadConfig({
        PGHOST: '/var/run/postgresql',
        PGUSER: os.userInfo().username,
        PEOPLE_DB: 'crm_mirror',
        APP_DB: TEST_DB,
        DATA_DIR: dataDir,
        SMTP_ALLOW_PLAINTEXT: '1',
        GOOGLE_CLIENT_ID: 'google-client',
        GOOGLE_CLIENT_SECRET: 'google-secret',
        GOOGLE_AUTH_URL: `${fake.base}/google/auth`,
        GOOGLE_TOKEN_URL: `${fake.base}/google/token`,
        GOOGLE_USERINFO_URL: `${fake.base}/google/userinfo`,
        GOOGLE_API_BASE: `${fake.base}/google`,
        MICROSOFT_CLIENT_ID: 'microsoft-client',
        MICROSOFT_CLIENT_SECRET: 'microsoft-secret',
        MICROSOFT_TENANT_ID: 'common',
        MICROSOFT_AUTH_BASE: `${fake.base}/ms`,
        GRAPH_API_BASE: `${fake.base}/graph`,
        TRACKING_ORIGIN: 'https://track.example.com',
        BOUNCE_SCAN_MINUTES: '0',
    });

    const services = await startServices(config, { logger: quiet, checkTtlMs: 0 });

    // Every statement the app sends to the people database is kept, so the end
    // of this run can prove it was only ever read.
    const peopleStatements = [];
    const peopleQuery = services.people.query.bind(services.people);
    services.people.query = (text, ...rest) => {
        peopleStatements.push(String(typeof text === 'string' ? text : text?.text || ''));
        return peopleQuery(text, ...rest);
    };

    const server = services.express.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.on('listening', resolve));
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;
    const db = services.app;

    t.after(async () => {
        await services.close();
        await new Promise((resolve) => server.close(resolve));
        await sink.close();
        await fake.close();
        await admin.query(`drop database if exists ${TEST_DB} with (force)`);
        await admin.end();
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    // ── helpers ───────────────────────────────────────────────────────────

    const call = async (method, requestPath, body) => {
        const res = await fetch(base + requestPath, {
            method,
            headers: body === undefined ? { Origin: base } : { 'Content-Type': 'application/json', Origin: base },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: res.status, ...(await res.json()) };
    };
    const api = {
        get: (requestPath) => call('GET', requestPath),
        post: (requestPath, body) => call('POST', requestPath, body),
        patch: (requestPath, body) => call('PATCH', requestPath, body),
        del: (requestPath, body = {}) => call('DELETE', requestPath, body),
    };

    const until = async (check, label, timeout = 20000) => {
        const end = Date.now() + timeout;
        for (;;) {
            const value = await check();
            if (value) return value;
            if (Date.now() > end) throw new Error(`Timed out waiting for ${label}`);
            await sleep(100);
        }
    };
    /** Statistics for a set of campaigns: `stats({ by: .group. })`, with any of the page's filters. */
    const stats = (params = {}) => {
        const search = new URLSearchParams(params);
        const text = search.toString();
        return call('GET', `/api/stats${text ? `?${text}` : ''}`);
    };
    const campaignRow = async (id) => (await db.query('select * from campaigns where id = $1', [id])).rows[0];
    const recipientsOf = async (id) => (await db.query('select * from recipients where campaign_id = $1 order by seq', [id])).rows;
    const senderRow = async (id) => (await db.query('select * from senders where id = $1', [id])).rows[0];
    const completed = (id, timeout) =>
        until(async () => {
            const row = await campaignRow(id);
            return row.status === 'completed' && row;
        }, `the campaign to complete`, timeout);
    const ids = (list, from, to) => list.slice(from, to).map((row) => row.id);

    const addSender = async ({
        email,
        provider,
        refreshToken = 'rt-1',
        smtpUser = email,
        password = 'app-password',
        dailyLimit = 150,
        enabled = true,
        status = 'ok',
    }) => {
        const secret = provider === 'smtp' ? { password } : { refreshToken };
        const { rows } = await db.query(
            `insert into senders (email, provider, from_name, secret_enc, smtp_host, smtp_port, smtp_secure, smtp_user,
                                  daily_limit, enabled, status)
             values ($1, $2, 'Test Sender', $3, '127.0.0.1', $4, false, $5, $6, $7, $8) returning *`,
            [email, provider, services.vault.encrypt(secret), sink.port, smtpUser, dailyLimit, enabled, status],
        );
        return rows[0];
    };

    /** Created through the API as a draft, with the pause cut to one second, then started. `extra` holds anything else the campaign remembers, such as its group. */
    const startCampaign = async ({ selection, senderIds, subject = 'Hello {{contact.first_name}}', body = '<p>Dear {{contact.first_name}},</p><p>Regards, {{sender.name}}</p>', ...extra }) => {
        const created = await api.post('/api/campaigns', { selection, senderIds, subject, body, startNow: false, minDelaySec: 30, maxDelaySec: 60, ...extra });
        assert.equal(created.status, 201, created.error);
        await db.query(`update campaigns set min_delay_sec = 1, max_delay_sec = 1 where id = $1`, [created.campaign.id]);
        const started = await api.post(`/api/campaigns/${created.campaign.id}/start`);
        assert.equal(started.status, 200, started.error);
        return created.campaign;
    };

    // Real people records, so the selection queries run against the real database.
    const peopleRows = async (sql, ...params) => (await services.people.query(sql, params)).rows;
    const candidates = await peopleRows(`select id, email, first_name from candidates where state_code = 'MA' and email ilike '%gmail.com' order by id limit 14`);
    const schools = await peopleRows(`select s.id from schools s where exists (select 1 from contacts c where c.school_id = s.id) order by s.id limit 3`);
    assert.ok(candidates.length === 14 && schools.length === 3, 'the people database has enough records to pick from');

    // ── the app keeps itself to this computer ─────────────────────────────

    await t.test('requests are refused unless they come from this machine and from the app itself', async () => {
        assert.equal((await rawRequest(port, '/api/health')).status, 200);
        assert.equal((await rawRequest(port, '/api/health', { headers: { Host: 'evil.example' } })).status, 403, 'another host name is refused');
        // From the app itself, a JSON body and a body-less action both get through to the routes.
        assert.equal((await call('POST', '/api/health', {})).status, 404);
        assert.equal((await call('POST', '/api/health')).status, 404);
        const form = await fetch(base + '/api/senders', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base },
            body: 'email=someone%40example.com',
        });
        assert.equal(form.status, 415, 'a browser form, which no preflight protects, is refused');
        const foreign = await fetch(base + '/api/health', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: '{}' });
        assert.equal(foreign.status, 403, 'a page on another site may not use the app');
    });

    await t.test('the people database is read through the app, and nothing in it is the app\u2019s to change', async () => {
        const meta = await api.get('/api/meta');
        assert.equal(meta.people.ok, true);
        assert.equal(meta.people.database, 'crm_mirror');
        assert.ok(meta.people.counts.candidates > 80000);
        assert.deepEqual(Object.keys(meta.people.counts).sort(), ['candidates', 'contacts', 'schools'], 'people counts are all it reports');

        // Search matches whole words in any order, across the searchable columns.
        const hits = async (type, query, extra = '') => (await api.get(`/api/people/${type}?pageSize=5&q=${encodeURIComponent(query)}${extra}`)).total;
        assert.ok((await hits('candidates', 'speech language')) > 20000, 'a domain');
        assert.ok((await hits('candidates', 'language speech')) === (await hits('candidates', 'speech language')), 'word order does not matter');
        assert.ok((await hits('candidates', 'pathologist boston')) < (await hits('candidates', 'pathologist')), 'each word narrows it down');
        assert.equal(await hits('candidates', 'zzzz-no-such-person'), 0);
        assert.ok((await hits('contacts', 'special education director')) > 50, 'a job title');
        assert.ok((await hits('schools', 'springfield')) > 20, 'a town');
        assert.ok((await api.get('/api/people/candidates?pageSize=5&domain=SPED%20teacher&state=MA')).total > 1000, 'domain and state together');
        // Odd characters are taken literally and cannot break the query.
        for (const odd of ["100%", "a_b", "'; drop table candidates; --", "\\", '"']) {
            assert.equal(typeof await hits('candidates', odd), 'number');
        }

        // What the filter dropdowns are filled from.
        const filters = await api.get('/api/people/filters');
        assert.equal(filters.candidates.states.find((row) => row.value === 'CA').count > 20000, true);
        assert.ok(filters.candidates.domains.some((row) => /speech|sped/i.test(row.value)), 'candidates are grouped by their domain');
        assert.ok(filters.schools.states.length > 40 && filters.contacts.states.length > 40);
        assert.ok(filters.schools.types.length >= 1);

        // Read-only twice over. In the app: a statement that is not a lookup is
        // refused before it is sent (tried on a separate connection, so the
        // record of what the app sent stays pure). And at the server: every
        // connection the app opens to the people database is a read-only one.
        const probe = createPeoplePool(config);
        try {
            await assert.rejects(probe.query('update candidates set first_name = first_name where false'), /can only be read/);
        } finally {
            await probe.end();
        }
        const raw = await services.people.connect();
        try {
            assert.equal((await raw.query('show transaction_read_only')).rows[0].transaction_read_only, 'on');
        } finally {
            raw.release();
        }
    });

    // ── senders ───────────────────────────────────────────────────────────

    await t.test('templates: made, changed and removed here, in this app\u2019s own list', async () => {
        const before = (await api.get('/api/templates')).rows.length;

        // A template of our own.
        const made = await api.post('/api/templates', { name: 'Open house', subject: 'Come see us, {{contact.first_name}}', body: '<p>Dear {{contact.first_name}},</p>' });
        assert.equal(made.status, 201, made.error);
        assert.equal(made.template.name, 'Open house');

        let list = (await api.get('/api/templates')).rows;
        assert.equal(list.length, before + 1);
        const ours = list.find((row) => row.id === made.template.id);
        assert.equal(ours.subject, 'Come see us, {{contact.first_name}}');

        // Changed.
        const edited = await api.patch(`/api/templates/${made.template.id}`, { name: 'Open house', subject: 'You are invited', body: '<p>Updated.</p>' });
        assert.equal(edited.template.subject, 'You are invited');

        // Removed.
        assert.equal((await api.del(`/api/templates/${made.template.id}`)).deleted, true);
        const afterRemoval = (await api.get('/api/templates')).rows;
        assert.equal(afterRemoval.length, before);
        assert.equal(afterRemoval.find((row) => row.id === made.template.id), undefined, 'it is gone from the list');

        // Nothing is accepted without a name and some message.
        assert.equal((await api.post('/api/templates', { name: '', subject: 'x', body: 'y' })).status, 400);
        assert.equal((await api.post('/api/templates', { name: 'Empty', subject: '', body: '' })).status, 400);
    });

    await t.test('an SMTP inbox is tried out when it is added, so a wrong password is caught at once', async () => {
        sink.refuseLoginFor.push('refused-login');
        const refused = await api.post('/api/senders', {
            email: 'smtp-refused@example.com',
            host: '127.0.0.1',
            port: sink.port,
            user: 'refused-login',
            password: 'wrong',
            fromName: 'Refused',
        });
        assert.equal(refused.status, 201);
        assert.equal(refused.verification.ok, false);
        assert.equal(refused.sender.status, 'error');
        assert.match(refused.sender.error_message, /rejected the username and password/i);

        const good = await api.post('/api/senders', {
            email: 'smtp-good@example.com',
            host: '127.0.0.1',
            port: sink.port,
            user: 'anyone',
            password: 'app-password',
            dailyLimit: 120,
        });
        assert.equal(good.status, 201, good.error);
        assert.equal(good.verification.ok, true, good.verification.message);
        assert.equal(good.sender.status, 'ok');
        assert.equal(good.sender.daily_limit, 120);
        assert.equal(good.sender.sent_today, 0);

        assert.equal((await api.post('/api/senders', { email: 'not-an-address', host: '127.0.0.1', port: sink.port, user: 'u', password: 'p' })).status, 400);
        // The same address again does not add a second inbox: it updates the
        // one there is, and checks it. (Covered further down, in the re-add test.)

        // "Verify" checks an inbox without sending anything.
        assert.equal((await api.post(`/api/senders/${good.sender.id}/verify`)).ok, true);
        const listed = (await api.get('/api/senders')).rows.find((row) => row.id === good.sender.id);
        assert.equal('secret_enc' in listed, false, 'stored passwords never reach the browser');
        assert.equal('token_enc' in listed, false);
    });

    const smtp = await addSender({ email: 'smtp-one@example.com', provider: 'smtp' });
    const gmail = await addSender({ email: 'gmail-one@example.com', provider: 'gmail', refreshToken: 'grt-1' });
    const outlook = await addSender({ email: 'outlook-one@example.com', provider: 'outlook', refreshToken: 'ort-1' });
    const rotation = [smtp.id, gmail.id, outlook.id];

    // ── the core promise: rotation and the pause between emails ───────────

    await t.test('emails go out one at a time, each from the next inbox in turn, a pause apart', async () => {
        const campaign = await startCampaign({ selection: { candidateIds: ids(candidates, 0, 9) }, senderIds: rotation });
        const done = await completed(campaign.id);

        assert.equal(done.status, 'completed');
        assert.equal(done.sent, 9, 'every email went out');
        assert.equal(done.failed + done.skipped, 0, 'none failed and none was skipped');
        assert.equal(done.wait_reason, null);

        // Who sent what: email 1 from the first inbox, email 2 from the second, … and back to the first.
        const recipients = await recipientsOf(campaign.id);
        recipients.forEach((row, index) => {
            assert.equal(row.status, 'sent', `email ${index + 1}`);
            assert.equal(row.sender_id, rotation[index % 3], `email ${index + 1} came from the wrong inbox`);
            assert.equal(row.attempts, 1);
            assert.equal(row.subject, `Hello ${row.name.split(' ')[0]}`, 'the greeting was filled in');
            assert.ok(row.sent_at, 'the send is recorded');
            if (index % 3 !== 2) assert.ok(row.provider_message_id, 'with the id the provider gave it (Graph returns none)');
        });

        // Each provider really received the three emails that were its turn, for the right people.
        assert.deepEqual(sink.messages.map((message) => message.to[0]), [recipients[0].email, recipients[3].email, recipients[6].email]);
        assert.deepEqual(fake.seen.googleSends.map((send) => header(send.raw, 'To')), [recipients[1].email, recipients[4].email, recipients[7].email]);
        assert.deepEqual(fake.seen.microsoftSends.map((send) => send.to), [recipients[2].email, recipients[5].email, recipients[8].email]);

        // …with the content filled in and the right address in From.
        const first = sink.messages[0].raw.replace(/=\r\n/g, '');
        assert.match(first, /^Subject: Hello \S+/mi);
        assert.match(first, /^From: ("Test Sender"|Test Sender) <smtp-one@example\.com>/mi);
        assert.match(first, new RegExp(`Dear ${recipients[0].name.split(' ')[0]},`));
        assert.match(first, /Regards, Test Sender/);
        assert.match(header(fake.seen.googleSends[0].raw, 'From'), /gmail-one@example\.com/);
        assert.equal(fake.seen.microsoftSends[0].payload.message.from.emailAddress.address, 'outlook-one@example.com');
        assert.match(fake.seen.microsoftSends[0].payload.message.subject, /^Hello \S+/);
        assert.match(fake.seen.microsoftSends[0].payload.message.body.content, /Regards, Test Sender/);

        // One at a time: never closer than the shortest pause, never further than the longest (with slack for the test).
        const times = [
            ...sink.messages.map((message) => message.receivedAt),
            ...fake.seen.googleSends.map((send) => send.at),
            ...fake.seen.microsoftSends.map((send) => send.at),
        ].sort((a, b) => a - b);
        assert.equal(times.length, 9);
        for (let index = 1; index < times.length; index += 1) {
            const gap = times[index] - times[index - 1];
            assert.ok(gap >= 900, `emails ${index} and ${index + 1} were only ${gap} ms apart`);
            assert.ok(gap <= 2600, `emails ${index} and ${index + 1} were ${gap} ms apart`);
        }

        // Counters, per inbox.
        const daily = (await db.query(`select sender_id, sent, failed from sender_daily order by sender_id`)).rows;
        assert.deepEqual(
            daily.map((row) => [row.sent, row.failed]),
            [[3, 0], [3, 0], [3, 0]],
        );
        const detail = await api.get(`/api/campaigns/${campaign.id}`);
        assert.equal(detail.campaign.sent, 9);
        assert.equal(detail.campaign.pending, 0);
        assert.deepEqual(detail.senders.map((sender) => [sender.email, sender.sent]), [
            ['smtp-one@example.com', 3],
            ['gmail-one@example.com', 3],
            ['outlook-one@example.com', 3],
        ]);
        assert.equal(detail.active_id, null, 'nothing is running now');
    });

    // ── tracking: the counting image, the counted links, the report ────────

    await t.test('each sent email carries its own counting image and links, and whatever comes back is counted', async () => {
        const before = sink.messages.length;
        const campaign = await startCampaign({
            selection: { candidateIds: ids(candidates, 9, 11) },
            senderIds: rotation.slice(0, 1),
            subject: 'A look at our courses',
            body: '<p>Dear {{contact.first_name}},</p><p><a href="https://courses.example.com/catalog?topic=dark-web&amp;level=intro">See the courses</a> · <a href="mailto:reply@example.com">Write us</a> · <a href="#top">Back to top</a></p>',
        });
        await completed(campaign.id);
        assert.equal(sink.messages.length, before + 2);

        // The page link goes by way of the app; the mailto and the anchor stay as they were.
        // (Quoted-printable writes soft line breaks inside long addresses, and
        // an "=" as "=3D"; both are put back before looking.)
        const raw = sink.messages[before].raw.replace(/=\r?\n/g, '').replace(/=3D/g, '=');
        const pixel = raw.match(/https:\/\/track\.example\.com\/t\/([0-9a-f-]{36})\.gif/);
        const click = raw.match(/https:\/\/track\.example\.com\/c\/([0-9a-f-]{36})\?u=([A-Za-z0-9_-]+)/);
        assert.ok(pixel, 'the counting image is in the email');
        assert.ok(click, 'the page link is routed through the app');
        assert.ok(/mailto:reply@example\.com/.test(raw), 'a mailto link is left alone');
        assert.ok(/href="#top"/.test(raw), 'an anchor inside the page is left alone');

        // The counting image answers with a picture, as many times as it is asked for.
        const image = await fetch(`${base}/t/${pixel[1]}.gif`);
        assert.equal(image.status, 200);
        assert.equal(image.headers.get('content-type'), 'image/gif');
        assert.equal((await image.arrayBuffer()).byteLength, 42, 'a one-pixel transparent GIF');
        await fetch(`${base}/t/${pixel[1]}.gif`);

        // The counted link goes on to the real page — with its "&" back the way it belongs.
        const followed = await fetch(`${base}/c/${click[1]}?u=${click[2]}`, { redirect: 'manual' });
        assert.equal(followed.status, 302);
        assert.equal(followed.headers.get('location'), 'https://courses.example.com/catalog?topic=dark-web&level=intro');

        // Nobody's token in this email counts for anyone else's.
        const other = await fetch(`${base}/t/00000000-0000-0000-0000-000000000000.gif`);
        assert.equal(other.status, 200, 'an unknown token still gets the picture');

        const rows = await recipientsOf(campaign.id);
        assert.ok(rows[0].opened_at, 'the open is recorded');
        assert.equal(rows[0].open_count, 2, 'twice asked, twice counted');
        assert.ok(rows[0].first_click_at, 'the click is recorded');
        assert.equal(rows[0].click_count, 1);
        assert.equal(rows[1].open_count, 0, 'the other email was not opened');
        assert.notEqual(rows[0].tracking_token, rows[1].tracking_token, 'each email has its own token');

        const detail = await api.get(`/api/campaigns/${campaign.id}`);
        assert.deepEqual(
            [detail.engagement.opened, detail.engagement.clicked, detail.engagement.bought],
            [1, 1, 0],
        );
        assert.equal(detail.campaign.tracking_origin, 'https://track.example.com');

        const listed = await api.get(`/api/campaigns/${campaign.id}/recipients`);
        assert.ok(listed.rows[0].opened_at, 'the report lists the engagement');

        const csv = await rawRequest(port, `/api/campaigns/${campaign.id}/export.csv`);
        assert.match(csv.text, /Opened at,Opens,First click at,Clicks,Bought at/);
        assert.match(csv.text, /,2,[^,\r\n]+,1,\r\n/, 'opens and clicks are in the export');

        // Bought is marked by hand, and unmarked the same way.
        const marked = await api.post(`/api/campaigns/${campaign.id}/recipients/${rows[1].id}/bought`, { bought: true });
        assert.equal(marked.status, 200);
        assert.ok(marked.bought_at);
        assert.equal((await api.get(`/api/campaigns/${campaign.id}`)).engagement.bought, 1);
        const unmarked = await api.post(`/api/campaigns/${campaign.id}/recipients/${rows[1].id}/bought`, { bought: false });
        assert.equal(unmarked.bought_at, null);
        assert.equal((await api.get(`/api/campaigns/${campaign.id}`)).engagement.bought, 0);
    });

    await t.test('a campaign started without a public tracking address goes out unchanged, and only the counting paths answer to another host', async () => {
        // Same request, but with tracking off for this one campaign.
        const created = await api.post('/api/campaigns', {
            selection: { candidateIds: ids(candidates, 11, 12) },
            senderIds: rotation.slice(0, 1),
            subject: 'No tracking',
            body: '<p>Plain.</p>',
            startNow: false,
        });
        assert.equal(created.status, 201, created.error);
        await db.query(`update campaigns set tracking_origin = null, min_delay_sec = 1, max_delay_sec = 1 where id = $1`, [created.campaign.id]);
        const before = sink.messages.length;
        await api.post(`/api/campaigns/${created.campaign.id}/start`);
        await completed(created.campaign.id);
        assert.equal(sink.messages.length, before + 1);
        assert.doesNotMatch(sink.messages.at(-1).raw, /track\.example\.com/, 'no counting image, no counted links');

        // Through the public host name, the two counting paths answer; nothing else does.
        const host = { Host: 'email.example.com' };
        assert.equal((await rawRequest(port, '/t/00000000-0000-0000-0000-000000000000.gif', { headers: host })).status, 200);
        const followed = await rawRequest(port, '/c/00000000-0000-0000-0000-000000000000', { headers: host });
        assert.equal(followed.status, 302);
        assert.equal(followed.headers.location, 'https://track.example.com');
        assert.equal((await rawRequest(port, '/api/meta', { headers: host })).status, 403, 'the app itself still answers only to this computer');
    });

    await t.test('sign-in tokens are fetched once and reused; a token Microsoft replaces is kept', async () => {
        assert.equal(fake.seen.googleTokens.length, 1, 'one Google sign-in for three emails');
        assert.equal(fake.seen.microsoftTokens.length, 1, 'one Microsoft sign-in for three emails');
        assert.deepEqual(
            fake.seen.googleTokens.map((request) => [request.clientId, request.secret]),
            [['google-client', 'google-secret']],
        );
        const stored = services.vault.decrypt((await senderRow(outlook.id)).token_enc);
        assert.match(stored.refreshToken, /^mrt-\d+$/, 'the fresh refresh token Microsoft handed back is the one now stored');
        assert.ok(stored.expiresAt > Date.now());
    });

    await t.test('a sign-in token that expired mid-way is refreshed, and the email is still sent exactly once', async () => {
        const sendsBefore = fake.seen.googleSends.length;
        const tokensBefore = fake.seen.googleTokens.length;
        const cached = services.vault.decrypt((await senderRow(gmail.id)).token_enc);
        fake.control.staleOnce.add(cached.accessToken);

        const result = await api.post('/api/test-email', { to: 'someone@example.com', senderId: gmail.id, subject: 'Ping', body: '<p>Are you there?</p>' });
        assert.equal(result.status, 200, result.message);
        assert.equal(fake.seen.googleSends.length, sendsBefore + 1, 'sent once, not twice');
        assert.equal(fake.seen.googleTokens.length, tokensBefore + 1, 'and signed in once more for it');
        assert.notEqual(services.vault.decrypt((await senderRow(gmail.id)).token_enc).accessToken, cached.accessToken);
    });

    await t.test('a revoked sign-in takes that inbox out of the rotation; the email still goes out, from the next inbox', async () => {
        fake.control.revoked.add('grt-dead');
        const dead = await addSender({ email: 'gmail-dead@example.com', provider: 'gmail', refreshToken: 'grt-dead' });

        const campaign = await startCampaign({ selection: { candidateIds: ids(candidates, 9, 11) }, senderIds: [dead.id, smtp.id] });
        const done = await completed(campaign.id);

        assert.equal(done.sent, 2);
        assert.equal(done.failed, 0);
        const recipients = await recipientsOf(campaign.id);
        assert.deepEqual(
            recipients.map((row) => row.sender_id),
            [smtp.id, smtp.id],
            'the healthy inbox carried both emails',
        );
        assert.equal(recipients[0].attempts, 2, 'the first email was first tried from the dead inbox');
        assert.equal(recipients[0].last_error, null);

        const row = await senderRow(dead.id);
        assert.equal(row.status, 'error');
        assert.match(row.error_message, /no longer accepts the saved sign-in/);
        const publicRow = (await api.get('/api/senders')).rows.find((sender) => sender.id === dead.id);
        assert.equal(publicRow.status, 'error');
        assert.match(publicRow.error_message, /Sign in with it again on the Senders page/);
    });

    await t.test('an address the receiving server rejects is failed once, put on the suppression list, and left out next time', async () => {
        const victim = candidates[11];
        sink.rejectAddresses.push(victim.email);

        const campaign = await startCampaign({ selection: { candidateIds: [victim.id] }, senderIds: [smtp.id] });
        const done = await completed(campaign.id);
        assert.equal(done.failed, 1);
        assert.equal(done.sent, 0);
        const [row] = await recipientsOf(campaign.id);
        assert.equal(row.status, 'failed');
        assert.equal(row.attempts, 1, 'a rejected address is not retried');
        assert.match(row.last_error, /rejected/i);

        const suppressed = (await db.query('select * from suppressions where email = $1', [victim.email.toLowerCase()])).rows[0];
        assert.equal(suppressed.reason, 'rejected');
        assert.equal(suppressed.campaign_id, campaign.id);
        assert.equal((await api.get('/api/suppressions')).total, 1);

        const review = await api.post('/api/people/resolve', { selection: { candidateIds: [victim.id] }, skipSuppressed: true });
        assert.equal(review.summary.recipients, 0);
        assert.equal(review.summary.suppressed, 1);
        assert.equal(review.excluded.suppressed[0].email, victim.email.toLowerCase());
        const kept = await api.post('/api/people/resolve', { selection: { candidateIds: [victim.id] }, skipSuppressed: false });
        assert.equal(kept.summary.recipients, 1);
    });

    await t.test('a message their server refuses as spam is failed once, the address is blocked for good, and no campaign sends to it again', async () => {
        const spamVictim = candidates[12];
        sink.policyRefuseAddresses.push(spamVictim.email);

        // The engine sees the refusal and blames the address, once.
        const campaign = await startCampaign({ selection: { candidateIds: [spamVictim.id] }, senderIds: [smtp.id, gmail.id, outlook.id] });
        const done = await completed(campaign.id);
        assert.equal(done.failed, 1);
        assert.equal(done.sent, 0);
        const [row] = await recipientsOf(campaign.id);
        assert.equal(row.status, 'failed');
        assert.equal(row.attempts, 1, 'a policy block is not retried from the other inboxes');
        assert.match(row.last_error, /blocked the message as spam/);

        const blocked = (await db.query('select * from suppressions where email = $1', [spamVictim.email.toLowerCase()])).rows[0];
        assert.equal(blocked.reason, 'policy');

        // Selection leaves it out even with the "leave out blocked addresses" toggle off.
        const forced = await api.post('/api/people/resolve', { selection: { candidateIds: [spamVictim.id] }, skipSuppressed: false });
        assert.equal(forced.summary.recipients, 0);
        assert.equal(forced.excluded.suppressed[0].reason, 'policy');

        // A draft that already holds a person is guarded at send time, too:
        // this draft is made before the address is blocked.
        const before = sink.messages.length;
        const drafted = candidates[13];
        const older = await api.post('/api/campaigns', {
            selection: { candidateIds: [drafted.id] },
            senderIds: [smtp.id],
            subject: 'Old draft',
            body: '<p>Hello.</p>',
            startNow: false,
        });
        assert.equal(older.status, 201, older.error);
        await api.post('/api/suppressions', { email: drafted.email, detail: 'blocked after the draft was made' });
        await db.query(`update campaigns set min_delay_sec = 1, max_delay_sec = 1 where id = $1`, [older.campaign.id]);
        await api.post(`/api/campaigns/${older.campaign.id}/start`);
        await completed(older.campaign.id);
        assert.equal(sink.messages.length, before, 'nothing was sent');
        const [guarded] = await recipientsOf(older.campaign.id);
        assert.equal(guarded.status, 'skipped');
        assert.match(guarded.skip_reason, /not sent again/);
        await api.del('/api/suppressions', { email: drafted.email });

        // And "retry the failed emails" cannot sneak the spam-blocked address through either.
        const requeued = await api.post(`/api/campaigns/${campaign.id}/retry`);
        assert.equal(requeued.status, 200, requeued.error);
        await completed(campaign.id);
        assert.equal(sink.messages.length, before, 'the retry was stopped by the send-time guard');
        const [afterRetry] = await recipientsOf(campaign.id);
        assert.equal(afterRetry.status, 'skipped');
    });

    await t.test('the bounce scanner reads a bounce notice and blocks the refused address', async () => {
        const bounced = candidates[13];
        fake.control.gmailBounces.push({ to: bounced.email, at: Date.now() - 60_000 });
        const scanned = await services.bounces.scanOnce();
        assert.ok(scanned >= 1, 'the scan found the bounce');

        const blocked = (await db.query('select * from suppressions where email = $1', [bounced.email.toLowerCase()])).rows[0];
        assert.equal(blocked.reason, 'policy');
        assert.match(blocked.detail, /5\.2\.0/);
        const cursor = (await db.query('select last_bounce_scan from senders where email = $1', ['gmail-one@example.com'])).rows[0];
        assert.ok(cursor.last_bounce_scan, 'the inbox\u2019s look is remembered');
        const again = await services.bounces.scanOnce();
        assert.equal(again, 0, 'the second look does not re-report the same bounce');
    });

    await t.test('addresses can be blocked by hand, from the list page and from the report', async () => {
        // The add box on the Blocked addresses page.
        const bad = await api.post('/api/suppressions', { email: 'not-an-address' });
        assert.equal(bad.status, 400);
        const added = await api.post('/api/suppressions', { email: 'Blocked.By-Hand@Example.com ', detail: 'Saw the bounce in the inbox.' });
        assert.equal(added.status, 201, added.error);
        assert.equal(added.row.reason, 'manual');
        const listed = (await api.get('/api/suppressions')).rows.find((row) => row.email === 'blocked.by-hand@example.com');
        assert.ok(listed, 'the address, lower-cased, is on the list');

        // Blocking from the campaign report: made while the campaign is a draft,
        // so the waiting email is provably taken out before anything is sent.
        const fromReport = candidates[9];
        const before = sink.messages.length;
        const campaign = await api.post('/api/campaigns', {
            selection: { candidateIds: ids(candidates, 9, 12) },
            senderIds: [smtp.id],
            subject: 'Report block',
            body: '<p>Hi.</p>',
            startNow: false,
        });
        assert.equal(campaign.status, 201, campaign.error);
        const rows = await recipientsOf(campaign.campaign.id);
        const target = rows.find((row) => row.email === fromReport.email);
        const blockedRow = await api.post(`/api/campaigns/${campaign.campaign.id}/recipients/${target.id}/block`, {});
        assert.equal(blockedRow.status, 200, blockedRow.error);
        const [refreshed] = (await recipientsOf(campaign.campaign.id)).filter((row) => row.id === target.id);
        assert.equal(refreshed.status, 'skipped');
        assert.match(refreshed.skip_reason, /Blocked by hand/);
        const manual = (await db.query('select reason from suppressions where email = $1', [fromReport.email.toLowerCase()])).rows[0];
        assert.equal(manual.reason, 'manual');
        await db.query(`update campaigns set min_delay_sec = 1, max_delay_sec = 1 where id = $1`, [campaign.campaign.id]);
        await api.post(`/api/campaigns/${campaign.campaign.id}/start`);
        const done = await completed(campaign.campaign.id);
        assert.equal(done.sent, rows.length - 1, 'everyone but the blocked one was sent');
        assert.equal(sink.messages.length, before + rows.length - 1);
        assert.equal(done.skipped, 1);

        // Unblocking again works as before.
        const removed = await api.del('/api/suppressions', { email: fromReport.email });
        assert.equal(removed.removed, true);
        const gone = await api.del('/api/suppressions', { email: 'blocked.by-hand@example.com' });
        assert.equal(gone.removed, true);
    });

    await t.test('an inbox whose password stops working during a campaign is marked in error, and the other inbox takes over', async () => {
        const broken = await addSender({ email: 'smtp-broken@example.com', provider: 'smtp', smtpUser: 'refused-login', password: 'no-longer-valid' });
        const campaign = await startCampaign({ selection: { candidateIds: ids(candidates, 0, 2) }, senderIds: [broken.id, smtp.id] });
        const done = await completed(campaign.id);

        assert.equal(done.sent, 2);
        assert.equal((await senderRow(broken.id)).status, 'error');
        assert.match((await senderRow(broken.id)).error_message, /rejected the username and password/);
        assert.deepEqual(
            (await recipientsOf(campaign.id)).map((row) => row.sender_id),
            [smtp.id, smtp.id],
        );
    });

    await t.test('an inbox that is over its daily limit is left out of the rotation', async () => {
        const limited = await addSender({ email: 'smtp-limited@example.com', provider: 'smtp', dailyLimit: 1 });
        await db.query(`insert into sender_daily (sender_id, day, sent) values ($1, (now() at time zone $2)::date, 1)`, [limited.id, services.timeZone]);
        assert.equal((await api.get('/api/senders')).rows.find((row) => row.id === limited.id).remaining_today, 0);

        const campaign = await startCampaign({ selection: { candidateIds: ids(candidates, 0, 3) }, senderIds: [limited.id, smtp.id] });
        assert.equal((await completed(campaign.id)).sent, 3, 'the other inbox carried the campaign');
        assert.deepEqual(
            (await recipientsOf(campaign.id)).map((row) => row.sender_id),
            [smtp.id, smtp.id, smtp.id],
        );
    });

    await t.test('a campaign whose every inbox is over its limit waits for the limit to be raised, without failing anything', async () => {
        const before = sink.messages.length;
        const stuck = await startCampaign({ selection: { candidateIds: ids(candidates, 0, 2) }, senderIds: [smtp.id] });
        await db.query(`update senders set daily_limit = 3 where id = $1`, [smtp.id]); // it has sent 3 today already

        const waiting = await until(async () => {
            const row = await campaignRow(stuck.id);
            return row.wait_reason === 'daily_limit' && row;
        }, 'the campaign to wait for the daily limit');
        assert.ok(new Date(waiting.wait_until) > Date.now(), 'it knows when the limit resets');
        await sleep(1500);
        assert.equal(sink.messages.length, before, 'nothing was sent meanwhile');
        assert.equal((await recipientsOf(stuck.id)).filter((row) => row.status === 'pending').length, 2, 'and no email was failed');

        // Raising the limit is noticed at once.
        const raised = await api.patch(`/api/senders/${smtp.id}`, { daily_limit: 50 });
        assert.equal(raised.remaining_today, 50 - raised.sent_today);
        assert.ok(raised.sent_today > 3, 'it really had sent more than the lowered limit');
        const finished = await completed(stuck.id);
        assert.equal(finished.sent, 2);
        assert.equal(sink.messages.length, before + 2);
    });

    await t.test('a campaign waits when none of its inboxes can send, and carries on when one is switched back on', async () => {
        const off = await addSender({ email: 'smtp-off@example.com', provider: 'smtp', enabled: false });
        const campaign = await startCampaign({ selection: { candidateIds: ids(candidates, 0, 1) }, senderIds: [off.id] });

        const waiting = await until(async () => (await campaignRow(campaign.id)).wait_reason === 'no_senders', 'the no-senders wait');
        await sleep(1200);
        assert.equal((await campaignRow(campaign.id)).status, 'sending', 'it is waiting, not finished');
        assert.equal((await recipientsOf(campaign.id))[0].status, 'pending', 'the email is neither sent nor failed');

        await api.patch(`/api/senders/${off.id}`, { enabled: true });
        await completed(campaign.id);
        assert.equal(sink.messageFor(candidates[0].email).to[0], candidates[0].email);
    });

    await t.test('when this computer loses its connection, nothing fails: the campaign waits and carries on when it is back', async () => {
        // The wait before the connection is tried again is cut, as the pause between emails is above.
        services.worker.networkRetryMs = 600;
        const campaign = await startCampaign({ selection: { candidateIds: ids(candidates, 0, 4) }, senderIds: [outlook.id] });
        // One email goes out first, so the inbox holds a working sign-in and the send itself is what loses the connection.
        await until(async () => (await campaignRow(campaign.id)).sent >= 1, 'the first email');
        const sentBefore = fake.seen.microsoftSends.length;
        const tokensBefore = fake.seen.microsoftTokens.length;

        await fake.down();
        try {
            const waiting = await until(async () => {
                const row = await campaignRow(campaign.id);
                return row.wait_reason === 'network' && row;
            }, 'the campaign to wait for the connection');
            assert.equal(waiting.status, 'sending', 'it is waiting, not finished');
            assert.ok(new Date(waiting.wait_until) > Date.now(), 'it waits before trying again');

            // Long enough for every email that is left to have been tried and given up on.
            await sleep(2500);
            // Read while it is waiting, not while the next try is under way.
            const waitingAgain = async () =>
                until(async () => {
                    const row = await campaignRow(campaign.id);
                    return row.wait_reason === 'network' && row;
                }, 'it to be waiting again');
            const stuck = await waitingAgain();
            assert.equal(stuck.failed, 0, 'nothing was failed');
            const rows = await recipientsOf(campaign.id);
            assert.deepEqual(
                rows.map((row) => row.status),
                ['sent', 'pending', 'pending', 'pending'],
            );
            assert.deepEqual(
                rows.map((row) => row.attempts),
                [1, 0, 0, 0],
                'the tries the connection ate are not held against any email',
            );
            assert.match(rows[1].last_error, /^No connection to Outlook \(connect ECONNREFUSED .*\. Nothing was sent; it waits for the connection\.$/);
            assert.deepEqual(rows.slice(2).map((row) => row.last_error), [null, null], 'only the email at the head of the queue is tried meanwhile');
            assert.equal((await senderRow(outlook.id)).status, 'ok', 'the inbox is not to blame either');
            assert.equal(fake.seen.microsoftSends.length, sentBefore, 'nothing reached the mail service meanwhile');
            const shown = await until(async () => {
                const view = (await api.get(`/api/campaigns/${campaign.id}`)).campaign;
                return view.wait_reason === 'network' && view;
            }, 'the page to be able to say what it is waiting for');

            // The same when it is the sign-in that cannot be reached.
            await db.query(`update senders set token_enc = null where id = $1`, [outlook.id]);
            await until(
                async () => /^No connection to Microsoft sign-in/.test((await recipientsOf(campaign.id))[1].last_error || ''),
                'the sign-in to be tried, and to wait too',
            );

            // Checking an inbox meanwhile does not mark it as broken.
            const checked = await api.post(`/api/senders/${outlook.id}/verify`);
            assert.equal(checked.status, 200, checked.error);
            assert.equal(checked.ok, false);
            assert.equal(checked.transient, true);
            assert.equal((await senderRow(outlook.id)).status, 'ok');
        } finally {
            await fake.up();
        }

        // The connection is back: the same three emails go out, once each.
        const done = await completed(campaign.id);
        assert.equal(done.sent, 4);
        assert.equal(done.failed, 0);
        assert.equal(fake.seen.microsoftSends.length, sentBefore + 3);
        assert.equal(fake.seen.microsoftTokens.length, tokensBefore + 1, 'the sign-in that could not be reached was made once the connection was back');
        assert.equal((await campaignRow(campaign.id)).wait_reason, null);
        const after = await recipientsOf(campaign.id);
        assert.deepEqual(
            after.map((row) => row.attempts),
            [1, 1, 1, 1],
        );
        assert.ok(after.every((row) => row.last_error === null));
    });

    await t.test('pause, resume and cancel', async () => {
        const campaign = await startCampaign({ selection: { candidateIds: ids(candidates, 0, 6) }, senderIds: [smtp.id] });
        await until(async () => (await campaignRow(campaign.id)).sent >= 1, 'the first email');

        assert.equal((await api.post(`/api/campaigns/${campaign.id}/pause`)).status, 200);
        const pausedAt = (await campaignRow(campaign.id)).sent;
        await sleep(2600);
        assert.equal((await campaignRow(campaign.id)).sent, pausedAt, 'nothing is sent while paused');
        assert.equal((await campaignRow(campaign.id)).status, 'paused');

        const resumed = await api.post(`/api/campaigns/${campaign.id}/resume`);
        assert.equal(resumed.status, 200);
        await until(async () => (await campaignRow(campaign.id)).sent >= pausedAt + 1, 'sending to continue after resume');

        assert.equal((await api.post(`/api/campaigns/${campaign.id}/cancel`)).status, 200);
        const settled = await until(async () => {
            const row = await campaignRow(campaign.id);
            return row.sent + row.skipped === 6 && row;
        }, 'the campaign to settle after cancelling');
        assert.equal(settled.status, 'cancelled');
        const statuses = (await recipientsOf(campaign.id)).map((row) => row.status);
        assert.ok(statuses.includes('skipped') && statuses.includes('sent') && !statuses.includes('pending'));
        assert.match((await recipientsOf(campaign.id)).find((row) => row.status === 'skipped').skip_reason, /cancelled/i);
    });

    await t.test('failed emails can be retried', async () => {
        const victim = candidates[1];
        sink.rejectAddresses.push(victim.email);
        const campaign = await startCampaign({ selection: { candidateIds: [victim.id] }, senderIds: [smtp.id] });
        await completed(campaign.id);
        sink.rejectAddresses.pop();

        const failedList = await api.get(`/api/campaigns/${campaign.id}/recipients?status=failed`);
        assert.equal(failedList.total, 1);
        assert.ok(Array.isArray(failedList.rows), 'the list itself is an array');
        assert.equal(failedList.rows[0].status, 'failed');
        assert.ok(failedList.rows[0].name && failedList.rows[0].email && failedList.rows[0].last_error, 'with what the page shows');
        const retried = await api.post(`/api/campaigns/${campaign.id}/retry`);
        assert.equal(retried.status, 200, retried.error);
        assert.equal(retried.campaign.status, 'sending');
        const done = await completed(campaign.id);
        assert.equal(done.sent, 1);
        assert.equal(done.failed, 0);
        assert.equal((await api.post(`/api/campaigns/${campaign.id}/retry`)).status, 400, 'nothing is left to retry');
        assert.equal((await db.query('select 1 from suppressions where email = $1', [victim.email.toLowerCase()])).rowCount, 0, 'an address that has now accepted mail is no longer blocked');
    });

    await t.test('a campaign remembers its group and the template its email started from', async () => {
        const made = await api.post('/api/templates', {
            name: 'Statistics template',
            subject: 'Hello {{contact.first_name}}',
            body: '<p>Hi {{contact.first_name}}, from a template.</p>',
        });
        assert.equal(made.status, 201, made.error);
        const draft = async (extra) => {
            const created = await api.post('/api/campaigns', {
                selection: { candidateIds: ids(candidates, 0, 1) },
                senderIds: [smtp.id],
                subject: made.template.subject,
                body: made.template.body,
                startNow: false,
                ...extra,
            });
            assert.equal(created.status, 201, created.error);
            return created.campaign;
        };

        // The group is kept trimmed, on one line; the template is the one picked.
        const named = await draft({ name: 'With a group', group: '  Part   1 ', templateId: made.template.id });
        assert.equal(named.group, 'Part 1');
        assert.equal(named.template_name, 'Statistics template');

        // No template was picked, but the email is exactly one: that is the one it started from.
        const matched = await draft({ name: 'Matched by its content' });
        assert.equal(matched.group, null);
        assert.equal(matched.template_id, made.template.id);

        // An email of its own remembers no template, whoever it was said to come from.
        const own = await draft({ name: 'Own message', body: '<p>Written by hand.</p>', templateId: '00000000-0000-4000-8000-000000000000' });
        assert.equal(own.template_id, null);
        assert.equal(own.template_name, null);

        // A group can be set, changed and cleared at any time; nothing else is changed through it.
        const changed = await api.patch(`/api/campaigns/${own.id}`, { group: 'Part 2' });
        assert.equal(changed.status, 200, changed.error);
        assert.equal(changed.campaign.group, 'Part 2');
        assert.equal((await api.patch(`/api/campaigns/${own.id}`, { group: '   ' })).campaign.group, null);
        assert.equal((await api.patch(`/api/campaigns/${own.id}`, { name: 'Not through here' })).status, 400);
        assert.equal((await db.query('select name from campaigns where id = $1', [own.id])).rows[0].name, 'Own message');

        assert.deepEqual((await api.get('/api/campaigns/groups')).rows, [{ name: 'Part 1', campaigns: 1 }]);
        assert.equal((await api.get('/api/campaigns')).rows.find((row) => row.id === named.id).template_name, 'Statistics template');

        // On a start, a campaign that lost its template is given the one its email is.
        await db.query(`update campaigns set template_id = null where id = $1`, [matched.id]);
        assert.equal(await rememberTemplates(db), 1, 'only the campaign that lost its template is given one');
        assert.equal((await db.query('select template_id from campaigns where id = $1', [matched.id])).rows[0].template_id, made.template.id);
    });

    await t.test('statistics: everything selected together, and the same figures combined by one thing at a time', async () => {
        const makeTemplate = (name, body) => api.post('/api/templates', { name, subject: `Hello {{contact.first_name}}`, body });
        const firstOfSeries = (await makeTemplate('First of a series', '<p>Hi {{contact.first_name}}, the first email.</p>')).template;
        const secondOfSeries = (await makeTemplate('Second of a series', '<p>Hi {{contact.first_name}}, the second email.</p>')).template;

        // Three short campaigns in two groups; the first two went to the same people.
        const first = await startCampaign({ group: 'Series one', templateId: firstOfSeries.id, selection: { candidateIds: ids(candidates, 0, 2) }, senderIds: [smtp.id], body: firstOfSeries.body });
        await completed(first.id);
        const second = await startCampaign({ group: 'Series one', templateId: secondOfSeries.id, selection: { candidateIds: ids(candidates, 0, 2) }, senderIds: [smtp.id], body: secondOfSeries.body });
        await completed(second.id);
        const third = await startCampaign({ group: 'Series two', templateId: firstOfSeries.id, selection: { candidateIds: ids(candidates, 2, 4) }, senderIds: [smtp.id], body: firstOfSeries.body });
        await completed(third.id);

        // What the figures should be, counted straight from what was recorded.
        const expected = (
            await db.query(`
                select (select count(*)::int from campaigns where sent + failed > 0) as campaigns,
                       (select coalesce(sum(sent), 0)::int from campaigns) as sent,
                       (select coalesce(sum(failed), 0)::int from campaigns where sent + failed > 0) as failed,
                       (select coalesce(sum(skipped), 0)::int from campaigns where sent + failed > 0) as skipped,
                       (select count(*)::int from recipients where status = 'sent') as emails,
                       (select count(*)::int from recipients r join campaigns c on c.id = r.campaign_id
                          where r.status = 'sent' and c.tracking_origin is null) as uncounted,
                       (select count(*)::int from recipients where status = 'sent' and opened_at is not null) as opened,
                       (select count(*)::int from recipients where status = 'sent' and first_click_at is not null) as clicked,
                       (select count(*)::int from recipients where status = 'sent' and bought_at is not null) as bought,
                       (select count(distinct lower(email))::int from recipients where status = 'sent') as people,
                       (select count(*)::int from recipients
                          where status = 'sent' and lower(merge_data->'candidate'->>'state_code') = 'ma') as in_ma,
                       (select count(*)::int from recipients r join campaigns c on c.id = r.campaign_id
                          where r.status = 'sent' and c.template_id = $1) as from_first_template`, [firstOfSeries.id])
        ).rows[0];

        const all = await stats();
        assert.equal(all.by, 'campaign');
        assert.deepEqual(
            [all.overview.campaigns, all.overview.sent, all.overview.failed, all.overview.skipped, all.overview.opened, all.overview.clicked, all.overview.bought, all.overview.people, all.overview.uncounted],
            [expected.campaigns, expected.sent, expected.failed, expected.skipped, expected.opened, expected.clicked, expected.bought, expected.people, expected.uncounted],
            'the combined figures are the whole history',
        );
        assert.equal(all.rows.length, expected.campaigns, 'one row per campaign that sent email');
        assert.ok(all.rows[0].started >= all.rows.at(-1).started, 'newest first');
        assert.ok(all.rows.every((row) => typeof row.name === 'string' && (row.group === null || typeof row.group === 'string')  && (row.template_name === null || typeof row.template_name === 'string')));

        // Every other way of combining holds the same emails, each in one row.
        for (const by of ['group', 'round', 'template', 'day', 'weekday', 'hour', 'state', 'role', 'times']) {
            const view = await stats({ by });
            assert.equal(view.overview.sent, expected.sent, `${by}: the combined figures do not change with the view`);
            assert.equal(view.rows.reduce((sum, row) => sum + row.sent, 0), expected.emails, `${by}: every email is in exactly one row`);
            assert.equal(view.rows.reduce((sum, row) => sum + row.opened, 0), expected.opened, `${by}: and every open`);
        }

        // Groups: the two campaigns to the same people are one row; the rest have no group.
        const groups = await stats({ by: 'group' });
        const seriesOne = groups.rows.find((row) => row.key === 'Series one');
        assert.deepEqual([seriesOne.label, seriesOne.campaigns, seriesOne.sent], ['Series one', 2, 4], 'two campaigns of two emails each, as one row');
        assert.equal(groups.rows.find((row) => row.key === '').label, null, 'the row for campaigns without a group is named by the page');
        assert.deepEqual(groups.groups, [{ name: 'Part 1', campaigns: 1 }, { name: 'Series one', campaigns: 2 }, { name: 'Series two', campaigns: 1 }]);
        assert.equal(groups.templates.rows.find((row) => row.id === firstOfSeries.id).campaigns, 2);
        assert.ok(groups.templates.own >= 1);

        // Rounds: within a group, the first mailing and the second, whichever campaigns are picked.
        const rounds = await stats({ by: 'round', group: 'Series one' });
        assert.deepEqual(
            rounds.rows.map((row) => [row.key, row.label, row.campaigns, row.sent]),
            [
                [1, '1st mailing to the group', 1, 2],
                [2, '2nd mailing to the group', 1, 2],
            ],
        );
        assert.equal(rounds.overview.sent, 4);
        const secondAlone = await stats({ group: 'Series one', template: secondOfSeries.id });
        assert.deepEqual(secondAlone.rows.map((row) => [row.name, row.round]), [[second.name, 2]], 'a round keeps its number when only part of a group is picked');
        const noGroup = await stats({ group: 'none', by: 'campaign' });
        assert.ok(noGroup.rows.length >= 1 && noGroup.rows.every((row) => row.group === null));

        // Templates: by the template remembered, with emails of their own in a row of their own.
        const templates = await stats({ by: 'template' });
        const firstTemplate = templates.rows.find((row) => row.key === firstOfSeries.id);
        assert.equal(firstTemplate.label, 'First of a series');
        assert.deepEqual([firstTemplate.campaigns, firstTemplate.sent], [2, expected.from_first_template]);
        assert.equal(templates.rows.find((row) => row.key === secondOfSeries.id).sent, 2);
        assert.ok(templates.rows.some((row) => row.key === ''));
        const ownOnly = await stats({ template: 'own', by: 'campaign' });
        assert.ok(ownOnly.rows.length >= 1 && ownOnly.rows.every((row) => row.template_id === null));

        // Time, place, and first time or again.
        const days = await stats({ by: 'day' });
        assert.deepEqual(days.rows.map((row) => row.key), days.rows.map((row) => row.key).sort(), 'oldest first');
        assert.match(days.rows[0].key, /^\d{4}-\d{2}-\d{2}$/);
        const hours = await stats({ by: 'hour' });
        assert.ok(hours.rows.every((row) => row.key >= 0 && row.key <= 23 && /am|pm/.test(row.label)));
        assert.match((await stats({ by: 'localHour' })).rows[0].label, /am|pm/, 'Massachusetts is 9 hours 30 minutes behind, by its own clock');
        const states = await stats({ by: 'state' });
        assert.equal(states.rows.find((row) => row.key === 'ma').sent, expected.in_ma);
        const times = await stats({ by: 'times' });
        assert.ok(times.rows.every((row) => row.key >= 1 && row.key <= 4));
        assert.equal(times.rows[0].label, 'First email to the person');
        assert.equal(times.rows[0].sent, expected.people, 'every person has exactly one first email');
        assert.ok(times.rows.length >= 2, 'and the same people were emailed again');

        // Period: only the campaigns started on those days.
        const lastDay = days.rows.at(-1).key;
        const period = await stats({ from: lastDay, to: lastDay });
        assert.ok(period.overview.sent > 0 && period.overview.sent <= expected.sent);
        assert.ok(period.overview.campaigns <= expected.campaigns);
        const nothing = await stats({ from: '2000-01-01', to: '2000-01-02' });
        assert.deepEqual([nothing.overview.campaigns, nothing.overview.sent, nothing.rows.length, nothing.overview.uncounted], [0, 0, 0, 0]);

        // Nonsense is refused, not guessed at.
        assert.equal((await stats({ by: 'nonsense' })).status, 400);
        assert.equal((await stats({ from: 'yesterday' })).status, 400);
        assert.equal((await stats({ to: '2026-13-40' })).status, 400);
        assert.equal((await stats({ template: 'nope' })).status, 400);
    });

    await t.test('selecting schools reaches their contacts, each with the school\'s details for the tags', async () => {
        const review = await api.post('/api/people/resolve', { selection: { schoolIds: schools.map((school) => school.id) } });
        assert.ok(review.summary.schoolContactsFound > 0);
        assert.equal(review.summary.recipients, review.summary.schoolContactsFound - review.summary.duplicate);
        assert.ok(review.sample.length > 0);
        assert.ok(review.sample.every((person) => person.entity_type === 'contact'));
        assert.ok(review.sample.every((person) => person.school_name), 'the school name travels with each contact');
        assert.ok(review.sample.every((person) => person.merge_data.school?.school_name), 'for the {{school.*}} tags');
    });

    await t.test('a campaign is refused before it starts when the request does not make sense', async () => {
        const fine = { selection: { candidateIds: ids(candidates, 0, 1) }, senderIds: [smtp.id], subject: 'Subject', body: '<p>Body</p>', startNow: false };
        const refused = async (change) => {
            const result = await api.post('/api/campaigns', { ...fine, ...change });
            assert.equal(result.status, 400, JSON.stringify(change));
            return result;
        };
        await refused({ subject: '   ' });
        await refused({ body: '<p><br></p>' });
        await refused({ senderIds: [] });
        await refused({ selection: {} });
        await refused({ minDelaySec: 60, maxDelaySec: 30 });
        await refused({ senderIds: [smtp.id, '00000000-0000-0000-0000-000000000000'] });
        assert.equal((await api.post('/api/campaigns', { ...fine, startNow: true, senderIds: [(await addSender({ email: 'smtp-off2@example.com', provider: 'smtp', enabled: false })).id] })).status, 400, 'no inbox can send');
    });

    await t.test('the pause cannot be set shorter than five seconds through the app', async () => {
        const created = await api.post('/api/campaigns', {
            selection: { candidateIds: ids(candidates, 0, 1) },
            senderIds: [smtp.id],
            subject: 'Floor',
            body: '<p>x</p>',
            startNow: false,
            minDelaySec: 1,
            maxDelaySec: 3,
        });
        assert.equal(created.status, 201);
        assert.equal(created.campaign.min_delay_sec, 5);
        assert.equal(created.campaign.max_delay_sec, 5);
        assert.equal(created.campaign.status, 'draft');
        assert.equal(created.campaign.pending, 1);
    });

    await t.test('changing an inbox', async () => {
        assert.equal((await api.patch(`/api/senders/${smtp.id}`, { daily_limit: 0 })).status, 400);
        assert.equal((await api.patch(`/api/senders/${smtp.id}`, {})).status, 400);
        const changed = await api.patch(`/api/senders/${smtp.id}`, { from_name: 'Main Inbox', daily_limit: 77 });
        assert.equal(changed.from_name, 'Main Inbox');
        assert.equal(changed.daily_limit, 77);
        assert.equal(changed.remaining_today, 77 - changed.sent_today);
    });

    await t.test('a campaign that cannot send does not hold up the ones behind it', async () => {
        const off = await addSender({ email: 'smtp-stuck@example.com', provider: 'smtp', enabled: false });
        const stuck = await startCampaign({ selection: { candidateIds: ids(candidates, 0, 1) }, senderIds: [off.id] });
        await until(async () => (await campaignRow(stuck.id)).wait_reason === 'no_senders', 'the stuck campaign to start waiting');

        const next = await startCampaign({ selection: { candidateIds: ids(candidates, 5, 6) }, senderIds: [smtp.id] });
        await completed(next.id);
        assert.equal((await campaignRow(stuck.id)).status, 'sending', 'the stuck one is still waiting, as it should');
        assert.equal((await campaignRow(next.id)).sent, 1, 'but it did not stop the next campaign');
        const listed = await api.get('/api/campaigns');
        assert.equal(listed.active_id, null, 'nothing is being worked on now');
        await api.post(`/api/campaigns/${stuck.id}/cancel`);
    });

    await t.test('two running campaigns keep the same pause between emails as one', async () => {
        const before = sink.messages.length;
        const first = await startCampaign({ selection: { candidateIds: ids(candidates, 0, 3) }, senderIds: [smtp.id] });
        const second = await startCampaign({ selection: { candidateIds: ids(candidates, 5, 8) }, senderIds: [smtp.id] });
        await Promise.all([completed(first.id), completed(second.id)]);

        const times = sink.messages.slice(before).map((message) => message.receivedAt).sort((a, b) => a - b);
        const detail = JSON.stringify({
          first: (await campaignRow(first.id)).sent,
          second: (await campaignRow(second.id)).sent,
          recipients: (await recipientsOf(second.id)).map((row) => [row.email, row.status, row.skip_reason]),
          suppressed: (await db.query('select email from suppressions')).rows.map((row) => row.email),
        }, null, 1);
        assert.equal(times.length, 6, detail);
        for (let index = 1; index < times.length; index += 1) {
            assert.ok(times[index] - times[index - 1] >= 900, `emails ${index} and ${index + 1} were only ${times[index] - times[index - 1]} ms apart`);
        }
    });

    await t.test('a second copy of the app on the same database does not send, and leaves the queue alone', async () => {
        const campaign = await startCampaign({ selection: { candidateIds: ids(candidates, 2, 4) }, senderIds: [smtp.id] });
        const copy = await startServices(config, { logger: quiet, autoSync: false });
        try {
            assert.equal(copy.canSend, false);
            assert.equal(copy.worker.stopped, true);
        } finally {
            await copy.close();
        }
        assert.equal((await completed(campaign.id)).sent, 2, 'the first copy carried on undisturbed');
        assert.equal(services.canSend, true);
    });

    await t.test('after a restart, an email that was mid-send is put back in the queue and sent once', async () => {
        const before = sink.messages.length;
        const campaign = await startCampaign({ selection: { candidateIds: ids(candidates, 4, 6) }, senderIds: [smtp.id] });
        await until(async () => (await campaignRow(campaign.id)).sent >= 1, 'the first email');
        await db.query(`update recipients set status = 'sending' where campaign_id = $1 and status = 'pending'`, [campaign.id]);

        const released = await recoverAfterRestart(db);
        assert.equal(released, 1);
        assert.equal((await recipientsOf(campaign.id)).filter((row) => row.status === 'pending').length, 1, 'it is back in the queue');

        assert.equal((await completed(campaign.id)).sent, 2);
        assert.equal(sink.messages.slice(before).filter((message) => message.to[0] === candidates[5].email).length, 1, 'sent once, not twice');
    });

    await t.test('an address whose domain has no mail server is skipped before it costs a send', async () => {
        const campaign = await startCampaign({ selection: { candidateIds: [candidates[6].id] }, senderIds: [smtp.id] });
        await db.query(`update campaigns set check_mx = true where id = $1`, [campaign.id]);
        await db.query(`update recipients set email = 'gone@definitely-not-a-real-domain.invalid' where campaign_id = $1`, [campaign.id]);
        const before = sink.messages.length;

        const done = await completed(campaign.id, 30000);
        assert.equal(done.sent, 0);
        assert.equal(done.skipped, 1);
        assert.match((await recipientsOf(campaign.id))[0].skip_reason, /No mail server found/);
        assert.equal(sink.messages.length, before);
    });

    await t.test('the recipient list and the CSV export show what happened to every email', async () => {
        const campaign = await startCampaign({ selection: { candidateIds: ids(candidates, 7, 10) }, senderIds: [smtp.id] });
        await completed(campaign.id);

        const csv = await rawRequest(port, `/api/campaigns/${campaign.id}/export.csv`);
        assert.equal(csv.status, 200);
        const lines = csv.text.replace(/^\uFEFF/, '').split('\r\n');
        assert.equal(lines.length, 4, 'a header and one line per email');
        assert.match(lines[0], /^No,Status,Name,Email,Type,School,Sent from,Attempts,Error,Sent at,Opened at,Opens,First click at,Clicks,Bought at$/);
        assert.match(lines[1], /^1,sent,/);
        assert.match(lines[1], /,smtp-one@example\.com,1,/);

        const page = await api.get(`/api/campaigns/${campaign.id}/recipients?status=sent`);
        assert.equal(page.total, 3);
        assert.equal((await api.get(`/api/campaigns/${campaign.id}/recipients?status=failed`)).total, 0);

        const listed = await api.get(`/api/people/candidates?q=${encodeURIComponent(candidates[7].email)}`);
        assert.ok(listed.rows.find((row) => row.id === candidates[7].id)?.app_last_emailed, 'the candidate list shows this app emailed them');
        const list = await api.get('/api/campaigns');
        assert.equal(list.rows.length, (await api.get('/api/meta')).campaigns);
        assert.ok(list.rows.every((row) => row.total === row.sent + row.failed + row.skipped + row.pending), 'the counters always add up');
    });

    await t.test('the preview shows exactly what an email will look like, and names the tags that would be empty', async () => {
        const preview = await api.post('/api/preview', {
            senderId: gmail.id,
            subject: 'For {{contact.first_name}}',
            body: '<p class="ql-align-center">Dear {{contact.first_name}},</p><p>{{candidate.current_salary}} from {{sender.email}}</p>',
            sample: { entityType: 'candidate', entityId: candidates[0].id },
        });
        assert.equal(preview.status, 200);
        // The record's name in the people database is "AllisonÂ"; the stray character from the import is tidied away.
        assert.match(candidates[0].first_name, /^Allison\u00C2$/, 'the people data really has the stray character');
        assert.equal(preview.subject, 'For Allison');
        assert.match(preview.html, /text-align: center/);
        assert.match(preview.html, /gmail-one@example\.com/);
        assert.deepEqual(preview.tokens, ['contact.first_name', 'candidate.current_salary', 'sender.email']);
        assert.ok(Array.isArray(preview.unresolved));
    });

    // ── adding an inbox by signing in to it ───────────────────────────────

    /** Ask the app for a page without following its redirect. */
    const go = async (path) => {
        const res = await fetch(base + path, { redirect: 'manual' });
        return { status: res.status, location: res.headers.get('location') || '' };
    };
    /** Start a sign-in, then come back with the code the sign-in page hands out, as the browser would. */
    const signIn = async (provider) => {
        const started = await go(`/connect/${provider}/start`);
        assert.equal(started.status, 302, 'the browser is sent on to the sign-in page');
        const state = new URL(started.location).searchParams.get('state');
        return go(`/connect/${provider}/callback?code=${encodeURIComponent(fake.control.nextCode[provider])}&state=${encodeURIComponent(state)}`);
    };
    const inboxNamed = async (email) => (await api.get('/api/senders')).rows.find((row) => row.email === email);

    await t.test('an Outlook inbox is added by signing in with Microsoft: the browser goes out, comes back, and the inbox can send', async () => {
        fake.control.microsoftAccount = { mail: 'teacher@school.edu', userPrincipalName: 'teacher@school.edu', displayName: 'School Teacher' };
        const before = (await api.get('/api/senders')).rows.length;

        const back = await signIn('microsoft');
        assert.equal(back.status, 302);
        assert.equal(back.location, '/senders?connected=teacher%40school.edu', 'the browser lands back on the Senders page, told which inbox was added');

        const inbox = await inboxNamed('teacher@school.edu');
        assert.ok(inbox, 'the inbox is in the list');
        assert.deepEqual(
            [inbox.provider, inbox.status, inbox.enabled, inbox.from_name],
            ['outlook', 'ok', true, 'School Teacher'],
        );
        assert.equal('secret_enc' in inbox, false, 'the sign-in itself never reaches the browser');
        const stored = services.vault.decrypt((await db.query('select secret_enc from senders where id = $1', [inbox.id])).rows[0].secret_enc);
        assert.match(stored.refreshToken, /^mrt-\d+$/, 'the lasting sign-in is kept, encrypted');

        // What was asked of Microsoft: the code, with the one-time secret and the address it was sent back to.
        const exchange = fake.seen.codeExchanges.at(-1);
        assert.deepEqual(
            [exchange.provider, exchange.code, exchange.hasVerifier, exchange.redirectUri],
            ['microsoft', 'microsoft-code-1', true, 'http://localhost:4310/connect/microsoft/callback'],
        );

        // It can send: the address of the signed-in account is what goes out.
        const sent = await api.post('/api/test-email', { to: 'someone@example.com', senderId: inbox.id, subject: 'Hi', body: '<p>Hello from the school account.</p>' });
        assert.equal(sent.status, 200, sent.message);
        assert.equal(fake.seen.microsoftSends.at(-1).from, 'teacher@school.edu');

        // Signing in again with the same address refreshes that inbox instead of adding a second one.
        await signIn('microsoft');
        assert.equal((await api.get('/api/senders')).rows.length, before + 1);
    });

    await t.test('a Gmail or Google Workspace inbox is added by signing in with Google', async () => {
        fake.control.googleAccount = { email: 'recruiter@workspace-example.com', name: 'Recruiter One', verified_email: true };
        const back = await signIn('google');
        assert.equal(back.location, '/senders?connected=recruiter%40workspace-example.com');

        const inbox = await inboxNamed('recruiter@workspace-example.com');
        assert.deepEqual(
            [inbox.provider, inbox.status, inbox.enabled, inbox.from_name],
            ['gmail', 'ok', true, 'Recruiter One'],
        );
        const exchange = fake.seen.codeExchanges.at(-1);
        assert.deepEqual(
            [exchange.provider, exchange.code, exchange.hasVerifier, exchange.redirectUri],
            ['google', 'google-code-1', true, 'http://localhost:4310/connect/google/callback'],
        );
        const sent = await api.post('/api/test-email', { to: 'someone@example.com', senderId: inbox.id, subject: 'Hi', body: '<p>Hello.</p>' });
        assert.equal(sent.status, 200, sent.message);
        assert.match(header(fake.seen.googleSends.at(-1).raw, 'From'), /recruiter@workspace-example\.com/);
    });

    /** The message a redirect carries, as it reads. */
    const text = (location) => decodeURIComponent(location.replace(/\+/g, ' '));
    await t.test('a sign-in that does not work out comes back and says why', async () => {
        // Nobody started it here.
        const stranger = await go('/connect/google/callback?code=someone-elses-code&state=not-started-here');
        assert.match(text(stranger.location), /connectError=.*not started from Email Manager/, `got ${stranger.location}`);

        // Called off on the sign-in page.
        const cancelled = await go('/connect/google/callback?error=access_denied&error_description=The+user+denied+the+request&state=whatever');
        assert.equal(text(cancelled.location), '/senders?connectError=The Google sign-in was cancelled.');

        // A code the sign-in service refuses.
        fake.control.nextCode.google = 'google-code-2';
        fake.control.badCodes.add('google-code-2');
        assert.match(text((await signIn('google')).location), /connectError=.*took too long, or was already used/);

        // Signed in, but no lasting sign-in to keep.
        fake.control.nextCode.google = 'google-code-3';
        fake.control.noRefreshToken.add('google');
        assert.match(text((await signIn('google')).location), /connectError=.*did not give a lasting sign-in/);
        fake.control.noRefreshToken.delete('google');

        // Nothing was added by any of those.
        assert.equal(await inboxNamed('person@gmail.com'), undefined);
    });

    await t.test('a sign-in whose permission to send was switched off is refused, with what to do about it', async () => {
        fake.control.noSendScope.add('google');
        const back = await signIn('google');
        assert.match(text(back.location), /connectError=.*leave "Send email on your behalf" switched on/, `got ${back.location}`);
        assert.match(text(back.location), /connectKind=consent/);
        assert.equal(await inboxNamed('person@gmail.com'), undefined, 'the inbox was not kept');
        fake.control.noSendScope.delete('google');
    });

    await t.test('an inbox whose sign-in stops allowing sending says so when it is checked', async () => {
        const inbox = await inboxNamed('recruiter@workspace-example.com');
        fake.control.noSendScope.add('google');
        const check = await api.post(`/api/senders/${inbox.id}/verify`);
        assert.equal(check.ok, false);
        assert.match(check.message, /Send email on your behalf/);
        assert.equal((await senderRow(inbox.id)).status, 'error', 'the inbox is marked errored and drops out of the rotation');
        fake.control.noSendScope.delete('google');
        const fine = await api.post(`/api/senders/${inbox.id}/verify`);
        assert.equal(fine.ok, true, fine.message);
    });

    await t.test('before anyone signs in, the app can tell whether Google and Microsoft know its return address', async () => {
        const setup = await api.get('/api/connect/setup');
        assert.deepEqual(setup.google, { redirectUri: 'http://localhost:4310/connect/google/callback' });
        assert.deepEqual(setup.microsoft, { redirectUri: 'http://localhost:4310/connect/microsoft/callback' });
        assert.equal((await api.get('/api/connect/google/status')).setupNeeded, false);
        assert.equal((await api.get('/api/connect/microsoft/status')).setupNeeded, false);

        // Google's page names the problem; the app passes it on.
        fake.control.mismatch.add('google');
        const google = await api.get('/api/connect/google/status');
        assert.equal(google.setupNeeded, true);
        assert.match(google.detail, /does not have this app's return address yet/);
        assert.equal(google.redirectUri, 'http://localhost:4310/connect/google/callback');
        fake.control.mismatch.clear();

        assert.equal((await api.get('/api/connect/yahoo/status')).status, 404);
        assert.equal((await go('/connect/yahoo/start')).status, 404);
    });

    await t.test('an SMTP inbox that is already in the list is updated, not refused', async () => {
        // The sink refuses particular login names, so the first add fails on purpose.
        const first = await api.post('/api/senders', { email: 'retry@example.com', host: '127.0.0.1', port: sink.port, user: 'refused-login', password: 'whatever', fromName: 'Retry Me', dailyLimit: 40 });
        assert.equal(first.status, 201, first.error);
        assert.equal(first.verification.ok, false, 'the first login is wrong on purpose');

        // A wrong password can simply be typed again for the same address.
        const again = await api.post('/api/senders', { email: 'retry@example.com', host: '127.0.0.1', port: sink.port, password: 'app-password' });
        assert.equal(again.status, 201, again.error);
        assert.equal(again.verification.ok, true, again.verification.message);
        assert.equal((await api.get('/api/senders')).rows.filter((row) => row.email === 'retry@example.com').length, 1, 'still one inbox, not two');
        assert.equal(again.sender.from_name, 'Retry Me', 'the name chosen the first time is kept');
        assert.equal(again.sender.daily_limit, 40, 'and so is the limit');
    });

    await t.test('the SMTP username is the address unless something else is typed', async () => {
        const implied = await api.post('/api/senders', { email: 'Full.Address@example.com', host: '127.0.0.1', port: sink.port, password: 'app-password' });
        assert.equal(implied.status, 201, implied.error);
        assert.equal(implied.sender.smtp.user, 'Full.Address@example.com', 'the address exactly as it was typed');
        assert.equal(implied.verification.ok, true, implied.verification.message);

        const typed = await api.post('/api/senders', { email: 'other@example.com', host: '127.0.0.1', port: sink.port, user: 'login-name-only', password: 'app-password' });
        assert.equal(typed.sender.smtp.user, 'login-name-only', 'a username that is given is used as given');
    });

    // ── removing inboxes ──────────────────────────────────────────────────

    await t.test('any inbox can be removed', async () => {
        const doomed = (await api.get('/api/senders')).rows.find((row) => row.email === 'other@example.com');
        assert.ok(doomed, 'the inbox is in the list');

        const removed = await api.del(`/api/senders/${doomed.id}`);
        assert.equal(removed.deleted, true);
        assert.equal(removed.email, doomed.email);
        assert.equal(await inboxNamed(doomed.email), undefined, 'it is gone from the list');

        // Adding the address back by hand works as before.
        const again = await api.post('/api/senders', { email: doomed.email, host: '127.0.0.1', port: sink.port, password: 'app-password' });
        assert.equal(again.status, 201, again.error);
        assert.ok(await inboxNamed(doomed.email));
    });

    await t.test('every inbox can be removed at once, and none comes back on its own', async () => {
        const before = (await api.get('/api/senders')).rows;
        assert.ok(before.length >= 5);

        const all = await api.post('/api/senders/remove-all');
        assert.equal(all.rows.length, 0);
        assert.equal(all.deleted, before.length);
        assert.equal((await api.get('/api/senders')).rows.length, 0, 'nothing comes back on its own');

        // There is no way to bring inboxes across from anywhere else.
        assert.equal((await api.post('/api/senders/sync')).status, 404);
        assert.equal((await api.post('/api/senders/restore')).status, 404);
    });

    await t.test('the people database was only read, from start to finish', async () => {
        assert.ok(peopleStatements.length > 20, `the app did read from it (${peopleStatements.length} statements)`);
        const notLookups = peopleStatements.filter((sql) => !/^\s*select\b/i.test(sql));
        assert.deepEqual(notLookups, [], 'nothing but lookups was sent to the people database');

        // And only the three people tables were ever named.
        const tables = new Set(
            peopleStatements
                .join('\n')
                .match(/\b(?:from|join)\s+[a-z_]+/gi)
                .map((piece) => piece.replace(/^(?:from|join)\s+/i, '').toLowerCase()),
        );
        assert.deepEqual([...tables].sort(), ['candidates', 'contacts', 'schools']);
    });
});
