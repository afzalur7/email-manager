import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanEmail, cleanText, domainOf, uuidList } from '../server/lib/validate.js';
import { htmlToText } from '../server/lib/htmlText.js';
import { CampaignWorker, nextRotation, randomDelayMs, renderEmail } from '../server/services/worker.js';
import { listTokens, mergeEmailTemplate, repairTokens, unresolvedTokens } from '../server/lib/merge.js';
import { quillClassesToInlineStyles } from '../server/lib/quillInline.js';
import {
    SendError,
    classifyGoogleApiError,
    classifyGoogleTokenError,
    classifyMicrosoftApiError,
    classifyMicrosoftTokenError,
    classifySmtpError,
    smtpAdvice,
    unreachable,
} from '../server/lib/classify.js';
import { authorizeAddress, createProofKey, explainSigninError, hasGrantedScope, readSigninPage } from '../server/lib/oauth.js';
import { refreshGoogleToken } from '../server/mail/gmail.js';
import { addTracking, clickUrl, decodeTarget, pixelUrl, trackingWorks } from '../server/lib/tracking.js';
import { gmailBounceText, isBounceSender, looksLikeBounce, parseBounce } from '../server/lib/bounce.js';
import { hourLabel, isDay, ordinal, roundLabel, statsQuery, timesLabel, US_STATE_ZONES, VIEWS, zoneFor } from '../server/lib/stats.js';
import { toCsv } from '../web/src/lib/csv.js';
import crypto from 'node:crypto';
import { createMxChecker } from '../server/lib/mx.js';
import { createVault } from '../server/lib/vault.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// ── email addresses ───────────────────────────────────────────────────────

test('email addresses are cleaned of the mistakes that really occur in the people data', () => {
    assert.deepEqual(cleanEmail('ajones@example.k12.nj.us.'), {
        email: 'ajones@example.k12.nj.us',
        valid: true,
        reason: null,
        fixed: true,
    });
    assert.equal(cleanEmail('\u200Bjdoe@example.org').email, 'jdoe@example.org');
    assert.equal(cleanEmail('jane.doe@examplek12.us\u200B').valid, true);
    assert.equal(cleanEmail('  Jane.Doe@School.K12.MA.US ').email, 'Jane.Doe@school.k12.ma.us');
    assert.equal(cleanEmail('plain@example.com').fixed, false, 'a clean address is not reported as fixed');
});

test('email addresses that cannot be repaired are refused, never guessed at', () => {
    assert.deepEqual(cleanEmail('jane.doe@examplek12.us?'), { email: 'jane.doe@examplek12.us?', valid: false, reason: 'not a valid address' });
    assert.equal(cleanEmail('').valid, false);
    assert.equal(cleanEmail(null).valid, false);
    assert.equal(cleanEmail('no-at-sign.com').valid, false);
    assert.equal(cleanEmail('a@').valid, false);
    assert.equal(cleanEmail('@example.com').valid, false);
    assert.equal(cleanEmail('a b@example.com').valid, false);
});

test('domainOf and uuidList', () => {
    assert.equal(domainOf('someone@School.K12.MA.US'), 'school.k12.ma.us');
    assert.deepEqual(uuidList(['not-a-uuid', '0e7b9f36-6a4a-4a3b-9d3e-1f2a3b4c5d6e', '0e7b9f36-6a4a-4a3b-9d3e-1f2a3b4c5d6e', 42]), [
        '0e7b9f36-6a4a-4a3b-9d3e-1f2a3b4c5d6e',
    ]);
});

test('names are tidied of the stray characters a spreadsheet import left behind', () => {
    // All of these shapes occur in the people data.
    assert.equal(cleanText('Hannah\u00C2'), 'Hannah');
    assert.equal(cleanText('\u00C2 P Cross Lopez'), 'P Cross Lopez');
    assert.equal(cleanText('Mr.\u00C2 Belfiore'), 'Mr. Belfiore');
    assert.equal(cleanText('Ann\u00C2  Marie'), 'Ann Marie');
    assert.equal(cleanText('Dr.\u00A0James'), 'Dr. James');
    assert.equal(cleanText('Mr.\u200BSmith'), 'Mr. Smith', 'a zero-width space is a word boundary');
    assert.equal(cleanText('  spaced   out  '), 'spaced out');
    // And a genuine "Â" that belongs to a letter is left alone.
    assert.equal(cleanText('Ân'), 'Ân');
    assert.equal(cleanText('José'), 'José');
    assert.equal(cleanText('Trần'), 'Trần');
    assert.equal(cleanText('Angela'), 'Angela');
    assert.equal(cleanText(null), null);
    assert.equal(cleanText(42), 42);
});

test('names whose accented letters and quotes were read with the wrong character table are repaired', () => {
    // All taken from the people data.
    assert.equal(cleanText('Ren\u00c3\u00a9e Verno'), 'Renée Verno');
    assert.equal(cleanText('L\u00c3\u00b3pez'), 'López');
    assert.equal(cleanText('C. Gonz\u00c3\u00a1lez-Soldevilla'), 'C. González-Soldevilla');
    assert.equal(cleanText('Emaus Mu\u00c3\u00b1oz'), 'Emaus Muñoz');
    assert.equal(cleanText('Plaud Rodr\u00c3\u00adguez'), 'Plaud Rodríguez');
    assert.equal(cleanText('Sa\u00c3\u00bal\u00c2'), 'Saúl');
    assert.equal(cleanText('O\u00e2\u20ac\u2122Keefe'), 'O’Keefe');
    assert.equal(cleanText('Matresa \u00e2\u20ac\u02dcElaine\u00e2\u20ac\u2122 Mcintyre'), 'Matresa ‘Elaine’ Mcintyre');
    // The mis-read form of a curly quote is itself made of three characters.
    assert.equal(cleanText('Michele \u00e2\u20ac\u0153Missy\u00e2\u20ac\u009d Reder'), 'Michele \u201cMissy\u201d Reder');
    assert.equal(cleanText('Leah A. \u00e2\u20ac\u0153Carrie\u00e2\u20ac\u009d Nelson'), 'Leah A. \u201cCarrie\u201d Nelson');
    assert.equal(cleanText('Nancy O\u00e2\u20ac\u2122Connor'), 'Nancy O\u2019Connor');
    assert.equal(cleanText('Sigmarie Mu\u00c3\u00b1iz Rom\u00c3\u00a1n'), 'Sigmarie Mu\u00f1iz Rom\u00e1n');
    assert.equal(cleanText('Wendy S\u00c3\u00a1nchez'), 'Wendy S\u00e1nchez');
    // Arabic text read with the wrong table comes back as well.
    assert.equal(cleanText('\u00d8\u00b1\u00d9\u0088\u00d8\u00b6\u00d9\u0087'), '\u0631\u0648\u0636\u0647');
    // A character whose last byte was lost in the import cannot be recovered; the fragment is swept off.
    assert.equal(cleanText('Jennifer Goodwin\u00c2\u00ac\u00e2\u20ac'), 'Jennifer Goodwin');
    assert.equal(cleanText('Jessica\u00c2\u00ac\u00e2\u20ac Riney'), 'Jessica Riney');
    // Already correct text is not touched.
    assert.equal(cleanText('Jos\u00e9'), 'Jos\u00e9');
    assert.equal(cleanText('Tr\u1ea7n'), 'Tr\u1ea7n');
    assert.equal(cleanText('\u00c2n'), '\u00c2n', 'a letter A with circumflex that belongs to the name stays');
    assert.equal(cleanText('Zo\u00eb O\u2019Connor'), 'Zo\u00eb O\u2019Connor');
    assert.equal(cleanText('\u00d8yvind \u00c5se'), '\u00d8yvind \u00c5se');
    assert.equal(cleanText('S\u0153ur'), 'S\u0153ur');
    assert.equal(cleanText('\u00c3ngela'), '\u00c3ngela', 'bytes that are not UTF-8 are left alone');
    assert.equal(cleanText('\u00c3n'), '\u00c3n');
    assert.equal(cleanText('Megan\u00a0Lee'), 'Megan Lee');
});

test('a plain-text version of the email is produced from the HTML', () => {
    const html =
        '<div data-email-container="true" style="color:#111"><p>Dear Ann,</p><p>Please <a href="https://x.co/a?b=1">see the role</a> &amp; reply.</p>' +
        '<ul><li>One<br>and a half</li></ul><p>Regards,<br>Zara&nbsp;Q</p></div>';
    assert.equal(
        htmlToText(html),
        'Dear Ann,\nPlease see the role (https://x.co/a?b=1) & reply.\n\u2022 One\nand a half\nRegards,\nZara Q',
    );
    assert.equal(htmlToText(''), '');
});

// ── rotation ──────────────────────────────────────────────────────────────

test('rotation visits the senders in strict order and starts again from the first', () => {
    const ids = ['one', 'two', 'three', 'four', 'five'];
    const seen = [];
    let index = 0;
    let last = null;
    for (let email = 0; email < 12; email += 1) {
        const step = nextRotation(index, last, ids);
        seen.push(step.pick);
        last = step.pick;
        index = step.nextIndex;
    }
    assert.deepEqual(seen, ['one', 'two', 'three', 'four', 'five', 'one', 'two', 'three', 'four', 'five', 'one', 'two']);
});

test('rotation never repeats a sender back to back when the list changes under it', () => {
    const ids = ['one', 'two', 'three', 'four', 'five'];
    // 20 000 randomised drop-outs and returns; the one rule must always hold.
    let state = { index: 2, last: null };
    let random = 12345;
    const nextRandom = () => (random = (random * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let step = 0; step < 20000; step += 1) {
        const available = ids.filter(() => nextRandom() > 0.3);
        if (!available.length) continue;
        const result = nextRotation(state.index, state.last, available);
        assert.ok(available.includes(result.pick));
        if (available.length > 1) assert.notEqual(result.pick, state.last, 'sent twice in a row from the same inbox');
        state = { index: result.nextIndex, last: result.pick };
    }
    assert.equal(nextRotation(0, null, []).pick, null);
});

test('with a steady list the rotation is perfectly even', () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const counts = Object.fromEntries(ids.map((id) => [id, 0]));
    let index = 0;
    let last = null;
    for (let email = 0; email < 1000; email += 1) {
        const step = nextRotation(index, last, ids);
        counts[step.pick] += 1;
        last = step.pick;
        index = step.nextIndex;
    }
    assert.deepEqual(counts, { a: 200, b: 200, c: 200, d: 200, e: 200 });
});

// ── delays ────────────────────────────────────────────────────────────────

test('the random delay always lands inside the chosen range, inclusive', () => {
    assert.equal(randomDelayMs(30, 60, () => 0), 30000);
    assert.equal(randomDelayMs(30, 60, () => 0.25), 37500);
    assert.equal(randomDelayMs(30, 60, () => 0.5), 45000);
    assert.equal(randomDelayMs(30, 30, () => 0.7), 30000);
    for (let i = 0; i < 5000; i += 1) {
        const ms = randomDelayMs(30, 60);
        assert.ok(ms >= 30000 && ms <= 60000);
    }
});

// ── when the daily limit resets ───────────────────────────────────────────

test('next midnight is the start of the next local day, in any time zone and across clock changes', () => {
    const workerFor = (zone) => new CampaignWorker({ app: null, mailer: null, mx: null, timeZone: zone });
    const cases = [
        ['Asia/Kolkata', '2026-11-23T19:23:00Z', '2026-11-24T18:30:00Z'], // 00:53, just after midnight
        ['Asia/Kolkata', '2026-11-24T06:30:00Z', '2026-11-24T18:30:00Z'],
        ['Asia/Kolkata', '2026-11-24T18:29:59Z', '2026-11-24T18:30:00Z'], // one second before
        ['UTC', '2026-12-31T23:59:59Z', '2027-01-01T00:00:00Z'],
        ['America/New_York', '2026-03-07T16:30:00Z', '2026-03-08T05:00:00Z'], // clocks go forward that night
        ['America/New_York', '2026-10-31T16:30:00Z', '2026-11-01T04:00:00Z'], // clocks go back that night
        ['Asia/Kathmandu', '2026-06-01T10:11:12Z', '2026-06-01T18:15:00Z'], // +05:45
        ['Pacific/Chatham', '2026-06-01T10:11:12Z', '2026-06-01T11:15:00Z'], // +12:45
        ['America/St_Johns', '2026-01-15T03:07:08Z', '2026-01-15T03:30:00Z'], // -03:30
        ['Australia/Lord_Howe', '2026-04-04T14:00:00Z', '2026-04-05T13:30:00Z'], // 30-minute change
    ];
    for (const [zone, now, expected] of cases) {
        const result = workerFor(zone).nextMidnight(Date.parse(now));
        assert.equal(result, Date.parse(expected), `${zone} at ${now}`);
    }
});

// ── merge tags ────────────────────────────────────────────────────────────

const candidate = { first_name: 'Ari', last_name: 'O Neill', email: 'ari@example.com', city: 'Boston', state_code: 'MA', candidate_stage: 'New' };
const contact = { first_name: 'José', last_name: 'Lopez', job_title: 'HR Director', mailing_city: 'Springfield', mailing_state_code: 'IL' };
const school = { school_name: 'Lincoln & Adams School', mailing_city: 'Springfield', status: 'Open' };
const sender = { name: 'Zara', email: 'zara@example.org' };

test('a template written for contacts works for a candidate, and the other way round', () => {
    assert.equal(mergeEmailTemplate('Hi {{contact.first_name}}', { candidate }), 'Hi Ari');
    assert.equal(mergeEmailTemplate('Hi {{candidate.first_name}}', { contact }), 'Hi José');
    assert.equal(mergeEmailTemplate('{{contact.email}}', { candidate }), 'ari@example.com');
    assert.equal(mergeEmailTemplate('{{candidate.city}}', { contact }), 'Springfield');
    assert.equal(mergeEmailTemplate('{{first_name}}', { candidate }), 'Ari', 'unqualified tags are found too');
});

test('school, sender and date tags are filled in', () => {
    assert.equal(
        mergeEmailTemplate('{{school.school_name}} in {{school.mailing_city}}', { contact, school }, null, { html: true }),
        'Lincoln &amp; Adams School in Springfield',
    );
    assert.equal(mergeEmailTemplate('{{sender.name}} — {{sender.email}}', {}, sender, { timeZone: 'UTC' }), 'Zara — zara@example.org');
    assert.match(mergeEmailTemplate('{{system.today_date}}', {}, null, { timeZone: 'UTC' }), /^\d{1,2}\/\d{1,2}\/\d{4}$/);
    assert.match(mergeEmailTemplate('{{system.current_year}}', {}, null, { timeZone: 'UTC' }), /^\d{4}$/);
});

test('a missing field becomes empty rather than a visible tag', () => {
    assert.equal(mergeEmailTemplate('Dear {{contact.first_name}}, {{job.title}}', { contact: {} }), 'Dear , ');
    assert.equal(mergeEmailTemplate('{{school.school_name}}', { candidate }), '');
});

test('values are escaped when they go into HTML, but not in a subject line', () => {
    assert.equal(mergeEmailTemplate('<p>{{school.school_name}}</p>', { school }), '<p>Lincoln &amp; Adams School</p>');
    assert.equal(mergeEmailTemplate('{{school.school_name}}', { school }), 'Lincoln & Adams School', 'a text without tags is treated as plain');
    assert.equal(mergeEmailTemplate('{{school.school_name}}', { school }, null, { html: false }), 'Lincoln & Adams School');
    assert.equal(mergeEmailTemplate('<b>{{contact.first_name}}</b>', { contact: { first_name: '<script>' } }), '<b>&lt;script&gt;</b>');
});

test('a tag split by formatting inside the editor is still recognised', () => {
    const split = '<p>Hi {{contact.</b>first_name}},</p><p>{{ candidate.<i>last_name</i> }}</p>';
    assert.equal(repairTokens(split), '<p>Hi {{contact.first_name}},</p><p>{{ candidate.last_name }}</p>');
    assert.equal(mergeEmailTemplate(split, { candidate }), '<p>Hi Ari,</p><p>O Neill</p>', 'merging repairs split tags itself');
    assert.equal(repairTokens('{{ price }} + {{ total }} = {{sum}}'), '{{ price }} + {{ total }} = {{sum}}', 'ordinary braces are left alone');
});

test('tokens can be listed and unfilled ones detected', () => {
    assert.deepEqual(listTokens('Hi {{contact.first_name}} {{school.school_name}} {{contact.first_name}} {{sender.name}}'), [
        'contact.first_name',
        'school.school_name',
        'sender.name',
    ]);
    assert.deepEqual(unresolvedTokens('{{contact.first_name}} {{contact.middle_name}} {{candidate.email}}', { candidate }), ['contact.middle_name']);
    assert.deepEqual(unresolvedTokens('{{school.school_name}} {{sender.name}}', { contact }, { name: '', email: 'x@y.z' }), ['school.school_name', 'sender.name']);
    assert.deepEqual(unresolvedTokens('no tags here', {}), []);
});

// ── editor formatting ─────────────────────────────────────────────────────

test('editor classes become inline styles and the email gets its typography wrapper', () => {
    const out = quillClassesToInlineStyles('<p class="ql-align-center">Hello</p><p>World</p>');
    assert.match(out, /^<div data-email-container="true" style="[^"]*font-size: 15px;[^"]*color: #111827;">/);
    assert.match(out, /<p class="ql-align-center" style="[^"]*text-align: center;">Hello<\/p>/);
    assert.match(out, /<p style="[^"]*margin: 0 0 12px 0;[^"]*">World<\/p>/);
    // A wrapper already present is not wrapped again.
    assert.equal((quillClassesToInlineStyles(out).match(/data-email-container/g) || []).length, 1);
});

test('renderEmail produces the subject and the styled body as they will be sent', () => {
    const mail = renderEmail(
        { subject: 'Hello {{contact.first_name}}', body: '<p>From {{sender.email}}</p>' },
        { merge_data: { contact } },
        { email: 'zara@example.org', from_name: 'Zara Q' },
        'UTC',
    );
    assert.equal(mail.subject, 'Hello José');
    assert.match(mail.html, /From zara@example\.org/);
    assert.match(mail.html, /data-email-container/);
});

// ── reading provider errors ───────────────────────────────────────────────

const smtpError = (responseCode, response, extra = {}) =>
    Object.assign(new Error(`${responseCode} ${response}`), { responseCode, response, ...extra });

test('SMTP: login problems are the sender\'s, and take the inbox out of the rotation', () => {
    assert.equal(classifySmtpError(Object.assign(new Error('Invalid login'), { code: 'EAUTH' })).kind, 'sender_auth');
    assert.equal(classifySmtpError(smtpError(535, '5.7.8 Username and Password not accepted')).kind, 'sender_auth');
    assert.equal(classifySmtpError(smtpError(530, '5.7.0 Authentication Required')).kind, 'sender_auth');
    assert.equal(classifySmtpError(smtpError(550, '5.7.64 TenantAttribution; Relay Access Denied')).kind, 'sender_auth');
});

test('SMTP: a mailbox that is out of quota is recognised before the auth codes', () => {
    const quota = classifySmtpError(smtpError(550, '5.7.514 Attribute name: SMTPProvisioning ... User has exceeded the quota for sending mail, relay prohibited'));
    assert.equal(quota.kind, 'sender_limit');
    const rate = classifySmtpError(smtpError(421, '4.7.28 This mail has been rate limited due to user complaints'));
    assert.equal(rate.kind, 'sender_cooldown');
});

test('SMTP: only a clear "no such mailbox" blames the address', () => {
    const rejected = classifySmtpError(smtpError(550, '5.1.1 <jane@example.org>: Recipient address rejected: User unknown in local recipient table'));
    assert.equal(rejected.kind, 'recipient_rejected');
    const gone = classifySmtpError(smtpError(550, '550 5.1.1 The email account that you tried to reach does not exist'));
    assert.equal(gone.kind, 'recipient_rejected');
});

test('SMTP: blocks, greylisting and network trouble are never held against the address', () => {
    const block = classifySmtpError(smtpError(550, '550-5.7.1 Unfortunately, messages from [203.0.113.9] weren\'t sent due to spam-like activity'));
    assert.equal(block.kind, 'sender_cooldown');
    const grey = classifySmtpError(smtpError(450, '4.2.0 Greylisted, please try again later'));
    assert.equal(grey.kind, 'transient');
    const dropped = classifySmtpError(Object.assign(new Error('Connection closed unexpectedly'), { code: 'ECONNRESET' }));
    assert.equal(dropped.kind, 'transient');
    // "Recipient" appears, but so does "policy": not clear enough to suppress a good address.
    const vague = classifySmtpError(smtpError(554, '554 5.7.1 recipient rejected due to policy'));
    assert.notEqual(vague.kind, 'recipient_rejected');
});

// What fetch throws when this computer has no connection, in the shapes seen on the machine itself.
const fetchFailure = (code, message) => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(message), { code }) });
const fetchTimeout = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });

test('no connection is told apart from a send that went out and got no answer', () => {
    // The Wi-Fi dropped, as on 6 December 2026: the request never left this computer.
    const refused = unreachable('Outlook', fetchFailure('ECONNREFUSED', 'connect ECONNREFUSED 20.190.194.14:443'), true);
    assert.equal(refused.kind, 'network');
    assert.match(refused.message, /^No connection to Outlook \(connect ECONNREFUSED/);
    for (const code of ['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'EPROTO', 'ERR_TLS_CERT_ALTNAME_INVALID']) {
        assert.equal(unreachable('Gmail', fetchFailure(code, code), true).kind, 'network', code);
    }

    // The request went out and nothing came back: the email may have arrived, so it keeps its few retries.
    assert.equal(unreachable('Outlook', fetchTimeout(), true).kind, 'transient');
    assert.equal(unreachable('Outlook', fetchFailure('UND_ERR_SOCKET', 'other side closed'), true).kind, 'transient');
    assert.equal(unreachable('Gmail', fetchFailure('ECONNRESET', 'read ECONNRESET'), true).kind, 'transient');
    assert.equal(unreachable('Gmail', new TypeError('fetch failed'), true).kind, 'transient', 'a failure with no known cause is not assumed to have sent nothing');

    // A sign-in request that fails has sent nothing, whatever went wrong.
    assert.equal(unreachable('Microsoft sign-in', fetchTimeout(), false).kind, 'network');
    assert.match(unreachable('Microsoft sign-in', fetchTimeout(), false).message, /No connection to Microsoft sign-in \(The operation was aborted/);
    assert.equal(unreachable('Microsoft sign-in', fetchFailure('UND_ERR_SOCKET', 'other side closed'), false).kind, 'network');
});

test('SMTP: a session that never started has sent nothing', () => {
    // The shapes nodemailer really throws, as seen on the machine itself.
    assert.equal(classifySmtpError(Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), { code: 'ESOCKET', command: 'CONN' })).kind, 'network');
    assert.equal(classifySmtpError(Object.assign(new Error('getaddrinfo ENOTFOUND smtp.example.com'), { code: 'EDNS', command: 'CONN' })).kind, 'network');
    assert.equal(classifySmtpError(Object.assign(new Error('Connection timeout'), { code: 'ETIMEDOUT', command: 'CONN' })).kind, 'network');
    // Once the session is under way, a timeout may have lost an email the server had accepted.
    assert.equal(classifySmtpError(Object.assign(new Error('Connection timed out'), { code: 'ETIMEDOUT', command: 'DATA' })).kind, 'transient');
    // And a refused login is the inbox's doing, as ever.
    const refusedLogin = classifySmtpError(
        Object.assign(new Error('Invalid login: 535-5.7.8 Username and Password not accepted'), { code: 'ECONNECTION', command: 'AUTH PLAIN', responseCode: 535 }),
    );
    assert.equal(refusedLogin.kind, 'sender_auth');
});

test('SMTP: a message their server refuses as spam is the address\u2019s doing, named as such', () => {
    // The exact answer that started this: Comcast's policy block.
    const comcast = classifySmtpError(smtpError(552, '552 5.2.0 XP5fxiBc312yGXP5fxBabr Prohibited by policy'));
    assert.equal(comcast.kind, 'policy_blocked');
    assert.match(comcast.message, /blocked the message as spam/);
    assert.equal(classifySmtpError(smtpError(550, '550 5.7.1 Message blocked due to spam content in the message')).kind, 'policy_blocked');
    assert.equal(classifySmtpError(smtpError(550, '550 5.7.1 This message was blocked by the recipient\u2019s spam filter')).kind, 'policy_blocked');
    // An IP-reputation refusal is the sender's problem, not the address's.
    assert.equal(
        classifySmtpError(smtpError(550, '550-5.7.1 Unfortunately, messages from [203.0.113.9] weren\u2019t sent due to spam-like activity')).kind,
        'sender_cooldown',
    );
    // A full mailbox reads as quota first.
    assert.equal(classifySmtpError(smtpError(552, '552 5.2.2 The email account that you tried to reach is over quota')).kind, 'sender_limit');
    // Greylisting (4.2.0) is temporary and blames nobody.
    assert.equal(classifySmtpError(smtpError(450, '4.2.0 Greylisted, please try again later')).kind, 'transient');
});

test('a bounce notice is read for the refused address and how their server named it', () => {
    assert.equal(isBounceSender('Mail Delivery Subsystem <mailer-daemon@googlemail.com>'), true);
    assert.equal(isBounceSender('postmaster@comcast.net'), true);
    assert.equal(isBounceSender('Ana <ana@example.com>'), false);
    assert.equal(looksLikeBounce('ana@example.com', 'Undeliverable: Hello'), true);

    // The Gmail wording of the very bounce that started this.
    const gmailBlocked = parseBounce({
        subject: 'Delivery Status Notification (Failure)',
        text: 'Your message to blocked.recipient@example.net has been blocked. See technical details below for more information. You can also see additional details by visiting https://support.google.com/mail.\nThe response from the remote server was:\n552 5.2.0 XP5fxiBc312yGXP5fxBabr Prohibited by policy',
    });
    assert.deepEqual(gmailBlocked, { recipient: 'blocked.recipient@example.net', status: '5.2.0', kind: 'policy' });

    // Gmail's "no such address" wording.
    const gmailGone = parseBounce({
        subject: 'Delivery Status Notification (Failure)',
        text: 'Your message to gone.user@example.org couldn\u2019t be delivered. There\u2019s a problem with the recipient\u2019s mail server that\u2019s rejecting your message.\nThe response from the remote server was:\n550 5.1.1 The email account that you tried to reach does not exist.',
    });
    assert.equal(gmailGone.kind, 'rejected');
    assert.equal(gmailGone.recipient, 'gone.user@example.org');

    // Outlook's diagnostic dump: the refused address sits on a line of its own.
    const outlook = parseBounce({
        subject: 'Undeliverable: Hi there',
        text: 'Generating server: BL0PR13MB4312.namprd13.prod.outlook.com\n\nperson@nowhere.example\nRemote Server returned \u0027550 5.1.1 USERUNKNOWN\u0027',
    });
    assert.deepEqual(outlook, { recipient: 'person@nowhere.example', status: '5.1.1', kind: 'rejected' });

    // Nothing permanent, nothing to remember.
    assert.equal(parseBounce({ subject: 'Delivery Status Notification (Delay)', text: 'Your message is still in the queue. 4.2.0 Greylisted' }), null);
    assert.equal(
        parseBounce({ subject: 'Delivery Status Notification (Failure)', text: 'messages from [203.0.113.9] weren\u2019t sent due to spam-like activity. 550 5.7.1' }),
        null,
        'an IP-reputation refusal blames the sender, not the address',
    );
    assert.equal(parseBounce({ subject: 'Lunch tomorrow?', text: 'See you at noon.' }), null);
    // The sending inbox's own address is never recorded as refused.
    assert.equal(
        parseBounce({ subject: 'Delivery Status Notification (Failure)', text: 'Your message to me@gmail.com could not be delivered. 550 5.1.1', senderEmail: 'me@gmail.com' }),
        null,
    );
});

test('a Gmail bounce payload\u2019s plain text comes out whole', () => {
    const text = 'Your message to a@b.example has been blocked.\n552 5.2.0 Prohibited by policy';
    const payload = { parts: [{ mimeType: 'text/html', body: { data: 'x' } }, { mimeType: 'text/plain', body: { data: Buffer.from(text).toString('base64url') } }] };
    assert.equal(gmailBounceText(payload), text);
    assert.equal(gmailBounceText({ body: { data: Buffer.from('only body').toString('base64url') } }), 'only body');
});

const fakeResponse = (status, body) => ({ status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) });

test('Gmail sign-in errors', () => {
    assert.equal(classifyGoogleTokenError({ error: 'invalid_client' }).kind, 'config');
    assert.equal(classifyGoogleTokenError({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }).kind, 'sender_auth');
    assert.equal(classifyGoogleTokenError({ error: 'server_error' }).kind, 'transient');
});

test('Gmail send errors', async () => {
    const gmailError = (status, reason, message) =>
        fakeResponse(status, { error: { code: status, message, errors: [{ reason, domain: 'global', message }] } });
    assert.equal((await classifyGoogleApiError(gmailError(401, 'authError', 'Invalid Credentials'))).kind, 'auth_retry');
    assert.equal((await classifyGoogleApiError(gmailError(400, 'invalid', 'Invalid To header'))).kind, 'recipient_rejected');
    assert.equal((await classifyGoogleApiError(gmailError(403, 'insufficientPermissions', 'Insufficient Permission'))).kind, 'sender_auth');
    assert.equal((await classifyGoogleApiError(gmailError(403, 'userRateLimitExceeded', 'User Rate Limit Exceeded'))).kind, 'sender_cooldown');
    assert.equal((await classifyGoogleApiError(gmailError(429, 'rateLimitExceeded', 'Too Many Requests'))).kind, 'sender_cooldown');
    assert.equal((await classifyGoogleApiError(gmailError(500, 'backendError', 'Backend Error'))).kind, 'transient');
});

test('Microsoft sign-in errors', () => {
    assert.equal(classifyMicrosoftTokenError({ error: 'invalid_client' }).kind, 'config');
    const revoked = classifyMicrosoftTokenError({
        error: 'invalid_grant',
        error_description: 'AADSTS70000: The provided value for the \'refresh_token\' is invalid. ... Trace ID: 1234',
    });
    assert.equal(revoked.kind, 'sender_auth');
    assert.match(revoked.message, /Microsoft no longer accepts the saved sign-in/);
    assert.equal(classifyMicrosoftTokenError({ error: 'temporarily_unavailable' }).kind, 'transient');
});

test('Microsoft send errors', async () => {
    const graphError = (status, code, message) => fakeResponse(status, { error: { code, message } });
    assert.equal((await classifyMicrosoftApiError(graphError(401, 'InvalidAuthenticationToken', 'Access token is empty.'))).kind, 'auth_retry');
    assert.equal((await classifyMicrosoftApiError(graphError(403, 'ErrorSendAsDenied', 'SendAsDenied'))).kind, 'sender_auth');
    assert.equal((await classifyMicrosoftApiError(graphError(429, 'TooManyRequests', 'Too many requests'))).kind, 'sender_cooldown');
    assert.equal((await classifyMicrosoftApiError(graphError(550, 'ErrorMailRecipientNotFound', 'RecipientNotFound'))).kind, 'recipient_rejected');
    assert.equal(
        (await classifyMicrosoftApiError(graphError(554, 'ErrorConnect', '554 5.7.64 TenantAttribution; Relay Access Denied [Hostname=...]'))).kind,
        'sender_auth',
    );
    assert.equal((await classifyMicrosoftApiError(graphError(503, 'ErrorInternalServerError', 'An internal server error occurred'))).kind, 'transient');
});

test('SendError keeps its kind and message', () => {
    const err = new SendError('sender_limit', 'over the limit', { cooldownMs: 5 });
    assert.equal(err.kind, 'sender_limit');
    assert.equal(err.cooldownMs, 5);
    assert.equal(err.name, 'SendError');
});

test('a refused SMTP login is reported once, on one line, in plain words', () => {
    // The exact error Gmail gave for an inbox whose username was typed without "@gmail.com".
    const err = Object.assign(
        new Error('Invalid login: 535-5.7.8 Username and Password not accepted. For more information, go to 535 5.7.8  https://support.google.com/mail/?p=BadCredentials d2e1a72fcca58-8c87077944bsm6767379b3a.2 - gsmtp'),
        { code: 'EAUTH', responseCode: 535, command: 'AUTH PLAIN', response: '535-5.7.8 Username and Password not accepted. For more information, go to 535 5.7.8  https://support.google.com/mail/?p=BadCredentials d2e1a72fcca58-8c87077944bsm6767379b3a.2 - gsmtp' },
    );
    const result = classifySmtpError(err);
    assert.equal(result.kind, 'sender_auth');
    assert.equal(result.message, 'Mail server rejected the username and password (535): 535-5.7.8 Username and Password not accepted.');
});

test('the advice for a refused SMTP login depends on who hosts the mailbox', () => {
    const refused = new SendError('sender_auth', 'Mail server rejected the username and password (535): 535-5.7.8 Username and Password not accepted.');
    const google = smtpAdvice('smtp.gmail.com', refused);
    assert.match(google, /full email address as the username, and an app password/i);
    assert.match(google, /apppasswords/);
    assert.match(smtpAdvice('smtp.office365.com', refused), /Sign in with Microsoft/);
    assert.match(smtpAdvice('mail.example.org', refused), /app password/i);
    // Nothing is added when the problem is something else.
    assert.equal(smtpAdvice('smtp.gmail.com', new SendError('transient', 'Temporary server problem: timeout')), '');
    assert.equal(smtpAdvice('smtp.gmail.com', null), '');
});

test('the sign-in request carries a one-time secret, and only its hash', () => {
    const config = {
        publicOrigin: 'http://localhost:4310',
        google: { clientId: 'g-id', authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tenant: '', scopes: ['https://www.googleapis.com/auth/gmail.send', 'https://www.googleapis.com/auth/userinfo.email'] },
        microsoft: { clientId: 'm-id', tenant: 'common', authBase: 'https://login.microsoftonline.com', scopes: ['https://graph.microsoft.com/Mail.Send', 'offline_access'] },
    };
    const { verifier, challenge } = createProofKey();
    assert.equal(challenge, crypto.createHash('sha256').update(verifier).digest('base64url'), 'the challenge is the hash of the secret');
    assert.notEqual(verifier, challenge);

    const google = new URL(authorizeAddress(config, 'google', { state: 's1', challenge }));
    assert.equal(google.origin + google.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
    assert.equal(google.searchParams.get('redirect_uri'), 'http://localhost:4310/connect/google/callback');
    assert.equal(google.searchParams.get('code_challenge'), challenge);
    assert.equal(google.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(google.searchParams.get('access_type'), 'offline', 'so a lasting sign-in is given');
    assert.equal(google.searchParams.get('state'), 's1');
    assert.equal(google.searchParams.get('code_verifier'), null, 'the secret itself never leaves');

    const microsoft = new URL(authorizeAddress(config, 'microsoft', { state: 's2', challenge }));
    assert.equal(microsoft.pathname, '/common/oauth2/v2.0/authorize');
    assert.equal(microsoft.searchParams.get('redirect_uri'), 'http://localhost:4310/connect/microsoft/callback');
    assert.equal(microsoft.searchParams.get('code_challenge_method'), 'S256');
});

test('a refusal from Google or Microsoft is turned into a reason and what to do about it', () => {
    assert.equal(explainSigninError('google', { error: 'redirect_uri_mismatch' }).kind, 'setup');
    assert.equal(explainSigninError('microsoft', { error: 'invalid_request', error_description: 'AADSTS50011: The redirect URI specified in the request does not match the redirect URIs configured for the application. Trace ID: 1' }).kind, 'setup');
    assert.equal(explainSigninError('google', { error: 'invalid_client' }).kind, 'app');
    assert.equal(explainSigninError('microsoft', { error: 'invalid_client', error_description: 'AADSTS700027: The client assertion failed.' }).kind, 'app');
    assert.equal(explainSigninError('microsoft', { error_description: 'AADSTS65001: The user or administrator has not consented to use the application.' }).kind, 'consent');
    assert.equal(explainSigninError('google', { error: 'invalid_grant' }).kind, 'expired');
    assert.equal(explainSigninError('google', { error: 'access_denied', error_description: 'The user denied the request' }).kind, 'other');
    // Trace ids are dropped, and what is left is short.
    const reason = explainSigninError('microsoft', { error_description: 'AADSTS50020: Account from identity provider is not found. Trace ID: 7ab2 Correlation ID: 9f Timestamp: 2026-11-24T07:00:00Z' }).reason;
    assert.equal(reason, 'Microsoft would not sign in that account. AADSTS50020: Account from identity provider is not found.');
});

test("the sign-in page is read for whether it knows this app's return address", () => {
    assert.deepEqual(readSigninPage('google', '<h2>Error 400: redirect_uri_mismatch</h2>'), { setupNeeded: true, detail: "Google does not have this app's return address yet." });
    assert.deepEqual(readSigninPage('google', '<title>Sign in with Google</title>'), { setupNeeded: false });
    assert.deepEqual(readSigninPage('google', '<p>deleted_client: The OAuth client was deleted.</p>'), { setupNeeded: false, detail: 'Google reports a problem with the app configured in .env.', problem: 'app' });
    assert.equal(readSigninPage('microsoft', 'AADSTS50011: The redirect URI does not match.').setupNeeded, true);
    assert.deepEqual(readSigninPage('microsoft', '<title>Sign in to your account</title>'), { setupNeeded: false });
    assert.equal(readSigninPage('microsoft', 'AADSTS700016: Application not found.').setupNeeded, false);
});

test('the permissions a sign-in really granted are read from both providers\' spellings', () => {
    assert.equal(hasGrantedScope('openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.send', 'https://www.googleapis.com/auth/gmail.send'), true);
    assert.equal(hasGrantedScope('openid https://www.googleapis.com/auth/userinfo.email', 'https://www.googleapis.com/auth/gmail.send'), false);
    assert.equal(hasGrantedScope('Mail.Send User.Read', 'Mail.Send'), true);
    assert.equal(hasGrantedScope('https://graph.microsoft.com/Mail.Send https://graph.microsoft.com/User.Read', 'Mail.Send'), true);
    assert.equal(hasGrantedScope('https://graph.microsoft.com/Mail.Send.Shared', 'Mail.Send'), false, 'Shared is a different permission');
    assert.equal(hasGrantedScope('', 'Mail.Send'), false);
    assert.equal(hasGrantedScope(undefined, 'Mail.Send'), false);
});

test('a Gmail token that was never allowed to send is refused with the reason', async () => {
    const answerWith = (scope) => async () => ({ ok: true, json: async () => ({ access_token: 'at', scope }) });
    const google = { clientId: 'id', clientSecret: 'secret', tokenUrl: 'https://tokens.example/token' };
    await assert.rejects(
        refreshGoogleToken(google, 'grt', answerWith('openid https://www.googleapis.com/auth/userinfo.email')),
        (err) => err instanceof SendError && err.kind === 'sender_auth' && /Send email on your behalf/.test(err.message),
    );
    const fine = await refreshGoogleToken(google, 'grt', answerWith('openid https://www.googleapis.com/auth/gmail.send'));
    assert.equal(fine.accessToken, 'at');
});

test('tracking only points at an address the public can reach', () => {
    assert.equal(trackingWorks('https://email.example.com'), true);
    assert.equal(trackingWorks('http://203.0.113.7:4310'), true);
    assert.equal(trackingWorks('http://localhost:4310'), false, 'a local address would put dead links in people\u2019s email');
    assert.equal(trackingWorks('http://127.0.0.1:4310'), false);
    assert.equal(trackingWorks('ftp://example.com'), false);
    assert.equal(trackingWorks(''), false);
    assert.equal(trackingWorks('not a url'), false);
});

test('counted addresses carry the recipient, and what was clicked comes back out', () => {
    const target = 'https://courses.example.com/catalog?topic=dark-web&level=intro';
    const address = clickUrl('https://email.example.com', 'tok-1', target);
    assert.equal(address, `https://email.example.com/c/tok-1?u=${Buffer.from(target).toString('base64url')}`);
    assert.equal(decodeTarget(new URL(address).searchParams.get('u')), target);
    assert.equal(decodeTarget(Buffer.from('javascript:alert(1)', 'utf8').toString('base64url')), null, 'only pages may be led to');
    assert.equal(decodeTarget('!!!not base64url!!!'), null);
    assert.equal(decodeTarget(''), null);
});

test('the counting image and links are put into the email, and only once', () => {
    const origin = 'https://email.example.com';
    const token = '0d7f1a64-90d1-4a43-9e4f-111111111111';
    const html = [
        '<html><body>',
        '<p>Dear Ana,</p>',
        '<a href="https://courses.example.com/a?x=1&amp;y=2">Courses</a>',
        "<a href='https://courses.example.com/b'>More</a>",
        '<a href="mailto:reply@example.com">Write</a>',
        '<a href="tel:+15551234">Call</a>',
        '<a href="#top">Top</a>',
        '<a href="/relative/path">Relative</a>',
        '</body></html>',
    ].join('');
    const tracked = addTracking(html, { origin, token });

    // Every page link now leads through the app, with its "&" as the real character.
    assert.match(tracked, new RegExp(`href="https://email\\.example\\.com/c/${token}\\?u=[A-Za-z0-9_-]+"`));
    assert.ok(tracked.includes('u=' + Buffer.from('https://courses.example.com/a?x=1&y=2', 'utf8').toString('base64url')));
    assert.ok(!/courses\.example\.com\/a\?x=1&amp;y=2/.test(tracked), 'the direct page link is gone');

    // Everything that is not a page link stays exactly as it was.
    assert.match(tracked, /href="mailto:reply@example\.com"/);
    assert.match(tracked, /href="tel:\+15551234"/);
    assert.match(tracked, /href="#top"/);
    assert.match(tracked, /href="\/relative\/path"/);

    // The counting image sits at the end of the body.
    assert.match(tracked, new RegExp(`<img src="${origin}/t/${token}\\.gif"[^>]*/></body></html>$`, 'i'));

    // Doing it twice does not count one email twice, and does not wrap a link twice.
    const twice = addTracking(tracked, { origin, token });
    assert.equal(twice.match(new RegExp(`${origin}/t/${token}\\.gif`, 'g')).length, 1);
    assert.equal(twice.match(new RegExp(`${origin}/c/${token}\\?u=`, 'g')).length, 2, 'the two page links, each wrapped once');
});

// ── mail server check ─────────────────────────────────────────────────────

const resolver = (answers) => {
    const calls = [];
    return {
        calls,
        resolveMx: async (domain) => {
            calls.push(domain);
            const answer = answers[domain];
            if (!answer) throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
            if (answer === 'timeout') throw Object.assign(new Error('timed out'), { code: 'TIMEOUT' });
            return answer;
        },
    };
};

test('a domain with a mail server passes and is remembered', async () => {
    const dns = resolver({ 'school.k12.ma.us': [{ exchange: 'mx.school.k12.ma.us', priority: 10 }] });
    const mx = createMxChecker({ resolveMx: dns.resolveMx, sleep: async () => {} });
    assert.equal(await mx.check('School.K12.MA.US'), 'ok');
    assert.equal(await mx.check('school.k12.ma.us'), 'ok');
    assert.equal(dns.calls.length, 1);
});

test('"no mail server" has to be confirmed by a second lookup', async () => {
    const sleeps = [];
    let attempts = 0;
    const mx = createMxChecker({
        resolveMx: async () => {
            attempts += 1;
            throw Object.assign(new Error('not found'), { code: attempts === 1 ? 'ENOTFOUND' : 'SERVFAIL' });
        },
        sleep: async (ms) => sleeps.push(ms),
    });
    assert.equal(await mx.check('closed.example'), 'unknown', 'the second lookup did not confirm it, so the email is sent');
    assert.equal(attempts, 2);
    assert.deepEqual(sleeps, [1500]);
});

test('"no mail server" is only reported when two lookups in a row agree', async () => {
    const dns = resolver({ 'gone.example': null, 'other.example': 'timeout' });
    const mx = createMxChecker({ resolveMx: dns.resolveMx, timeoutMs: 20, sleep: async () => {} });
    assert.equal(await mx.check('gone.example'), 'no-mx');
    assert.deepEqual(dns.calls, ['gone.example', 'gone.example']);
    assert.equal(await mx.check('other.example'), 'unknown');
});

test('a resolver that times out is not taken as proof of anything', async () => {
    const dns = resolver({ 'slow.example': 'timeout' });
    const mx = createMxChecker({ resolveMx: dns.resolveMx, timeoutMs: 20, sleep: async () => {} });
    assert.equal(await mx.check('slow.example'), 'unknown');
});

// ── stored credentials ────────────────────────────────────────────────────

test('stored credentials can only be read back with the same key file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'em-vault-'));
    try {
        const vault = createVault(dir);
        const token = vault.encrypt({ refresh_token: 'secret-token' });
        assert.notEqual(token, 'secret-token');
        assert.equal(vault.decrypt(token).refresh_token, 'secret-token');
        assert.equal(vault.decrypt(null), null);
        assert.equal(fs.statSync(path.join(dir, 'secret.key')).mode & 0o777, 0o600, 'the key file is readable by its owner only');
        assert.equal(createVault(dir).decrypt(token).refresh_token, 'secret-token', 'the key survives a restart');
        assert.equal(vault.hash('a'), vault.hash('a'));
        assert.notEqual(vault.hash('a'), vault.hash('b'));

        fs.writeFileSync(path.join(dir, 'secret.key'), '00'.repeat(32));
        const other = createVault(dir);
        assert.throws(() => other.decrypt(token), /cannot be read with data\/secret.key/, 'another key cannot decrypt it');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// ── statistics ────────────────────────────────────────────────────────────

test('every statistics view supplies exactly the parameters its query asks for', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const filters = [
        {},
        { from: '2026-12-01' },
        { from: '2026-12-01', to: '2026-12-06' },
        { group: 'Pages 1–3' },
        { group: null },
        { template: id },
        { template: null },
        { ids: [id] },
        { from: '2026-12-01', to: '2026-12-06', group: 'Pages 1–3', template: id },
    ];
    for (const by of ['total', ...Object.keys(VIEWS)]) {
        for (const filter of filters) {
            const { sql, params } = statsQuery({ by, filter: { timeZone: 'Asia/Kolkata', ...filter } });
            const used = [...new Set([...sql.matchAll(/\$(\d+)/g)].map((match) => Number(match[1])))];
            assert.deepEqual(used, params.map((_, index) => index + 1), `${by} ${JSON.stringify(filter)}`);
        }
    }
    assert.throws(() => statsQuery({ by: 'nonsense', filter: { timeZone: 'Asia/Kolkata' } }), /Unknown statistics view/);
});

test('a person’s place gives its clock, and nothing is guessed', () => {
    assert.equal(zoneFor('ma'), 'America/New_York');
    assert.equal(zoneFor(' TX '), 'America/Chicago');
    assert.equal(zoneFor('CA'), 'America/Los_Angeles');
    assert.equal(zoneFor('IN'), 'America/Indiana/Indianapolis');
    assert.equal(zoneFor('AZ'), 'America/Phoenix', 'Arizona does not change its clocks');
    assert.equal(zoneFor(''), null);
    assert.equal(zoneFor('XL'), null, 'a place that is not known is not given a clock');
    // Every state is covered.
    const states = 'AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ');
    assert.equal(states.length, 50);
    for (const state of states) assert.ok(US_STATE_ZONES[state], state);
});

test('what a round and a repeat are called, and how an hour is written', () => {
    assert.deepEqual([1, 2, 3, 4, 11, 21, 112].map(ordinal), ['1st', '2nd', '3rd', '4th', '11th', '21st', '112th']);
    assert.equal(roundLabel(1), '1st mailing to the group');
    assert.equal(roundLabel(2), '2nd mailing to the group');
    assert.equal(roundLabel(4), 'Fourth mailing or later');
    assert.equal(timesLabel(1), 'First email to the person');
    assert.equal(timesLabel(2), 'Second email');
    assert.equal(timesLabel(4), 'Fourth email or later');
    assert.deepEqual([0, 9, 12, 23].map(hourLabel), ['12 am – 1 am', '9 am – 10 am', '12 pm – 1 pm', '11 pm – 12 am']);
});

test('rows come out as text a spreadsheet can read', () => {
    const csv = toCsv(
        [
            { label: 'Name', value: (row) => row.name },
            { label: 'Sent', value: 'sent' },
            { label: 'Rate', value: (row) => `${row.rate}%` },
        ],
        [
            { name: 'Plain', sent: 12, rate: 9.5 },
            { name: 'With "quotes", commas\nand lines', sent: 3, rate: 0 },
        ],
    );
    assert.equal(csv, 'Name,Sent,Rate\r\nPlain,12,9.5%\r\n"With ""quotes"", commas\nand lines",3,0%');
});

test('a day has to be a real one, not just look like one', () => {
    assert.equal(isDay('2026-12-06'), true);
    assert.equal(isDay('2024-02-29'), true, 'a leap day in a leap year');
    for (const text of ['2026-13-40', '2026-02-30', '2026-02-29', 'yesterday', '2026-1-3', '', '2026-12-06T00:00:00Z']) {
        assert.equal(isDay(text), false, text);
    }
});
