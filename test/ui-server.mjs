// A second copy of Email Manager for trying the web interface without any
// risk: its own throwaway database, real people from the people database, and
// every email goes to a local sink or to fake Google / Microsoft endpoints.
//
//   node test/ui-server.mjs          then open http://127.0.0.1:4399
//
// It never touches the real app database and never contacts a real mailbox.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../server/config.js';
import { startServices } from '../server/services/bootstrap.js';
import { startFakeProviders, startSmtpSink } from './helpers.js';

const PORT = 4399;
const SINK_PORT = 2599;
const scratchDir = path.join(fs.realpathSync(os.tmpdir()), 'email-manager-ui-test');
const sentLog = path.join(scratchDir, 'sent.jsonl');
fs.mkdirSync(scratchDir, { recursive: true });
fs.writeFileSync(sentLog, '');

const sink = await startSmtpSink({ port: SINK_PORT });
const fake = await startFakeProviders();

// Same Postgres server as the real app (from .env); everything else is replaced.
const config = loadConfig();
config.appDatabase = 'email_manager_ui';
config.dataDir = path.join(scratchDir, 'data');
config.port = PORT;
config.publicOrigin = `http://localhost:${PORT}`;
config.smtpAllowPlaintext = true;
config.google = { ...config.google, clientId: 'google-client', clientSecret: 'google-secret', authorizeUrl: `${fake.base}/google/auth`, tokenUrl: `${fake.base}/google/token`, userinfoUrl: `${fake.base}/google/userinfo`, apiBase: `${fake.base}/google` };
config.microsoft = { ...config.microsoft, clientId: 'microsoft-client', clientSecret: 'microsoft-secret', tenant: 'common', authBase: `${fake.base}/ms`, graphBase: `${fake.base}/graph` };

const services = await startServices(config, { logger: console });
const db = services.app;

const seed = async (email, provider, extra = {}) => {
    const secret = provider === 'smtp' ? { password: 'app-password' } : { refreshToken: `rt-${email}` };
    await db.query(
        `insert into senders (email, provider, from_name, secret_enc, smtp_host, smtp_port, smtp_secure, smtp_user, daily_limit, enabled, status)
         values ($1, $2, $3, $4, '127.0.0.1', $5, false, $1, $6, $7, $8)
         on conflict (email) do nothing`,
        [email, provider, extra.from || null, services.vault.encrypt(secret), SINK_PORT, extra.limit || 150, extra.enabled ?? true, extra.status || 'ok'],
    );
};

await seed('alpha@example.com', 'gmail', { from: 'Alex' });
await seed('bravo@example.com', 'gmail');
await seed('charlie@example.com', 'outlook', { from: 'Sam' });
await seed('delta@example.com', 'outlook');
await seed('echo@example.com', 'smtp', { from: 'Hiring Team', limit: 200 });
await seed('foxtrot@example.com', 'gmail', { enabled: false });
fake.control.revoked.add('rt-golf@example.com');
await seed('golf@example.com', 'gmail', { status: 'error', enabled: false });

const server = services.express.listen(PORT, '127.0.0.1', async () => {
    console.log(`[ui-test] open http://127.0.0.1:${PORT}   (test sink on 127.0.0.1:${SINK_PORT}; sent mail is logged to ${sentLog})`);
    if ((await db.query('select count(*)::int as n from campaigns')).rows[0].n > 0) return;

    // One campaign to look at, which runs through in a few seconds.
    const base = `http://127.0.0.1:${PORT}`;
    const post = async (url, body) => {
        const response = await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify(body) });
        return { status: response.status, ...(await response.json()) };
    };
    const candidates = (await services.people.query(`select id from candidates where state_code = 'MA' and email ilike '%gmail.com' order by id limit 9`)).rows.map(
        (row) => row.id,
    );
    const senders = (await db.query(`select id from senders where enabled and status <> 'error' order by provider, email`)).rows.map((row) => row.id);
    const first = await post('/api/campaigns', {
        name: 'A short campaign that finishes by itself',
        subject: 'Hello {{contact.first_name}}',
        body: '<p>Hi {{contact.first_name}},</p><p>This is a test email. Nothing goes to a real person.</p>',
        selection: { candidateIds: candidates },
        senderIds: senders.slice(0, 3),
        minDelaySec: 1,
        maxDelaySec: 1,
        startNow: false,
    });
    await db.query(`update campaigns set min_delay_sec = 1, max_delay_sec = 1 where id = $1`, [first.campaign.id]);
    await post(`/api/campaigns/${first.campaign.id}/start`);
});

// Keep a record of everything "sent", outside the process.
const counts = { smtp: 0, gmail: 0, outlook: 0 };
setInterval(() => {
    const append = (line) => fs.appendFileSync(sentLog, `${JSON.stringify(line)}\n`);
    for (; counts.smtp < sink.messages.length; counts.smtp += 1) {
        const message = sink.messages[counts.smtp];
        append({ via: 'smtp', from: message.from, to: message.to });
    }
    for (; counts.gmail < fake.seen.googleSends.length; counts.gmail += 1) append({ via: 'gmail', raw: fake.seen.googleSends[counts.gmail].raw.slice(0, 2000) });
    for (; counts.outlook < fake.seen.microsoftSends.length; counts.outlook += 1) append({ via: 'outlook', payload: fake.seen.microsoftSends[counts.outlook].payload });
}, 500);

const shutdown = async () => {
    server.close();
    await services.close();
    process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
