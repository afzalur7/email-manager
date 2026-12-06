import { useEffect, useMemo, useRef, useState } from 'react';
import { Eye, MailCheck, Play, Save, Send, Users } from 'lucide-react';
import { api } from '../lib/api.js';
import { useAction, useAsync, useFetch } from '../lib/hooks.js';
import { fmt, fmtDelayRange, fmtDuration } from '../lib/format.js';
import { Link, useRouter } from '../lib/router.jsx';
import { useSelection } from '../lib/selection.jsx';
import { Badge, Button, EmptyState, Field, Modal, Notice, Spinner, Toggle, buttonClass, useToast } from '../lib/ui.jsx';
import EmailEditor from '../components/EmailEditor.jsx';
import MergeTagMenu from '../components/MergeTagMenu.jsx';
import SenderPicker, { isUsable } from '../components/SenderPicker.jsx';
import { providerLabel } from '../components/ProviderIcon.jsx';

const hasText = (html) => String(html || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').trim().length > 0;

const DELAY_PRESETS = [
    [30, 60],
    [45, 90],
    [60, 120],
    [120, 180],
];

const NOUN = { candidates: 'candidate', contacts: 'contact', schools: 'school' };
/** A stable stand-in for "nothing loaded yet", so lists do not look new on every render. */
const NO_ROWS = [];

export default function Compose({ audience }) {
    const selection = useSelection();
    const { navigate } = useRouter();
    const toast = useToast();
    const editorRef = useRef(null);

    // ── the message ────────────────────────────────────────────────────
    const templates = useFetch('/api/templates', undefined, []).data?.rows ?? NO_ROWS;
    const [templateId, setTemplateId] = useState('');
    const [subject, setSubject] = useState('');
    const [body, setBody] = useState('');

    const applyTemplate = (id) => {
        const template = templates.find((item) => item.id === id);
        if (!template) return;
        setSubject(template.subject);
        setBody(template.body);
        setTemplateId(id);
    };
    // A template stays named once its text is edited: the statistics count an
    // email under the template it started from. "My own message" lets go of it.
    const template = templates.find((item) => item.id === templateId);
    const changedFromTemplate = Boolean(template && (subject !== template.subject || body !== template.body));

    // ── who receives it ────────────────────────────────────────────────
    const [skipBlocked, setSkipBlocked] = useState(true);
    const [skipRecent, setSkipRecent] = useState(false);
    const [recentDays, setRecentDays] = useState(30);
    const selectionKey = `${selection.counts.candidates}|${selection.counts.contacts}|${selection.counts.schools}`;
    const days = Math.min(Math.max(Number(recentDays) || 0, 1), 365);
    const review = useAsync(
        () => api.post('/api/people/resolve', { selection: selection.payload(), skipSuppressed: skipBlocked, skipEmailedDays: skipRecent ? days : 0 }),
        [selectionKey, skipBlocked, skipRecent, days],
    );
    const summary = review.data?.summary;
    const recipientCount = summary?.recipients ?? 0;

    // ── who sends it ───────────────────────────────────────────────────
    const senders = useFetch('/api/senders', undefined, []).data?.rows ?? NO_ROWS;
    const [senderIds, setSenderIds] = useState([]);
    const chosen = senderIds.map((id) => senders.find((sender) => sender.id === id)).filter(Boolean);
    const firstInbox = chosen[0]?.email;

    // ── how it is paced ────────────────────────────────────────────────
    const [minDelay, setMinDelay] = useState(30);
    const [maxDelay, setMaxDelay] = useState(60);
    const [checkMx, setCheckMx] = useState(true);
    const [name, setName] = useState('');
    // The people this goes to, as a name of their own: campaigns with the same group are combined in the statistics.
    const [group, setGroup] = useState('');
    const groups = useFetch('/api/campaigns/groups', undefined, []).data?.rows ?? NO_ROWS;

    const minOk = Number.isInteger(minDelay) && minDelay >= 5;
    const maxOk = Number.isInteger(maxDelay) && maxDelay >= minDelay;
    const problem = useMemo(() => {
        if (selection.total === 0) return 'Pick people to email first.';
        if (review.error) return 'The selection could not be checked. Try again in step 1.';
        if (!summary) return 'Working out who can be emailed…';
        if (recipientCount === 0) return 'None of the selected people can be emailed. Check what was left out below.';
        if (senderIds.length === 0) return 'Pick at least one sender inbox.';
        if (!subject.trim()) return 'The subject line is empty.';
        if (!hasText(body)) return 'The message is empty.';
        if (!minOk) return 'The shortest pause must be at least 5 seconds.';
        if (!maxOk) return 'The longest pause must be at least as long as the shortest.';
        return null;
    }, [selection.total, review.error, summary, recipientCount, senderIds.length, subject, body, minOk, maxOk]);

    const secondsPerEmail = (Math.min(minDelay, maxDelay || minDelay) + Math.max(maxDelay || minDelay, minDelay)) / 2;
    const estimateSeconds = recipientCount * secondsPerEmail;

    // ── preview and test ───────────────────────────────────────────────
    const [previewOpen, setPreviewOpen] = useState(false);
    const firstRecipient = review.data?.sample?.[0];
    const preview = useAsync(
        () =>
            api.post('/api/preview', {
                subject,
                body,
                senderId: senderIds[0] || null,
                sample: firstRecipient ? { entityType: firstRecipient.entity_type, entityId: firstRecipient.entity_id } : null,
            }),
        [previewOpen, subject, body, senderIds[0], firstRecipient?.entity_id],
        { enabled: previewOpen },
    );

    const [testOpen, setTestOpen] = useState(false);
    const [testTo, setTestTo] = useState('');
    useEffect(() => {
        if (testOpen) setTestTo(firstInbox || '');
    }, [testOpen, firstInbox]);
    const { busy: sendingTest, run: runTest } = useAction();
    const sendTest = () =>
        runTest(async () => {
            try {
                const result = await api.post('/api/test-email', {
                    to: testTo,
                    senderId: senderIds[0],
                    subject,
                    body,
                    sample: firstRecipient ? { entityType: firstRecipient.entity_type, entityId: firstRecipient.entity_id } : null,
                });
                toast.success(result.message);
                setTestOpen(false);
            } catch (err) {
                toast.error(err.message);
            }
        });

    // ── start ──────────────────────────────────────────────────────────
    const [confirmOpen, setConfirmOpen] = useState(false);
    const { busy: starting, run: runStart } = useAction();
    const submit = (startNow) =>
        runStart(async () => {
            try {
                const result = await api.post('/api/campaigns', {
                    name,
                    group: group.trim(),
                    templateId,
                    subject,
                    body,
                    senderIds,
                    selection: selection.payload(),
                    minDelaySec: minDelay,
                    maxDelaySec: maxDelay,
                    checkMx,
                    skipSuppressed: skipBlocked,
                    skipEmailedDays: skipRecent ? days : null,
                    startNow,
                });
                selection.clear();
                toast.success(startNow ? 'The campaign has started.' : 'Saved as a draft.');
                navigate(`/campaigns/${result.campaign.id}`);
            } catch (err) {
                toast.error(err.message, { sticky: true });
                setConfirmOpen(false);
                review.reload();
            }
        });

    const unavailableSenders = chosen.filter((sender) => !isUsable(sender));

    return (
        <div className="animate-fade-in">
            <header>
                <h1 className="text-xl font-semibold text-slate-900">Compose email</h1>
                <p className="mt-0.5 text-sm text-slate-500">One email at a time, each from the next inbox in turn, with a random pause between emails.</p>
            </header>

            {/* ── 1. Recipients ─────────────────────────────────────────── */}
            <section className="card mt-5">
                <header className="flex items-center gap-3 border-b border-slate-100 px-6 py-4">
                    <span className="step-number">1</span>
                    <div className="flex-1">
                        <h2 className="text-[15px] font-semibold text-slate-900">Who receives it</h2>
                        <p className="text-sm text-slate-500">The people you picked, minus anyone who cannot or should not be emailed.</p>
                    </div>
                    <Link to="/people" className="link text-sm">
                        Change selection
                    </Link>
                </header>
                <div className="px-6 py-5">
                    {selection.total === 0 ? (
                        <EmptyState
                            icon={Users}
                            title="Nobody is selected yet"
                            text="Go to People, tick the candidates, contacts and schools to email, then come back here."
                            action={
                                <Link to="/people" className="link text-sm">
                                    Choose people →
                                </Link>
                            }
                        />
                    ) : review.error ? (
                        <Notice tone="danger" title="The selection could not be checked" action={<Button size="sm" variant="secondary" onClick={review.reload}>Try again</Button>}>
                            {review.error.message}
                        </Notice>
                    ) : !summary ? (
                        <Spinner label="Working out who can be emailed…" />
                    ) : (
                        <>
                            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                                <span className="text-3xl font-semibold tabular-nums text-slate-900">{fmt(recipientCount)}</span>
                                <span className="text-slate-600">{recipientCount === 1 ? 'person will receive this email' : 'people will receive this email'}</span>
                            </div>

                            <div className="mt-2 flex flex-wrap gap-1.5">
                                {['candidates', 'contacts', 'schools']
                                    .filter((type) => summary.selected[type] > 0)
                                    .map((type) => (
                                        <Badge key={type} tone="slate">
                                            {fmt(summary.selected[type])} {NOUN[type]}
                                            {summary.selected[type] === 1 ? '' : 's'}
                                        </Badge>
                                    ))}
                                {summary.selected.schools > 0 && (
                                    <Badge tone="sky">their {fmt(summary.schoolContactsFound)} contacts</Badge>
                                )}
                            </div>

                            <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3 border-t border-slate-100 pt-4">
                                <Toggle checked={skipBlocked} onChange={setSkipBlocked} label="Leave out blocked addresses" />
                                <div className="flex items-center gap-3">
                                    <Toggle checked={skipRecent} onChange={setSkipRecent} label="Leave out anyone this app emailed in the last" />
                                    <input
                                        type="number"
                                        min={1}
                                        max={365}
                                        value={recentDays}
                                        onChange={(event) => setRecentDays(Number(event.target.value))}
                                        disabled={!skipRecent}
                                        className="input !w-20 !px-2 text-center"
                                        aria-label="Days"
                                    />
                                    <span className="text-sm text-slate-700">days</span>
                                </div>
                            </div>

                            {(() => {
                                const leftOut = [
                                    ['duplicate', summary.duplicate, 'the same address picked twice'],
                                    ['invalid', summary.invalid, 'unreadable address'],
                                    ['suppressed', summary.suppressed, 'on the blocked list'],
                                    ['recentlyEmailed', summary.recentlyEmailed, `emailed in the last ${days} days`],
                                ].filter(([, count]) => count > 0);
                                if (!leftOut.length) return null;
                                return (
                                    <p className="mt-3 text-sm text-slate-500">
                                        Left out:{' '}
                                        {leftOut.map(([key, count, reason]) => (
                                            <span key={key} className="mr-3 whitespace-nowrap text-slate-700">
                                                <span className="font-semibold">{fmt(count)}</span> {reason}
                                            </span>
                                        ))}
                                    </p>
                                );
                            })()}

                            {recipientCount === 0 && (
                                <div className="mt-4">
                                    <Notice tone="warning" title="There is nobody to email">
                                        Everything selected was left out. Untick an option above, or go back and pick other people.
                                    </Notice>
                                </div>
                            )}

                            {review.data.sample.length > 0 && (
                                <details className="mt-4">
                                    <summary className="cursor-pointer text-sm font-medium text-indigo-600 hover:text-indigo-700">Show the first {review.data.sample.length}</summary>
                                    <ul className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-200 text-sm">
                                        {review.data.sample.map((person) => (
                                            <li key={`${person.entity_type}-${person.entity_id}`} className="flex items-center gap-3 px-3.5 py-2">
                                                <span className="w-44 shrink-0 truncate font-medium text-slate-800">{person.name || <span className="text-slate-400">Unnamed</span>}</span>
                                                <span className="min-w-0 flex-1 truncate font-mono text-xs text-slate-500">{person.email}</span>
                                                <span className="hidden shrink-0 text-xs text-slate-500 sm:block">{person.school_name || person.entity_type}</span>
                                            </li>
                                        ))}
                                    </ul>
                                </details>
                            )}
                        </>
                    )}
                </div>
            </section>

            {/* ── 2. Senders ────────────────────────────────────────────── */}
            <section className="card mt-5">
                <header className="flex items-center gap-3 border-b border-slate-100 px-6 py-4">
                    <span className="step-number">2</span>
                    <div className="flex-1">
                        <h2 className="text-[15px] font-semibold text-slate-900">Which inboxes send it</h2>
                        <p className="text-sm text-slate-500">Pick one inbox or several. Email 1 goes from inbox 1, email 2 from inbox 2, and so on, then back to inbox 1.</p>
                    </div>
                    <Link to="/senders" className="link text-sm">
                        Manage inboxes
                    </Link>
                </header>
                <div className="px-6 py-5">
                    {senders.length === 0 ? (
                        <EmptyState
                            icon={Send}
                            title="No sender inbox yet"
                            text="Sign in to your Gmail and Outlook inboxes, or add an SMTP inbox, on the Senders page."
                            action={
                                <Link to="/senders" className="link text-sm">
                                    Go to Senders →
                                </Link>
                            }
                        />
                    ) : (
                        <>
                            <SenderPicker senders={senders} selectedIds={senderIds} onChange={setSenderIds} emailCount={recipientCount} />
                            {unavailableSenders.length > 0 && (
                                <div className="mt-3">
                                    <Notice tone="warning">
                                        {unavailableSenders.map((sender) => sender.email).join(', ')} {unavailableSenders.length === 1 ? 'is' : 'are'} switched off or in error, so{' '}
                                        {unavailableSenders.length === 1 ? 'it' : 'they'} will not send. Fix {unavailableSenders.length === 1 ? 'it' : 'them'} on the Senders page or untick{' '}
                                        {unavailableSenders.length === 1 ? 'it' : 'them'}.
                                    </Notice>
                                </div>
                            )}
                        </>
                    )}
                </div>
            </section>

            {/* ── 3. Message ────────────────────────────────────────────── */}
            <section className="card mt-5">
                <header className="flex items-center gap-3 border-b border-slate-100 px-6 py-4">
                    <span className="step-number">3</span>
                    <div className="flex-1">
                        <h2 className="text-[15px] font-semibold text-slate-900">The email</h2>
                        <p className="text-sm text-slate-500">Start from a template or write your own. Tags such as first name are filled in for each person.</p>
                    </div>
                </header>
                <div className="space-y-4 px-6 py-5">
                    <Field
                        label="Template"
                        hint={
                            templateId
                                ? changedFromTemplate
                                    ? 'Changed by you. The statistics still count this email under this template.'
                                    : 'The statistics count this email under this template, changed or not.'
                                : 'Pick one to start from its text, or write your own below.'
                        }
                    >
                        <div className="flex gap-2">
                            <select
                                className="select"
                                value={templateId}
                                onChange={(event) => (event.target.value ? applyTemplate(event.target.value) : setTemplateId(''))}
                            >
                                <option value="">My own message</option>
                                {templates.map((template) => (
                                    <option key={template.id} value={template.id}>
                                        {template.name}
                                    </option>
                                ))}
                            </select>
                            <button
                                type="button"
                                onClick={() => setPreviewOpen(true)}
                                className={buttonClass({ variant: 'secondary', size: 'md', className: 'shrink-0 font-semibold !text-indigo-600 hover:!text-indigo-700' })}
                                disabled={!hasText(body)}
                            >
                                <Eye className="h-4 w-4" />
                                Preview
                            </button>
                        </div>
                    </Field>

                    <Field label="Subject">
                        <input className="input" value={subject} onChange={(event) => setSubject(event.target.value)} placeholder="What is this email about?" />
                    </Field>

                    <div>
                        <div className="mb-1.5 flex items-center justify-between">
                            <span className="label !mb-0">Message</span>
                            <MergeTagMenu audience={audience} onPick={(tag) => editorRef.current?.insert(tag)} />
                        </div>
                        <EmailEditor value={body} onChange={setBody} editorRef={editorRef} />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <p className="text-xs text-slate-500">“Person” tags like first name work for candidates and contacts alike.</p>
                        <Button variant="secondary" size="sm" icon={MailCheck} onClick={() => setTestOpen(true)} disabled={!senderIds.length || !hasText(body)}>
                            Send a test email
                        </Button>
                    </div>
                </div>
            </section>

            {/* ── 4. Pacing ─────────────────────────────────────────────── */}
            <section className="card mt-5">
                <header className="flex items-center gap-3 border-b border-slate-100 px-6 py-4">
                    <span className="step-number">4</span>
                    <div className="flex-1">
                        <h2 className="text-[15px] font-semibold text-slate-900">Pause between emails</h2>
                        <p className="text-sm text-slate-500">After every email the campaign waits a random time inside this range before the next one.</p>
                    </div>
                </header>
                <div className="space-y-4 px-6 py-5">
                    <div className="flex flex-wrap items-end gap-3">
                        <Field label="Shortest pause (seconds)" className="w-36" error={minOk ? undefined : 'At least 5 seconds.'}>
                            <input type="number" min={5} max={14400} className="input" value={minDelay} onChange={(event) => setMinDelay(Number(event.target.value))} />
                        </Field>
                        <Field label="Longest pause (seconds)" className="w-36" error={maxOk ? undefined : 'Must be at least the shortest pause.'}>
                            <input type="number" min={5} max={14400} className="input" value={maxDelay} onChange={(event) => setMaxDelay(Number(event.target.value))} />
                        </Field>
                        <div className="flex flex-wrap gap-1.5 pb-2.5">
                            {DELAY_PRESETS.map(([min, max]) => (
                                <button
                                    key={`${min}-${max}`}
                                    type="button"
                                    onClick={() => {
                                        setMinDelay(min);
                                        setMaxDelay(max);
                                    }}
                                    className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                                        minDelay === min && maxDelay === max ? 'border-indigo-300 bg-indigo-50 text-indigo-700' : 'border-slate-300 text-slate-600 hover:bg-slate-50'
                                    }`}
                                >
                                    {fmtDelayRange(min, max)}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="flex flex-wrap gap-x-8 gap-y-3 border-t border-slate-100 pt-4">
                        <Toggle
                            checked={checkMx}
                            onChange={setCheckMx}
                            label={
                                <span>
                                    Skip addresses whose domain has no mail server <span className="text-slate-400">(recommended)</span>
                                </span>
                            }
                        />
                    </div>

                    <div className="flex flex-wrap gap-x-4 gap-y-3">
                        <Field label="Campaign name" hint="Optional. The subject line is used if left empty." className="min-w-[300px] max-w-xl flex-1">
                            <input className="input" value={name} onChange={(event) => setName(event.target.value)} placeholder="For example: SPED teachers, Massachusetts" />
                        </Field>
                        <Field
                            label="Group"
                            hint="Optional. A name for the people you are emailing. Campaigns with the same group are combined in the statistics."
                            className="min-w-[300px] max-w-xl flex-1"
                        >
                            <input
                                className="input"
                                list="known-groups"
                                value={group}
                                maxLength={60}
                                onChange={(event) => setGroup(event.target.value)}
                                placeholder="For example: Pages 1–3"
                            />
                            <datalist id="known-groups">
                                {groups.map((row) => (
                                    <option key={row.name} value={row.name} />
                                ))}
                            </datalist>
                        </Field>
                    </div>
                </div>
            </section>

            {/* ── the bar that starts it ────────────────────────────────── */}
            <div className="fixed inset-x-0 bottom-0 z-40 px-5 pb-5 pl-64">
                <div className="mx-auto flex max-w-4xl flex-wrap items-center gap-3 rounded-2xl bg-slate-900 py-3 pl-5 pr-3 text-white shadow-pop">
                    <div className="min-w-0 flex-1 text-sm">
                        {problem ? (
                            <span className="text-amber-300">{problem}</span>
                        ) : (
                            <>
                                <span className="font-semibold">
                                    {fmt(recipientCount)} emails · {senderIds.length} {senderIds.length === 1 ? 'inbox' : 'inboxes'} · {fmtDelayRange(minDelay, maxDelay)} apart
                                </span>
                                <span className="text-slate-300"> · roughly {fmtDuration(estimateSeconds)} in all</span>
                            </>
                        )}
                    </div>
                    <Button variant="secondary" icon={Save} onClick={() => submit(false)} loading={starting} disabled={!!problem}>
                        Save as draft
                    </Button>
                    <Button icon={Play} onClick={() => setConfirmOpen(true)} disabled={!!problem}>
                        Start campaign
                    </Button>
                </div>
            </div>

            {/* ── dialogs ───────────────────────────────────────────────── */}
            <Modal
                open={previewOpen}
                onClose={() => setPreviewOpen(false)}
                title="Preview"
                description={firstRecipient ? `Shown for ${firstRecipient.name || 'the first recipient'} (${firstRecipient.email}), sent from ${firstInbox || 'a sample sender'}.` : 'Shown with sample data.'}
                size="max-w-3xl"
                footer={<Button variant="secondary" onClick={() => setPreviewOpen(false)}>Close</Button>}
            >
                {preview.loading && !preview.data ? (
                    <Spinner />
                ) : preview.error ? (
                    <Notice tone="danger">{preview.error.message}</Notice>
                ) : preview.data ? (
                    <>
                        <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                            <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Subject</div>
                            <div className="mt-0.5 text-sm font-medium text-slate-900">{preview.data.subject || <span className="text-slate-400">No subject</span>}</div>
                        </div>
                        {preview.data.unresolved.length > 0 && (
                            <div className="mt-3">
                                <Notice tone="info" title="This record has no value for some tags, so they came out empty">
                                    {preview.data.unresolved.map((tag) => (
                                        <code key={tag} className="mr-2 font-mono text-xs">
                                            {`{{${tag}}}`}
                                        </code>
                                    ))}
                                    <div className="mt-1 text-sky-800/80">Other records may have them. Check a few before starting a large campaign.</div>
                                </Notice>
                            </div>
                        )}
                        <iframe title="Email preview" srcDoc={preview.data.html} sandbox="" className="mt-3 h-[65vh] w-full rounded-xl border border-slate-200 bg-white" />
                    </>
                ) : null}
            </Modal>

            <Modal
                open={testOpen}
                onClose={() => setTestOpen(false)}
                title="Send a test email"
                description="The real email, with the first recipient's details filled in, sent to an address you choose. Read it in your own inbox before starting the campaign."
                footer={
                    <>
                        <Button variant="secondary" onClick={() => setTestOpen(false)} disabled={sendingTest}>
                            Cancel
                        </Button>
                        <Button icon={Send} onClick={sendTest} loading={sendingTest}>
                            Send test
                        </Button>
                    </>
                }
            >
                <div className="space-y-4">
                    <Field label="To">
                        <input className="input" type="email" value={testTo} onChange={(event) => setTestTo(event.target.value)} placeholder="you@example.com" autoFocus />
                    </Field>
                    <div className="text-sm text-slate-600">
                        Sent from <span className="font-medium text-slate-900">{firstInbox}</span>
                        {chosen.length > 1 ? ` (${providerLabel(chosen[0])}). Only this first inbox is used for the test; the campaign rotates through all ${chosen.length}.` : ''}
                        {firstRecipient ? ` Details are filled in for ${firstRecipient.name || firstRecipient.email}.` : ''}
                    </div>
                </div>
            </Modal>

            <Modal
                open={confirmOpen}
                onClose={() => setConfirmOpen(false)}
                title="Start this campaign?"
                size="max-w-lg"
                footer={
                    <>
                        <Button variant="secondary" onClick={() => setConfirmOpen(false)} disabled={starting}>
                            Not yet
                        </Button>
                        <Button icon={Play} onClick={() => submit(true)} loading={starting}>
                            Start sending
                        </Button>
                    </>
                }
            >
                <dl className="divide-y divide-slate-100 text-sm">
                    <Row label="Emails" value={<span className="font-semibold">{fmt(recipientCount)}</span>} />
                    <Row label="Sent from" value={chosen.map((sender, index) => (
                        <div key={sender.id} className="flex items-center gap-2">
                            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-indigo-600 text-[11px] font-bold text-white">{index + 1}</span>
                            {sender.email}
                            <span className="text-xs text-slate-400">{providerLabel(sender)}</span>
                        </div>
                    ))} />
                    <Row label="Pause between emails" value={`${fmtDelayRange(Math.min(minDelay, maxDelay), Math.max(minDelay, maxDelay))}, chosen at random`} />
                    <Row label="Takes about" value={fmtDuration(estimateSeconds)} />
                </dl>
                <div className="mt-4">
                    <Notice tone="info">
                        Keep the app running until the campaign finishes. You can pause it at any time, and it carries on from where it stopped if the app is closed by accident.
                    </Notice>
                </div>
            </Modal>
        </div>
    );
}

function Row({ label, value }) {
    return (
        <div className="grid grid-cols-[150px_1fr] gap-3 py-2.5">
            <dt className="text-slate-500">{label}</dt>
            <dd className="space-y-1.5 text-slate-900">{value}</dd>
        </div>
    );
}
