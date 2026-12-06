import { useRef, useState } from 'react';
import { ArrowLeft, Download, Inbox, Search } from 'lucide-react';
import { api } from '../lib/api.js';
import { useFetch, useNow } from '../lib/hooks.js';
import { Link, useRouter } from '../lib/router.jsx';
import { fmt, fmtDateTime, fmtDelayRange, fmtDuration, fmtRelative } from '../lib/format.js';
import { Badge, Button, ConfirmDialog, EmptyState, Notice, Pagination, ProgressBar, Spinner, Stat, buttonClass, useToast } from '../lib/ui.jsx';
import { CampaignActions, CampaignStatus, campaignActivity } from '../components/CampaignBits.jsx';
import GroupLabel from '../components/GroupLabel.jsx';
import { ProviderIcon, providerLabel } from '../components/ProviderIcon.jsx';
import { SenderStatusBadge } from '../components/SenderPicker.jsx';

const STATUS_TABS = [
    ['', 'All'],
    ['pending', 'Waiting'],
    ['sending', 'Sending'],
    ['sent', 'Sent'],
    ['failed', 'Failed'],
    ['skipped', 'Skipped'],
];
/** A stable stand-in for "nothing loaded yet", so lists do not look new on every render. */
const NO_ROWS = [];

const ROW_STATUS = {
    pending: { label: 'Waiting', tone: 'slate' },
    sending: { label: 'Sending', tone: 'indigo' },
    sent: { label: 'Sent', tone: 'emerald' },
    failed: { label: 'Failed', tone: 'rose' },
    skipped: { label: 'Skipped', tone: 'amber' },
};

export default function CampaignDetail({ id }) {
    const { navigate } = useRouter();
    const toast = useToast();
    const [status, setStatus] = useState('');
    const [search, setSearch] = useState('');
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(50);
    const [blocking, setBlocking] = useState(null);

    // Refreshes on its own every two seconds while the campaign is sending,
    // and only now and then once it has stopped.
    const lastStatus = useRef(null);
    const detail = useFetch(`/api/campaigns/${id}`, undefined, [id], { pollMs: lastStatus.current === 'sending' ? 2000 : 15000 });
    lastStatus.current = detail.data?.campaign?.status ?? null;
    const live = lastStatus.current === 'sending';
    const current = detail.data;
    const now = useNow(live);

    const q = search.trim();
    // The group names already in use, offered while one is typed in.
    const groupNames = useFetch('/api/campaigns/groups', undefined, []).data?.rows ?? NO_ROWS;
    const recipients = useFetch(
        `/api/campaigns/${id}/recipients`,
        { status, q, page, pageSize },
        [id, status, q, page, pageSize, current?.campaign?.sent, current?.campaign?.failed, current?.campaign?.skipped],
    );

    if (detail.error) {
        return (
            <div>
                <Notice
                    tone="danger"
                    title={detail.error.status === 404 ? 'That campaign does not exist.' : 'The campaign could not be loaded.'}
                    action={
                        <Button variant="secondary" size="sm" onClick={() => navigate('/campaigns')}>
                            Back to campaigns
                        </Button>
                    }
                >
                    {detail.error.status === 404 ? 'It may have been deleted.' : detail.error.message}
                </Notice>
            </div>
        );
    }
    if (!current) return <Spinner label="Loading the campaign…" />;

    const { campaign: row, senders, engagement, active_id: activeId, next_send_at: nextSendAt } = current;
    const counts = { pending: row.pending, sending: 0, sent: row.sent, failed: row.failed, skipped: row.skipped };
    const tracked = Boolean(row.tracking_origin);
    const share = (part) => (engagement?.sent ? `${Math.round((part / engagement.sent) * 100)}% of sent` : 'no emails sent yet');
    const markBought = async (person, bought) => {
        try {
            await api.post(`/api/campaigns/${id}/recipients/${person.id}/bought`, { bought });
            recipients.reload();
            detail.reload();
        } catch (err) {
            toast.error(err.message);
        }
    };
    const blockPerson = async () => {
        try {
            await api.post(`/api/campaigns/${id}/recipients/${blocking.id}/block`, {});
            toast.success(`${blocking.email} is blocked — no campaign will email it again.`);
            setBlocking(null);
            recipients.reload();
            detail.reload();
        } catch (err) {
            toast.error(err.message);
        }
    };

    const secondsEach = (row.min_delay_sec + row.max_delay_sec) / 2;
    const position = row.status === 'sending' && activeId && activeId !== row.id ? 1 : 0;

    // The inbox the next email goes out from: the one after the last that
    // sent, skipping any that cannot send right now. (Plain code rather than a
    // hook: this runs after the page's early returns, where hooks may not go.)
    const nextSender = (() => {
        if (row.status !== 'sending') return null;
        const usable = senders.filter((sender) => sender.enabled && sender.status !== 'error' && !sender.capped_today && sender.sent_today < (sender.daily_limit ?? 0));
        if (!usable.length) return null;
        const order = row.sender_ids;
        const last = order.indexOf(row.last_sender_id);
        for (let step = 1; step <= order.length; step += 1) {
            const candidate = usable.find((sender) => sender.id === order[(last + step + order.length) % order.length]);
            if (candidate) return candidate;
        }
        return usable[0];
    })();

    return (
        <div>
            <Link to="/campaigns" className="link text-sm">
                <ArrowLeft className="mr-1 inline h-4 w-4" />
                All campaigns
            </Link>

            <header className="mt-3 flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-3">
                        <h1 className="text-xl font-semibold text-slate-900">{row.name}</h1>
                        <CampaignStatus campaign={row} />
                    </div>
                    <p className="mt-1 text-sm text-slate-600" aria-live="polite">
                        {campaignActivity(row, { activeId, nextSendAt, now, queuePosition: position })}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-slate-500">
                        <span className="inline-flex items-center gap-1.5">
                            Group
                            <GroupLabel campaign={row} groups={groupNames.map((item) => item.name)} onChanged={detail.reload} />
                        </span>
                        <span>
                            Email: <span className="font-medium text-slate-700">{row.template_name || 'own message'}</span>
                        </span>
                        <Link to="/statistics" className="link">
                            Statistics →
                        </Link>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-400">
                        {row.min_delay_sec}–{row.max_delay_sec} s between emails
                        {row.check_mx ? ' · addresses without a mail server are skipped' : ''}
                        {row.started_at ? ` · started ${fmtDateTime(row.started_at)}` : ''}
                    </p>
                    {tracked && <p className="mt-0.5 text-xs text-slate-400">Opens and clicks counted via {row.tracking_origin}</p>}
                </div>
                <CampaignActions campaign={row} onChanged={detail.reload} onDeleted={() => navigate('/campaigns')} />
            </header>

            <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-4">
                <Stat label="Sent" value={fmt(row.sent)} tone="emerald" hint={`of ${fmt(row.total)} emails`} />
                <Stat label="Failed" value={fmt(row.failed)} tone={row.failed ? 'rose' : 'slate'} hint={row.failed ? 'see the Failed tab below' : 'none'} />
                <Stat
                    label="Waiting"
                    value={fmt(row.pending)}
                    tone="sky"
                    hint={
                        row.status === 'sending'
                            ? `about ${fmtDuration(row.pending * secondsEach)} to go`
                            : row.status === 'completed' || row.status === 'cancelled'
                              ? 'nothing left'
                              : row.status === 'paused'
                                ? 'until you resume'
                                : 'not started yet'
                    }
                />
                <Stat label="Skipped" value={fmt(row.skipped)} tone={row.skipped ? 'amber' : 'slate'} hint={row.skipped ? 'no mail server, or cancelled' : 'none'} />
            </div>

            <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
                {tracked ? (
                    <>
                        <Stat label="Opened" value={fmt(engagement?.opened || 0)} tone="indigo" hint={share(engagement?.opened || 0)} />
                        <Stat label="Clicked" value={fmt(engagement?.clicked || 0)} tone="indigo" hint={share(engagement?.clicked || 0)} />
                    </>
                ) : (
                    <Stat label="Opened" value="—" tone="slate" hint={row.status === 'draft' ? 'tracking is off for this campaign' : 'tracking was off for this campaign'} />
                )}
                <Stat label="Bought" value={fmt(engagement?.bought || 0)} tone="emerald" hint="marked by hand" />
            </div>

            {live && (
                <div className="card mt-4 flex flex-wrap items-center gap-x-8 gap-y-3">
                    <div className="flex items-center gap-3">
                        <span className="relative flex h-2.5 w-2.5">
                            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-indigo-400 opacity-75" />
                            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-indigo-600" />
                        </span>
                        <div className="text-sm">
                            {nextSendAt && new Date(nextSendAt).getTime() > now ? (
                                <>
                                    <div className="font-semibold text-slate-900">Next email {fmtRelative(nextSendAt, now)}</div>
                                    <div className="text-slate-500">
                                        {nextSender ? (
                                            <>
                                                from <span className="font-medium text-slate-700">{nextSender.email}</span>
                                            </>
                                        ) : (
                                            'as soon as an inbox is free'
                                        )}
                                    </div>
                                </>
                            ) : (
                                <div className="font-semibold text-slate-900">Sending the next email now…</div>
                            )}
                        </div>
                    </div>
                    <div className="text-sm text-slate-500">
                        Pace: <span className="font-medium text-slate-700">{fmtDelayRange(row.min_delay_sec, row.max_delay_sec)}</span> between emails, chosen at random.
                    </div>
                </div>
            )}

            {row.wait_reason === 'no_senders' && (
                <div className="mt-4">
                    <Notice
                        tone="danger"
                        title="This campaign cannot send"
                        action={
                            <Link to="/senders" className="link text-sm">
                                Go to Senders →
                            </Link>
                        }
                    >
                        Every inbox it uses is switched off or in error.
                    </Notice>
                </div>
            )}

            {!tracked && row.status !== 'draft' && (
                <div className="mt-4">
                    <Notice tone="warning" title="Open and click tracking was off for this campaign">
                        It was started before a public tracking address was set, so its emails went out without the counting
                        image and links. New campaigns pick tracking up automatically once the address is configured.
                    </Notice>
                </div>
            )}
            {!tracked && row.status === 'draft' && (
                <div className="mt-4">
                    <Notice tone="warning" title="Open and click tracking is off">
                        No public tracking address is configured, so this campaign's emails will go out without the counting
                        image and links.
                    </Notice>
                </div>
            )}

            <section className="card mt-4 overflow-hidden">
                <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-6 py-4">
                    <div>
                        <h2 className="text-[15px] font-semibold text-slate-900">Inboxes</h2>
                        <p className="text-sm text-slate-500">Emails take turns between these, in this order.</p>
                    </div>
                </header>
                <table className="w-full border-collapse">
                    <thead>
                        <tr className="bg-slate-50/60">
                            <th className="th w-12">Turn</th>
                            <th className="th">Inbox</th>
                            <th className="th text-right">Sent</th>
                            <th className="th text-right">Failed</th>
                            <th className="th w-56">Today</th>
                            <th className="th">State</th>
                        </tr>
                    </thead>
                    <tbody>
                        {senders.map((sender, index) => {
                            const limit = sender.daily_limit ?? 0;
                            return (
                                <tr key={sender.id ?? index} className="border-t border-slate-100">
                                    <td className="td text-slate-500">{index + 1}</td>
                                    <td className="td">
                                        <div className="flex items-center gap-2 font-medium text-slate-900">
                                            {sender.provider && <ProviderIcon provider={sender.provider} />}
                                            {sender.email}
                                        </div>
                                        <div className="text-xs text-slate-500">{sender.provider ? providerLabel(sender) : 'no longer in the app'}</div>
                                    </td>
                                    <td className="td text-right tabular-nums">{fmt(sender.sent)}</td>
                                    <td className={`td text-right tabular-nums ${sender.failed ? 'font-medium text-rose-600' : 'text-slate-400'}`}>{fmt(sender.failed)}</td>
                                    <td className="td">
                                        <div className="flex items-center gap-2">
                                            <ProgressBar value={sender.sent_today} max={limit} tone={sender.capped_today || limit - sender.sent_today <= 0 ? 'amber' : 'slate'} />
                                            <span className="shrink-0 text-xs tabular-nums text-slate-500">
                                                {fmt(sender.sent_today)}/{limit ? fmt(limit) : '–'}
                                            </span>
                                        </div>
                                    </td>
                                    <td className="td">{sender.provider ? <SenderStatusBadge sender={sender} /> : <span className="text-xs text-slate-400">removed</span>}</td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </section>

            <section className="card mt-4 overflow-hidden">
                <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-6 py-4">
                    <div>
                        <h2 className="text-[15px] font-semibold text-slate-900">Emails</h2>
                        <p className="text-sm text-slate-500">What happened to each one.</p>
                    </div>
                    <a href={`/api/campaigns/${id}/export.csv`} download className={buttonClass({ variant: 'secondary', size: 'sm' })}>
                        <Download className="h-3.5 w-3.5" />
                        Export CSV
                    </a>
                </header>

                <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-4 py-2.5">
                    <div className="flex flex-wrap gap-1">
                        {STATUS_TABS.map(([value, label]) => (
                            <button
                                key={value}
                                type="button"
                                onClick={() => {
                                    setStatus(value);
                                    setPage(1);
                                }}
                                className={`rounded-lg px-3 py-1.5 text-sm font-medium transition ${status === value ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'}`}
                            >
                                {label}
                                {value !== 'sending' && counts[value] !== undefined ? <span className={`ml-1.5 ${status === value ? 'text-indigo-200' : 'text-slate-400'}`}>{fmt(counts[value])}</span> : null}
                            </button>
                        ))}
                    </div>
                    <div className="relative ml-auto w-64">
                        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                        <input className="input !py-2 !pl-9 text-sm" placeholder="Find a name or email" value={search} onChange={(event) => setSearch(event.target.value)} aria-label="Find a recipient" />
                    </div>
                </div>

                {recipients.error ? (
                    <div className="p-6">
                        <Notice tone="danger">{recipients.error.message}</Notice>
                    </div>
                ) : !recipients.data && recipients.loading ? (
                    <Spinner />
                ) : recipients.data?.rows.length === 0 ? (
                    <EmptyState icon={Inbox} title="Nothing here" text={status ? 'No email is in this state.' : 'This campaign has no emails.'} />
                ) : (
                    <table className="w-full border-collapse">
                        <thead>
                            <tr className="bg-slate-50/60">
                                <th className="th w-12">No</th>
                                <th className="th">Person</th>
                                <th className="th">Sent from</th>
                                <th className="th">Status</th>
                                <th className="th">Sent at</th>
                                <th className="th">Opened</th>
                                <th className="th">Clicked</th>
                                <th className="th">Bought</th>
                                <th className="th">Note</th>
                            </tr>
                        </thead>
                        {recipients.data && (
                            <tbody>
                                {recipients.data.rows.map((person) => {
                                    const info = ROW_STATUS[person.status] || { label: person.status, tone: 'slate' };
                                    return (
                                        <tr key={person.id} className="border-t border-slate-100 hover:bg-slate-50">
                                            <td className="td text-slate-400">{person.seq}</td>
                                            <td className="td">
                                                <div className="font-medium text-slate-900">{person.name || <span className="text-slate-400">Unnamed</span>}</div>
                                                <div className="font-mono text-xs text-slate-500">{person.email}</div>
                                                {person.school_name && <div className="text-xs text-slate-400">{person.school_name}</div>}
                                            </td>
                                            <td className="td">{person.sender_id ? senders.find((sender) => sender.id === person.sender_id)?.email || <span className="text-slate-400">removed inbox</span> : <span className="text-slate-400">—</span>}</td>
                                            <td className="td">
                                                <Badge tone={info.tone} dot={person.status === 'sending'}>
                                                    {info.label}
                                                </Badge>
                                            </td>
                                            <td className="td whitespace-nowrap text-slate-600">{person.sent_at ? fmtDateTime(person.sent_at) : <span className="text-slate-400">—</span>}</td>
                                            <td className="td whitespace-nowrap">
                                                {person.opened_at ? (
                                                    <span className="text-xs text-slate-600" title={fmtDateTime(person.opened_at)}>
                                                        {fmtRelative(person.opened_at, now)}
                                                        {person.open_count > 1 ? <span className="ml-1 text-slate-400">×{person.open_count}</span> : null}
                                                    </span>
                                                ) : (
                                                    <span className="text-xs text-slate-400">{tracked ? 'not yet' : '—'}</span>
                                                )}
                                            </td>
                                            <td className="td whitespace-nowrap">
                                                {person.first_click_at ? (
                                                    <span className="text-xs text-slate-600" title={fmtDateTime(person.first_click_at)}>
                                                        {fmtRelative(person.first_click_at, now)}
                                                        {person.click_count > 1 ? <span className="ml-1 text-slate-400">×{person.click_count}</span> : null}
                                                    </span>
                                                ) : (
                                                    <span className="text-xs text-slate-400">{tracked ? 'not yet' : '—'}</span>
                                                )}
                                            </td>
                                            <td className="td whitespace-nowrap">
                                                {person.bought_at ? (
                                                    <button
                                                        type="button"
                                                        className="text-xs font-medium text-emerald-700 hover:underline"
                                                        title={`Marked bought ${fmtDateTime(person.bought_at)} — click to undo`}
                                                        onClick={() => markBought(person, false)}
                                                    >
                                                        Bought ✓
                                                    </button>
                                                ) : (
                                                    <button
                                                        type="button"
                                                        className="text-xs text-slate-400 hover:text-slate-700 hover:underline"
                                                        title="Mark this person as having bought the course"
                                                        onClick={() => markBought(person, true)}
                                                    >
                                                        Mark
                                                    </button>
                                                )}
                                            </td>
                                            <td className="td max-w-sm">
                                                {person.status === 'pending' && person.attempts > 0 && person.next_attempt_at ? (
                                                    <span className="text-xs text-amber-700">Retrying {fmtRelative(person.next_attempt_at, now)}: {person.last_error}</span>
                                                ) : person.skip_reason ? (
                                                    <span className="text-xs text-amber-700">{person.skip_reason}</span>
                                                ) : person.last_error ? (
                                                    <span className="text-xs text-rose-600">{person.last_error}</span>
                                                ) : (
                                                    <span className="text-xs text-slate-400">—</span>
                                                )}
                                                {!(person.status === 'skipped' && /Blocked/.test(person.skip_reason || '')) && (
                                                    <button
                                                        type="button"
                                                        className="ml-2 align-baseline text-xs text-slate-400 hover:text-rose-600 hover:underline"
                                                        title="Block this address — no campaign will email it again"
                                                        onClick={() => setBlocking(person)}
                                                    >
                                                        Block
                                                    </button>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        )}
                    </table>
                )}
                {recipients.data && (
                    <Pagination
                        page={page}
                        pageSize={pageSize}
                        total={recipients.data.total}
                        onPage={setPage}
                        onPageSize={(size) => {
                            setPageSize(size);
                            setPage(1);
                        }}
                        noun="emails"
                    />
                )}
            </section>

            <ConfirmDialog
                open={!!blocking}
                onClose={() => setBlocking(null)}
                onConfirm={blockPerson}
                title={`Block ${blocking?.email}?`}
                confirmLabel="Block"
            >
                No campaign will email this address again — it goes on the Blocked addresses list. Any email of theirs still waiting in this campaign is taken out.
            </ConfirmDialog>
        </div>
    );
}
