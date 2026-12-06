import { useMemo, useState } from 'react';
import { RefreshCw, Send } from 'lucide-react';
import { useFetch } from '../lib/hooks.js';
import { Link } from '../lib/router.jsx';
import { fmt, fmtDateTime } from '../lib/format.js';
import { Button, EmptyState, Notice, Spinner, Toggle } from '../lib/ui.jsx';
import { CampaignActions, CampaignStatus, campaignActivity } from '../components/CampaignBits.jsx';
import GroupLabel from '../components/GroupLabel.jsx';

const LIVE = ['sending', 'paused', 'draft'];
/** A stable stand-in for "nothing loaded yet", so lists do not look new on every render. */
const NO_ROWS = [];

export default function Campaigns() {
    const list = useFetch('/api/campaigns', undefined, [], { pollMs: 4000 });
    const [showFinished, setShowFinished] = useState(true);
    const rows = list.data?.rows ?? NO_ROWS;
    const shown = useMemo(() => (showFinished ? rows : rows.filter((row) => LIVE.includes(row.status))), [rows, showFinished]);

    // Campaigns send in the order started; say which ones a waiting one is behind.
    const queueAhead = useMemo(() => {
        const running = rows.filter((row) => row.status === 'sending');
        return running.map((row, index) => [row.id, index]);
    }, [rows]);

    // The group names already in use, offered while one is typed in.
    const groupNames = useMemo(() => [...new Set(rows.map((row) => row.group).filter(Boolean))].sort(), [rows]);

    return (
        <div>
            <header className="flex flex-wrap items-end justify-between gap-3">
                <div>
                    <h1 className="text-xl font-semibold text-slate-900">Campaigns</h1>
                    <p className="mt-0.5 text-sm text-slate-500">Each campaign sends one email at a time. Several running campaigns take turns, so the pause between emails is kept.</p>
                </div>
                <div className="flex items-center gap-5">
                    <Toggle checked={showFinished} onChange={setShowFinished} label="Show finished" />
                    <Link to="/statistics" className="link text-sm">
                        Statistics →
                    </Link>
                    <Link to="/people" className="link text-sm">
                        New campaign →
                    </Link>
                </div>
            </header>

            <div className="card mt-5 overflow-hidden">
                {!list.data && list.loading ? (
                    <Spinner />
                ) : list.error ? (
                    <div className="p-6">
                        <Notice tone="danger" title="Campaigns could not be loaded" action={<Button size="sm" variant="secondary" icon={RefreshCw} onClick={list.reload}>Try again</Button>}>
                            {list.error.message}
                        </Notice>
                    </div>
                ) : rows.length === 0 ? (
                    <EmptyState
                        icon={Send}
                        title="No campaigns yet"
                        text="Pick people on the People page and write the email. It becomes a campaign that sends itself over the following minutes or hours."
                        action={
                            <Link to="/people" className="link text-sm">
                                Choose who to email →
                            </Link>
                        }
                    />
                ) : shown.length === 0 ? (
                    <EmptyState icon={Send} title="No campaign is running or waiting" />
                ) : (
                    <table className="w-full border-collapse">
                        <thead>
                            <tr className="bg-slate-50/60">
                                <th className="th">Campaign</th>
                                <th className="th">Status</th>
                                <th className="th w-72">Progress</th>
                                <th className="th">Inboxes</th>
                                <th className="th">Started</th>
                                <th className="th" />
                            </tr>
                        </thead>
                        <tbody>
                            {shown.map((campaign) => (
                                <CampaignRow
                                    key={campaign.id}
                                    campaign={campaign}
                                    senders={list.data.senders}
                                    activeId={list.data.active_id}
                                    nextSendAt={list.data.next_send_at}
                                    position={queueAhead.find(([id]) => id === campaign.id)?.[1] ?? 0}
                                    groupNames={groupNames}
                                    onChanged={list.reload}
                                />
                            ))}
                        </tbody>
                    </table>
                )}
            </div>
        </div>
    );
}

function CampaignRow({ campaign, senders, activeId, nextSendAt, position, groupNames, onChanged }) {
    const inboxes = (campaign.sender_ids || []).map((id) => senders?.[id]).filter(Boolean);
    const done = campaign.sent + campaign.failed + campaign.skipped;
    const percent = campaign.total ? Math.round((done / campaign.total) * 100) : 0;

    return (
        <tr className="border-t border-slate-100 transition hover:bg-slate-50">
            <td className="td">
                <div className="flex flex-wrap items-center gap-2">
                    <Link to={`/campaigns/${campaign.id}`} className="font-medium text-slate-900 hover:text-indigo-700">
                        {campaign.name}
                    </Link>
                    <GroupLabel campaign={campaign} groups={groupNames} onChanged={onChanged} />
                </div>
                <div className="max-w-md truncate text-xs text-slate-500">
                    {campaign.status === 'draft' || campaign.status === 'sending' || campaign.status === 'paused'
                        ? campaignActivity(campaign, { activeId, nextSendAt, queuePosition: position })
                        : campaign.subject}
                </div>
            </td>
            <td className="td">
                <div className="flex flex-col items-start gap-1">
                    <CampaignStatus campaign={campaign} />
                    {campaign.status !== 'draft' && (
                        <span className="text-xs text-slate-500">
                            {fmt(campaign.sent)} sent
                            {campaign.failed ? ` · ${fmt(campaign.failed)} failed` : ''}
                            {campaign.skipped ? ` · ${fmt(campaign.skipped)} skipped` : ''}
                        </span>
                    )}
                </div>
            </td>
            <td className="td">
                <div className="flex justify-between text-xs text-slate-500">
                    <span className="tabular-nums">
                        {fmt(done)} / {fmt(campaign.total)}
                    </span>
                    <span className="tabular-nums">{percent}%</span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100">
                    <div className="h-full rounded-full bg-indigo-500 transition-all duration-700" style={{ width: `${percent}%` }} />
                </div>
            </td>
            <td className="td">
                <div className="flex -space-x-1.5" title={inboxes.map((sender) => sender.email).join(', ')}>
                    {inboxes.slice(0, 5).map((sender) => (
                        <span key={sender.email} className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-white bg-slate-200 text-[10px] font-bold text-slate-600">
                            {sender.email[0].toUpperCase()}
                        </span>
                    ))}
                    {inboxes.length > 5 && <span className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-white bg-slate-100 text-[10px] font-semibold text-slate-500">+{inboxes.length - 5}</span>}
                </div>
            </td>
            <td className="td whitespace-nowrap text-slate-600">{campaign.started_at ? fmtDateTime(campaign.started_at) : <span className="text-slate-400">not yet</span>}</td>
            <td className="td py-2 text-right">
                <CampaignActions campaign={campaign} onChanged={onChanged} compact />
            </td>
        </tr>
    );
}
