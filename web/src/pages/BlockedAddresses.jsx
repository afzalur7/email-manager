import { useState } from 'react';
import { Ban, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import { useDebounced, useFetch } from '../lib/hooks.js';
import { api } from '../lib/api.js';
import { Link } from '../lib/router.jsx';
import { fmt, fmtDateTime } from '../lib/format.js';
import { Badge, Button, ConfirmDialog, EmptyState, Notice, Pagination, Spinner, useToast } from '../lib/ui.jsx';

const REASONS = {
    rejected: { label: 'Rejected by the mail server', tone: 'rose' },
    policy: { label: 'Blocked as spam', tone: 'amber' },
    manual: { label: 'Added by hand', tone: 'slate' },
};

/**
 * Addresses the app will not email again: a mail server said they do not exist,
 * refused the mail as spam or policy, or the user blocked them by hand (for
 * example after seeing a bounce). Spam and hand blocks are for good; a plain
 * rejection can be overridden with the toggle on the compose page. They are
 * left out of new campaigns automatically, and an address is removed by itself
 * if a later email to it is delivered (the plain rejection kind).
 */
export default function BlockedAddresses() {
    const toast = useToast();
    const [search, setSearch] = useState('');
    const q = useDebounced(search, 300);
    const [page, setPage] = useState(1);
    const [removing, setRemoving] = useState(null);
    const [adding, setAdding] = useState('');
    const [addBusy, setAddBusy] = useState(false);
    const list = useFetch('/api/suppressions', { q, page }, [q, page]);

    const unblock = async () => {
        try {
            await api.del('/api/suppressions', { email: removing.email });
            toast.success(`${removing.email} can be emailed again.`);
            setRemoving(null);
            list.reload();
        } catch (err) {
            toast.error(err.message);
        }
    };

    const add = async () => {
        setAddBusy(true);
        try {
            const result = await api.post('/api/suppressions', { email: adding });
            toast.success(`${result.row.email} is blocked — it will not be emailed again.`);
            setAdding('');
            list.reload();
        } catch (err) {
            toast.error(err.message);
        } finally {
            setAddBusy(false);
        }
    };

    return (
        <div>
            <header>
                <h1 className="text-xl font-semibold text-slate-900">Blocked addresses</h1>
                <p className="mt-0.5 max-w-2xl text-sm text-slate-500">
                    Addresses no campaign writes to again: a server refused them, marked the mail as spam, or you blocked them by hand (say, after seeing a bounce).
                    They are left out of new campaigns automatically — the spam and hand blocks even when the toggle on the compose page is off.
                </p>
            </header>

            <div className="card mt-5 flex flex-wrap items-end gap-3 px-4 py-3">
                <div className="w-80">
                    <label className="mb-1 block text-xs font-medium text-slate-600">Block an address by hand</label>
                    <input
                        className="input !py-2 text-sm"
                        placeholder="name@example.com — e.g. an address a bounce named"
                        value={adding}
                        onChange={(event) => setAdding(event.target.value)}
                        onKeyDown={(event) => event.key === 'Enter' && adding.trim() && add()}
                        aria-label="Address to block"
                    />
                </div>
                <Button icon={Plus} onClick={add} disabled={!adding.trim() || addBusy} loading={addBusy}>
                    Block
                </Button>
                <p className="flex-1 text-xs text-slate-400">Paste an address a bounce message named, and no campaign will write to it again.</p>
            </div>

            <div className="card mt-4 overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
                    <div className="relative w-72">
                        <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                        <input className="input !py-2 !pl-10 text-sm" placeholder="Find an address" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} aria-label="Find an address" />
                    </div>
                    <span className="text-sm text-slate-500">
                        <span className="font-semibold text-slate-900">{fmt(list.data?.total ?? 0)}</span> blocked
                    </span>
                    <Button variant="secondary" size="sm" icon={RefreshCw} onClick={list.reload} aria-label="Refresh" />
                </div>

                {!list.data && list.loading ? (
                    <Spinner />
                ) : list.error ? (
                    <div className="p-6">
                        <Notice tone="danger">{list.error.message}</Notice>
                    </div>
                ) : list.data?.rows.length === 0 ? (
                    <EmptyState icon={Ban} title={q ? 'No blocked address matches' : 'No blocked addresses'} text={q ? 'Try another search.' : 'Nothing has been rejected so far.'} />
                ) : (
                    <table className="w-full border-collapse">
                        <thead>
                            <tr className="bg-slate-50/60">
                                <th className="th">Address</th>
                                <th className="th">Why</th>
                                <th className="th">Campaign</th>
                                <th className="th">Since</th>
                                <th className="th" />
                            </tr>
                        </thead>
                        {list.data && (
                            <tbody>
                                {list.data.rows.map((row) => {
                                    const reason = REASONS[row.reason] || { label: row.reason, tone: 'slate' };
                                    return (
                                        <tr key={row.email} className="border-t border-slate-100 hover:bg-slate-50">
                                            <td className="td font-mono text-xs">{row.email}</td>
                                            <td className="td">
                                                <Badge tone={reason.tone}>{reason.label}</Badge>
                                                {row.detail && (
                                                    <div className="mt-1 max-w-md text-xs leading-snug text-slate-500" title={row.detail}>
                                                        {row.detail.length > 110 ? `${row.detail.slice(0, 110)}…` : row.detail}
                                                    </div>
                                                )}
                                            </td>
                                            <td className="td">{row.campaign_id ? <Link to={`/campaigns/${row.campaign_id}`} className="link">Open campaign</Link> : <span className="text-slate-400">—</span>}</td>
                                            <td className="td whitespace-nowrap text-slate-600">{fmtDateTime(row.created_at)}</td>
                                            <td className="td py-2 text-right">
                                                <Button variant="ghost" size="sm" icon={Trash2} onClick={() => setRemoving(row)}>
                                                    Unblock
                                                </Button>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        )}
                    </table>
                )}
                {list.data?.total > 0 && <Pagination page={page} pageSize={100} total={list.data.total} onPage={setPage} noun="addresses" />}
            </div>

            <ConfirmDialog open={!!removing} onClose={() => setRemoving(null)} onConfirm={unblock} title={`Unblock ${removing?.email}?`} confirmLabel="Unblock">
                The address can be emailed again. If it really is undeliverable it will end up back on this list.
            </ConfirmDialog>
        </div>
    );
}
