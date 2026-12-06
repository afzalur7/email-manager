import { useEffect, useMemo, useRef, useState } from 'react';
import { Building2, CheckCheck, Contact, RefreshCw, Search, UserRound, X } from 'lucide-react';
import { api } from '../lib/api.js';
import { useAction, useDebounced, useFetch } from '../lib/hooks.js';
import { fmt } from '../lib/format.js';
import { useSelection } from '../lib/selection.jsx';
import { Badge, Button, Checkbox, EmptyState, Notice, Pagination, Spinner, useToast } from '../lib/ui.jsx';
import LastEmailed from '../components/LastEmailed.jsx';

const TABS = [
    { type: 'candidates', one: 'candidate', many: 'candidates', icon: UserRound },
    { type: 'contacts', one: 'contact', many: 'contacts', icon: Contact },
    { type: 'schools', one: 'school', many: 'schools', icon: Building2 },
];

const SORTS = {
    candidates: [['name', 'Last name A–Z'], ['state', 'State'], ['newest', 'Newest first'], ['oldest', 'Oldest first']],
    contacts: [['name', 'Last name A–Z'], ['newest', 'Newest first'], ['oldest', 'Oldest first'], ['state', 'State']],
    schools: [['name', 'Name A–Z'], ['state', 'State'], ['newest', 'Newest first'], ['oldest', 'Oldest first']],
};

const DEFAULT_SORT = { candidates: 'name', contacts: 'name', schools: 'name' };
/** A stable stand-in for "nothing loaded yet", so lists do not look new on every render. */
const NO_ROWS = [];
const SEARCH_PLACEHOLDER = {
    candidates: 'Search name, email, city or domain…',
    contacts: 'Search name, email, job title or school…',
    schools: 'Search school, city, ZIP, county or website…',
};

/** The dropdown filter that only this list has. */
const EXTRA_FILTER = {
    candidates: { param: 'domain', label: 'Domain', options: (filters) => filters.candidates.domains },
    schools: { param: 'type', label: 'School type', options: (filters) => filters.schools.types },
};

const location = (row) => [row.mailing_city ?? row.city, row.mailing_state_code ?? row.state_code].filter(Boolean).join(', ');

export default function People() {
    const selection = useSelection();
    const toast = useToast();

    const [type, setType] = useState('candidates');
    const [search, setSearch] = useState('');
    const q = useDebounced(search, 300);
    const [state, setState] = useState('');
    const [extra, setExtra] = useState('');
    const [sort, setSort] = useState(DEFAULT_SORT.candidates);
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(50);
    const [emailableOnly, setEmailableOnly] = useState(true);

    const tab = TABS.find((item) => item.type === type);
    const extraFilter = EXTRA_FILTER[type];
    const filters = useFetch('/api/people/filters', undefined, []).data;

    // Filters and order belong to one list; the search carries over.
    const switchTab = (next) => {
        setType(next);
        setState('');
        setExtra('');
        setSort(DEFAULT_SORT[next]);
        setPage(1);
    };
    useEffect(() => setPage(1), [q, state, extra, sort, pageSize, emailableOnly]);

    const listParams = useMemo(
        () => ({
            q,
            state,
            sort,
            ...(extraFilter ? { [extraFilter.param]: extra } : {}),
            ...(type === 'schools' ? { emailable: emailableOnly ? undefined : '0' } : {}),
        }),
        [q, state, sort, extra, extraFilter, type, emailableOnly],
    );
    const { data, error, loading, reload } = useFetch(`/api/people/${type}`, { ...listParams, page, pageSize }, [type, listParams, page, pageSize]);

    const rows = data?.rows ?? NO_ROWS;
    const total = data?.total ?? 0;
    const rowIds = useMemo(() => rows.map((row) => row.id), [rows]);
    const onPage = rowIds.filter((id) => selection.has(type, id)).length;

    const { busy: selecting, run } = useAction();
    const selectAllMatching = async (add) => {
        try {
            const result = await api.get(`/api/people/${type}/ids`, listParams);
            if (add) selection.add(type, result.ids);
            else selection.remove(type, result.ids);
            toast.success(add ? `${fmt(result.ids.length)} ${result.ids.length === 1 ? tab.one : tab.many} selected.` : `Selection cleared for this list.`);
        } catch (err) {
            toast.error(err.message);
        }
    };
    const togglePage = () => {
        if (onPage === rowIds.length) selection.remove(type, rowIds);
        else selection.add(type, rowIds);
    };

    const stateOptions = filters?.[type]?.states ?? [];
    const extraOptions = extraFilter && filters ? extraFilter.options(filters) : [];

    return (
        <div>
            <header className="flex flex-wrap items-end justify-between gap-3">
                <div>
                    <h1 className="text-xl font-semibold text-slate-900">People</h1>
                    <p className="mt-0.5 text-sm text-slate-500">Pick who to email. Ticked people stay picked while you search and move between lists.</p>
                </div>
            </header>

            <div className="mt-5 flex gap-1 border-b border-slate-200">
                {TABS.map((item) => {
                    const active = item.type === type;
                    const count = selection.counts[item.type];
                    return (
                        <button
                            key={item.type}
                            type="button"
                            onClick={() => !active && switchTab(item.type)}
                            className={`-mb-px flex items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-medium transition ${
                                active ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800'
                            }`}
                        >
                            <item.icon className="h-4 w-4" />
                            <span className="capitalize">{item.many}</span>
                            {count > 0 && <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-xs font-semibold text-indigo-700">{fmt(count)}</span>}
                        </button>
                    );
                })}
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2">
                <div className="relative min-w-[260px] flex-1">
                    <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                        className="input !pl-10 !pr-9"
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        placeholder={SEARCH_PLACEHOLDER[type]}
                        aria-label="Search"
                    />
                    {search && (
                        <button type="button" onClick={() => setSearch('')} aria-label="Clear search" className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-700">
                            <X className="h-4 w-4" />
                        </button>
                    )}
                </div>

                <select className="select !w-auto min-w-[130px]" value={state} onChange={(event) => setState(event.target.value)} aria-label="State">
                    <option value="">All states</option>
                    {stateOptions.map((option) => (
                        <option key={option.value} value={option.value}>
                            {option.value} ({fmt(option.count)})
                        </option>
                    ))}
                </select>

                {extraFilter && (
                    <select className="select !w-auto min-w-[150px]" value={extra} onChange={(event) => setExtra(event.target.value)} aria-label={extraFilter.label}>
                        <option value="">Any {extraFilter.label.toLowerCase()}</option>
                        {extraOptions.map((option) => (
                            <option key={option.value} value={option.value}>
                                {option.value} ({fmt(option.count)})
                            </option>
                        ))}
                    </select>
                )}

                <select className="select !w-auto" value={sort} onChange={(event) => setSort(event.target.value)} aria-label="Order">
                    {SORTS[type].map(([value, label]) => (
                        <option key={value} value={value}>
                            {label}
                        </option>
                    ))}
                </select>

                <Button variant="secondary" icon={RefreshCw} onClick={reload} aria-label="Refresh" loading={loading && !data} />
            </div>

            {type === 'schools' && (
                <div className="mt-3">
                    <Notice tone="info">
                        Schools have no email address of their own. Picking a school emails the contacts at that school.
                        <span className="ml-3 inline-block align-middle">
                            <Button variant="secondary" size="sm" onClick={() => setEmailableOnly((value) => !value)}>
                                {emailableOnly ? 'Show schools without a contact address too' : 'Only schools with a contact address'}
                            </Button>
                        </span>
                    </Notice>
                </div>
            )}

            {error && (
                <div className="mt-4">
                    <Notice tone="danger" title="The list could not be loaded" action={<Button variant="secondary" size="sm" onClick={reload} icon={RefreshCw}>Try again</Button>}>
                        {error.message}
                    </Notice>
                </div>
            )}

            <div className="card mt-4 overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/60 px-4 py-2.5">
                    <label className="flex cursor-pointer items-center gap-3 text-sm text-slate-700">
                        <Checkbox
                            checked={onPage > 0 && onPage === rowIds.length}
                            indeterminate={onPage > 0 && onPage < rowIds.length}
                            onChange={togglePage}
                            disabled={!rows.length}
                            aria-label="Select this page"
                        />
                        This page
                    </label>
                    <div className="flex items-center gap-1.5 text-sm">
                        {selection.counts[type] > 0 && <span className="mr-1 text-slate-500">{fmt(selection.counts[type])} {selection.counts[type] === 1 ? tab.one : tab.many} picked</span>}
                        {total > 0 && selection.counts[type] > 0 && (
                            <Button variant="ghost" size="sm" icon={X} onClick={() => selection.clearType(type)} loading={selecting}>
                                Clear list
                            </Button>
                        )}
                        {total > 0 && (
                            <Button variant="secondary" size="sm" icon={CheckCheck} onClick={() => selectAllMatching(true)} loading={selecting}>
                                {selection.counts[type] > 0 ? 'Add all' : 'Select all'} {fmt(total)} matching
                            </Button>
                        )}
                    </div>
                </div>

                {!data && loading ? (
                    <Spinner />
                ) : rows.length === 0 ? (
                    error ? null : (
                        <EmptyState icon={tab.icon} title="Nothing matches" text="Try a different search, or remove a filter." />
                    )
                ) : (
                    <table className="w-full border-collapse">
                        <thead>
                            <tr className="bg-slate-50/60">
                                <th className="th w-10" />
                                <th className="th">{type === 'schools' ? 'School' : 'Name'}</th>
                                {type !== 'schools' && <th className="th">Email</th>}
                                <th className="th">{type === 'schools' ? 'Type' : type === 'contacts' ? 'School' : 'Domain'}</th>
                                <th className="th">Location</th>
                                {type === 'schools' && <th className="th text-right">Contacts</th>}
                                {type !== 'schools' && <th className="th">Last emailed</th>}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((row) => {
                                const picked = selection.has(type, row.id);
                                return (
                                    <tr key={row.id} className={`border-t border-slate-100 transition ${picked ? 'bg-indigo-50/50' : 'hover:bg-slate-50'}`}>
                                        <td className="td py-2.5">
                                            <Checkbox checked={picked} onChange={() => selection.toggle(type, row.id)} aria-label={`Select ${row.email ?? row.school_name}`} />
                                        </td>
                                        {type === 'schools' ? (
                                            <>
                                                <td className="td">
                                                    <div className="font-medium text-slate-900">{row.school_name}</div>
                                                    {row.status && <div className="text-xs text-slate-500">{row.status}</div>}
                                                </td>
                                                <td className="td">{row.school_type || <span className="text-slate-400">—</span>}</td>
                                                <td className="td">
                                                    {location(row) || <span className="text-slate-400">—</span>}
                                                    {row.mailing_county ? <div className="text-xs text-slate-500">{row.mailing_county} County</div> : null}
                                                </td>
                                                <td className="td py-2.5 text-right">
                                                    {row.email_contacts > 0 ? (
                                                        <Badge tone="sky">
                                                            {row.email_contacts} {row.email_contacts === 1 ? 'contact' : 'contacts'}
                                                        </Badge>
                                                    ) : (
                                                        <Badge tone="amber">No contact address</Badge>
                                                    )}
                                                </td>
                                            </>
                                        ) : (
                                            <>
                                                <td className="td">
                                                    <div className="font-medium text-slate-900">
                                                        {[row.first_name, row.last_name].filter(Boolean).join(' ') || <span className="text-slate-400">Unnamed</span>}
                                                    </div>
                                                    {type === 'contacts' && row.job_title && <div className="max-w-xs truncate text-xs text-slate-500">{row.job_title}</div>}
                                                </td>
                                                <td className="td font-mono text-xs">{row.email}</td>
                                                <td className="td">
                                                    {type === 'contacts' ? (
                                                        <span className="block max-w-[16rem] truncate" title={row.school_name || undefined}>
                                                            {row.school_name || <span className="text-slate-400">—</span>}
                                                        </span>
                                                    ) : (
                                                        row.primary_domain || <span className="text-slate-400">—</span>
                                                    )}
                                                </td>
                                                <td className="td">{location(row) || <span className="text-slate-400">—</span>}</td>
                                                <td className="td">
                                                    <LastEmailed app={row.app_last_emailed} />
                                                </td>
                                            </>
                                        )}
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                )}
                {data && total > 0 && <Pagination page={page} pageSize={pageSize} total={total} onPage={setPage} onPageSize={setPageSize} noun={tab.many} />}
            </div>
        </div>
    );
}
