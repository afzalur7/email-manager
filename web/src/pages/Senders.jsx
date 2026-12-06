import { useEffect, useState } from 'react';
import { CheckCircle2, Inbox, Plus, Server, Trash2 } from 'lucide-react';
import { api } from '../lib/api.js';
import { useAction, useFetch } from '../lib/hooks.js';
import { useRouter, useSearchParams } from '../lib/router.jsx';
import { fmt } from '../lib/format.js';
import { Button, ConfirmDialog, EmptyState, Field, Modal, Notice, Spinner, Toggle, useToast } from '../lib/ui.jsx';
import { ProviderIcon, providerLabel } from '../components/ProviderIcon.jsx';
import { SenderStatusBadge } from '../components/SenderPicker.jsx';
import AddInboxDialog, { SmtpFormDialog } from '../components/AddInbox.jsx';

/** How an inbox got here, in words. */
const origin = (sender) =>
    sender.smtp ? 'username and app password' : sender.provider === 'gmail' ? 'added by signing in with Google' : 'added by signing in with Microsoft';

const NO_ROWS = [];

export default function Senders() {
    const toast = useToast();
    const { navigate } = useRouter();
    const search = useSearchParams();
    const list = useFetch('/api/senders', undefined, [], { pollMs: 30000 });
    const meta = useFetch('/api/meta', undefined, []).data;
    const campaigns = useFetch('/api/campaigns', undefined, []).data;
    const [adding, setAdding] = useState(false);
    const [smtpForm, setSmtpForm] = useState(false);
    const [removing, setRemoving] = useState(null);
    const [confirmRemoveAll, setConfirmRemoveAll] = useState(false);
    const [testing, setTesting] = useState(null);
    const [testingAll, setTestingAll] = useState(false);
    const { busy, run } = useAction();

    const senders = list.data?.rows ?? NO_ROWS;
    const sendingNow = Boolean(campaigns?.rows?.some((row) => row.status === 'sending'));

    // The browser comes back to /senders after signing in to an inbox, with how it went in the address.
    useEffect(() => {
        const connected = search.get('connected');
        const failure = search.get('connectError');
        if (!connected && !failure) return;
        if (connected) {
            toast.success(`${connected} added. It can send now.`);
            list.reload();
        } else {
            const kind = search.get('connectKind');
            toast.error(failure, { sticky: kind === 'setup' || kind === 'app' });
            // These need the one-time fix shown in the add-inbox dialog.
            if (kind === 'setup' || kind === 'app') setAdding(true);
        }
        // Take the message out of the address, so reloading does not repeat it.
        navigate('/senders', { replace: true });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Signing in happens on another site and comes back to this page; a list
    // changed elsewhere is picked up when the page is looked at again.
    useEffect(() => {
        const refresh = () => {
            if (document.visibilityState === 'visible') list.reload();
        };
        document.addEventListener('visibilitychange', refresh);
        return () => document.removeEventListener('visibilitychange', refresh);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const verify = (sender) =>
        run(async () => {
            try {
                const result = await api.post(`/api/senders/${sender.id}/verify`);
                toast[result.ok ? 'success' : 'error'](`${sender.email}: ${result.message}`);
                await list.reload();
            } catch (err) {
                toast.error(`${sender.email}: ${err.message}`);
            }
        });

    const verifyAll = () =>
        run(async () => {
            setTestingAll(true);
            const targets = senders.filter((sender) => sender.status !== 'ok' || !sender.last_verified_at);
            let ok = 0;
            const failed = [];
            try {
                for (const sender of targets) {
                    try {
                        const result = await api.post(`/api/senders/${sender.id}/verify`);
                        if (result.ok) ok += 1;
                        else failed.push(`${sender.email}: ${result.message}`);
                    } catch (err) {
                        failed.push(`${sender.email}: ${err.message}`);
                    }
                }
                toast[failed.length ? 'error' : 'success'](
                    `Checked ${targets.length} ${targets.length === 1 ? 'inbox' : 'inboxes'}: ${ok} can send, ${failed.length} cannot.` +
                        (failed.length ? `\n${failed.slice(0, 4).join('\n')}` : ''),
                    { sticky: failed.length > 0 },
                );
            } finally {
                setTestingAll(false);
                await list.reload();
            }
        });

    const patch = async (sender, change) => {
        try {
            await api.patch(`/api/senders/${sender.id}`, change);
            await list.reload();
        } catch (err) {
            toast.error(err.message);
        }
    };

    const remove = () =>
        run(async () => {
            try {
                await api.del(`/api/senders/${removing.id}`);
                toast.success(`${removing.email} removed.`);
                setRemoving(null);
                await list.reload();
            } catch (err) {
                toast.error(err.message);
            }
        });

    const removeAll = () =>
        run(async () => {
            try {
                const result = await api.post('/api/senders/remove-all');
                toast.success(`${result.deleted} ${result.deleted === 1 ? 'inbox' : 'inboxes'} removed.`);
                setConfirmRemoveAll(false);
                await list.reload();
            } catch (err) {
                toast.error(err.message);
            }
        });

    const sendTest = () =>
        run(async () => {
            try {
                const result = await api.post(`/api/senders/${testing.id}/test`, { to: testing.to });
                toast.success(result.message);
                setTesting(null);
                await list.reload();
            } catch (err) {
                toast.error(err.message);
                await list.reload();
            }
        });

    const needsChecking = senders.filter((sender) => sender.status !== 'ok' || !sender.last_verified_at).length;
    const missingOauth = [meta && !meta.oauth.google && 'Google', meta && !meta.oauth.microsoft && 'Microsoft'].filter(Boolean);

    return (
        <div>
            <header className="flex flex-wrap items-end justify-between gap-3">
                <div>
                    <h1 className="text-xl font-semibold text-slate-900">Senders</h1>
                    <p className="mt-0.5 text-sm text-slate-500">The inboxes campaigns send from. Daily limits reset at midnight {meta?.timezone?.replace('_', ' ') || ''}.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                    {senders.length > 0 && (
                        <>
                            {needsChecking > 0 && (
                                <Button variant="secondary" icon={CheckCircle2} onClick={verifyAll} loading={busy && testingAll}>
                                    Check all {needsChecking}
                                </Button>
                            )}
                            <Button variant="ghost" icon={Trash2} onClick={() => setConfirmRemoveAll(true)} className="!text-rose-600 hover:!bg-rose-50">
                                Remove all
                            </Button>
                        </>
                    )}
                    <Button icon={Plus} onClick={() => setAdding(true)}>
                        Add inbox
                    </Button>
                </div>
            </header>

            {!list.data && list.loading ? (
                <Spinner />
            ) : list.error ? (
                <div className="mt-5">
                    <Notice tone="danger" title="Senders could not be loaded" action={<Button size="sm" variant="secondary" onClick={list.reload}>Try again</Button>}>
                        {list.error.message}
                    </Notice>
                </div>
            ) : (
                <>
                    {missingOauth.length > 0 && (
                        <div className="mt-4">
                            <Notice tone="warning" title={`${missingOauth.join(' and ')} sign-in is not set up in .env`}>
                                Signing in with {missingOauth.join(' or ')} needs this app&rsquo;s own sign-in settings. Fill in{' '}
                                {missingOauth.map((name) => (name === 'Google' ? 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET' : 'MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET')).join(', ')} in the{' '}
                                <code className="font-mono text-xs">.env</code> file, then restart the app. Inboxes added with a username and password work without this.
                            </Notice>
                        </div>
                    )}

                    {senders.length > 0 && (
                        <div className="mt-4 flex flex-wrap gap-3 text-sm text-slate-600">
                            <span>
                                <span className="font-semibold text-slate-900">{fmt(senders.length)}</span> {senders.length === 1 ? 'inbox' : 'inboxes'}
                            </span>
                            <span>
                                <span className="font-semibold text-slate-900">{fmt(senders.filter((sender) => sender.enabled && sender.status !== 'error').length)}</span> ready to use
                            </span>
                        </div>
                    )}

                    {senders.length === 0 ? (
                        <div className="card mt-3">
                            <EmptyState
                                icon={Inbox}
                                title="No inbox yet"
                                text="Add the inboxes your campaigns should send from."
                                action={
                                    <Button icon={Plus} onClick={() => setAdding(true)}>
                                        Add inbox
                                    </Button>
                                }
                            />
                        </div>
                    ) : (
                        <div className="card mt-3 overflow-hidden">
                            <table className="w-full border-collapse">
                                <thead>
                                    <tr className="bg-slate-50/60">
                                        <th className="th w-12">On</th>
                                        <th className="th">Inbox</th>
                                        <th className="th">Name shown to recipients</th>
                                        <th className="th w-48">Daily limit</th>
                                        <th className="th">State</th>
                                        <th className="th text-right">Actions</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {senders.map((sender) => (
                                        <SenderRow
                                            key={sender.id}
                                            sender={sender}
                                            patch={patch}
                                            onVerify={() => verify(sender)}
                                            onTest={() => setTesting({ id: sender.id, email: sender.email, to: sender.email })}
                                            onRemove={() => setRemoving(sender)}
                                            busy={busy}
                                        />
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </>
            )}

            {adding && <AddInboxDialog onClose={() => setAdding(false)} onSmtp={() => setSmtpForm(true)} />}
            {smtpForm && <SmtpFormDialog onClose={() => setSmtpForm(false)} onSaved={list.reload} />}

            <Modal
                open={!!testing}
                onClose={() => setTesting(null)}
                title="Send a test email"
                description="A short email from this inbox, to prove it can send. Sending yourself one is the usual check."
                footer={
                    <>
                        <Button variant="secondary" onClick={() => setTesting(null)} disabled={busy}>
                            Cancel
                        </Button>
                        <Button onClick={sendTest} loading={busy}>
                            Send
                        </Button>
                    </>
                }
            >
                <Field label="To">
                    <input
                        className="input"
                        type="email"
                        value={testing?.to ?? ''}
                        onChange={(event) => setTesting((current) => current && { ...current, to: event.target.value })}
                        autoFocus
                    />
                </Field>
            </Modal>

            <ConfirmDialog
                open={!!removing}
                onClose={() => setRemoving(null)}
                onConfirm={remove}
                title={`Remove ${removing?.email}?`}
                confirmLabel="Remove inbox"
                danger
                busy={busy}
            >
                To use it again you would add it once more. Campaigns already sent keep their reports.
            </ConfirmDialog>

            <ConfirmDialog
                open={confirmRemoveAll}
                onClose={() => setConfirmRemoveAll(false)}
                onConfirm={removeAll}
                title={`Remove all ${fmt(senders.length)} ${senders.length === 1 ? 'inbox' : 'inboxes'}?`}
                confirmLabel="Remove all"
                danger
                busy={busy}
            >
                {sendingNow && <p className="mb-2 font-medium text-rose-700">A campaign is sending right now. It will stop when its inboxes are removed.</p>}
                <p>To use any of them again you would add each one once more. Campaigns already sent keep their reports.</p>
            </ConfirmDialog>
        </div>
    );
}

function SenderRow({ sender, patch, onVerify, onTest, onRemove, busy }) {
    const [editingLimit, setEditingLimit] = useState(false);
    const [limit, setLimit] = useState(sender.daily_limit);
    const [editingName, setEditingName] = useState(false);
    const [name, setName] = useState(sender.from_name || '');

    const commitLimit = () => {
        setEditingLimit(false);
        if (Number(limit) !== sender.daily_limit) patch(sender, { daily_limit: Number(limit) });
    };
    const commitName = () => {
        setEditingName(false);
        if (name.trim() !== (sender.from_name || '')) patch(sender, { from_name: name.trim() });
    };

    const used = Math.min(100, (sender.sent_today / sender.daily_limit) * 100);
    return (
        <tr className="border-t border-slate-100 hover:bg-slate-50">
            <td className="td py-3">
                <Toggle checked={sender.enabled} onChange={(value) => patch(sender, { enabled: value })} label={<span className="sr-only">Use this inbox</span>} />
            </td>
            <td className="td">
                <div className="flex items-center gap-2 font-medium text-slate-900">
                    <ProviderIcon provider={sender.provider} />
                    {sender.email}
                </div>
                <div className="text-xs text-slate-500">
                    {providerLabel(sender)} · {origin(sender)}
                </div>
            </td>
            <td className="td">
                {editingName ? (
                    <input
                        className="input !w-52 !py-1.5"
                        value={name}
                        autoFocus
                        onChange={(event) => setName(event.target.value)}
                        onBlur={commitName}
                        onKeyDown={(event) => event.key === 'Enter' && commitName()}
                        aria-label="Name shown to recipients"
                    />
                ) : (
                    <button type="button" onClick={() => setEditingName(true)} className={`text-left ${sender.from_name ? 'text-slate-800' : 'text-slate-400'} hover:text-indigo-600`} title="Click to change">
                        {sender.from_name || 'Not set'}
                    </button>
                )}
            </td>
            <td className="td">
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        onClick={() => setEditingLimit(true)}
                        className="shrink-0 rounded px-1 text-left tabular-nums text-slate-800 hover:bg-slate-100 hover:text-indigo-600"
                        title="Sent today. Click to change the limit."
                    >
                        {editingLimit ? (
                            <input
                                className="input !w-16 !px-1 !py-1 text-center"
                                type="number"
                                min={1}
                                max={5000}
                                value={limit}
                                autoFocus
                                onChange={(event) => setLimit(event.target.value)}
                                onBlur={commitLimit}
                                onKeyDown={(event) => event.key === 'Enter' && commitLimit()}
                                aria-label="Daily limit"
                            />
                        ) : (
                            <>
                                <span className="font-medium">{fmt(sender.sent_today)}</span> <span className="text-slate-400">/ {fmt(sender.daily_limit)}</span>
                            </>
                        )}
                    </button>
                    <div className="h-1.5 w-20 overflow-hidden rounded-full bg-slate-100">
                        <div className={`h-full rounded-full ${used >= 100 ? 'bg-amber-500' : used >= 80 ? 'bg-amber-400' : 'bg-emerald-500'}`} style={{ width: `${used}%` }} />
                    </div>
                </div>
            </td>
            <td className="td">
                <div className="flex flex-col items-start gap-1">
                    <SenderStatusBadge sender={sender} />
                    {sender.error_message && (
                        <span className="max-w-sm text-xs leading-snug text-rose-600" title={sender.error_message}>
                            {sender.error_message.length > 160 ? `${sender.error_message.slice(0, 160)}…` : sender.error_message}
                        </span>
                    )}
                </div>
            </td>
            <td className="td py-3">
                <div className="flex items-center justify-end gap-1">
                    <Button variant="ghost" size="sm" icon={CheckCircle2} onClick={onVerify} disabled={busy} title="Check that this inbox can send, without sending anything">
                        Check
                    </Button>
                    <Button variant="ghost" size="sm" icon={Server} onClick={onTest} disabled={busy || !sender.enabled} title="Send a short test email from this inbox">
                        Test
                    </Button>
                    <Button variant="ghost" size="sm" icon={Trash2} onClick={onRemove} disabled={busy} aria-label={`Remove ${sender.email}`} className="!text-slate-400 hover:!bg-rose-50 hover:!text-rose-600">
                        Remove
                    </Button>
                </div>
            </td>
        </tr>
    );
}
