import { useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Download } from 'lucide-react';
import { useFetch } from '../lib/hooks.js';
import { Link } from '../lib/router.jsx';
import { fmt } from '../lib/format.js';
import { downloadCsv } from '../lib/csv.js';
import { Button, Field, Notice, Spinner, Stat } from '../lib/ui.jsx';
import FiguresTable, { percent, rate, sortRows, title, VIEWS } from '../components/FiguresTable.jsx';

/** A stable stand-in for "nothing loaded yet", so lists do not look new on every render. */
const NO_ROWS = [];

const pad = (n) => String(n).padStart(2, '0');
const dayOf = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const daysAgo = (n) => {
    const date = new Date();
    date.setDate(date.getDate() - n);
    return dayOf(date);
};
const PERIODS = [
    { label: 'All time', from: () => '', to: () => '' },
    { label: '7 days', from: () => daysAgo(6), to: () => dayOf(new Date()) },
    { label: '30 days', from: () => daysAgo(29), to: () => dayOf(new Date()) },
    { label: 'This month', from: () => dayOf(new Date(new Date().getFullYear(), new Date().getMonth(), 1)), to: () => '' },
];

export default function Statistics() {
    const [by, setBy] = useState('campaign');
    const [from, setFrom] = useState('');
    const [to, setTo] = useState('');
    const [group, setGroup] = useState('');
    const [template, setTemplate] = useState('');
    const [sort, setSort] = useState(null);

    // Figures move as emails go out and get opened, so the page looks again now and then.
    const stats = useFetch('/api/stats', { by, from, to, group, template }, [by, from, to, group, template], { pollMs: 30000 });
    const overview = stats.data?.overview;
    const rows = useMemo(() => sortRows(stats.data?.rows ?? NO_ROWS, { by, ...sort }), [stats.data, by, sort]);
    const groups = stats.data?.groups ?? NO_ROWS;
    const templates = stats.data?.templates;
    const view = VIEWS.find(([name]) => name === by);
    const filtered = Boolean(from || to || group || template);

    const pick = (name) => {
        setBy(name);
        setSort(null);
    };
    const onSort = (column) => {
        const numeric = ['campaigns', 'sent', 'opened', 'clicked', 'bought'].includes(column);
        setSort((previous) => (previous?.column === column ? { ...previous, dir: -previous.dir } : { column, dir: numeric ? -1 : 1 }));
    };
    const exportRows = () =>
        downloadCsv(`statistics-${by}.csv`, [
            { label: view[2], value: (row) => title(row, by) },
            ...(by === 'campaign' ? [{ label: 'Group', value: (row) => row.group || '' }, { label: 'Template', value: (row) => row.template_name || '' }] : []),
            { label: 'Campaigns', value: 'campaigns' },
            { label: 'Emails sent', value: 'sent' },
            { label: 'People', value: 'people' },
            { label: 'Opens counted on', value: 'counted' },
            { label: 'Opened', value: 'opened' },
            { label: 'Open rate', value: (row) => rate(row, 'opened') },
            { label: 'Clicked', value: 'clicked' },
            { label: 'Click rate', value: (row) => rate(row, 'clicked') },
            { label: 'Bought', value: 'bought' },
        ], rows);

    if (stats.error) {
        return (
            <div>
                <h1 className="text-xl font-semibold text-slate-900">Statistics</h1>
                <div className="mt-5">
                    <Notice tone="danger" title="The statistics could not be worked out" action={<Button size="sm" variant="secondary" icon={RefreshCw} onClick={stats.reload}>Try again</Button>}>
                        {stats.error.message}
                    </Notice>
                </div>
            </div>
        );
    }
    if (!overview) return <Spinner label="Working out the statistics…" />;

    const shownSent = rows.reduce((sum, row) => sum + row.sent, 0);
    const noGroupRow = (by === 'group' || by === 'round') && rows.some((row) => row.label === null);

    return (
        <div>
            <header className="flex flex-wrap items-end justify-between gap-3">
                <div>
                    <h1 className="text-xl font-semibold text-slate-900">Statistics</h1>
                    <p className="mt-0.5 text-sm text-slate-500">Every campaign in the selection together, and the same figures combined by one thing at a time.</p>
                </div>
                <Link to="/campaigns" className="link text-sm">
                    All campaigns →
                </Link>
            </header>

            <div className="card mt-5 flex flex-wrap items-end gap-x-6 gap-y-3 px-6 py-4">
                <div className="min-w-[300px]">
                    <span className="label">Period</span>
                    <div className="flex flex-wrap items-center gap-2">
                        <div className="flex gap-1">
                            {PERIODS.map((period) => {
                                const active = from === period.from() && to === period.to();
                                return (
                                    <button
                                        key={period.label}
                                        type="button"
                                        onClick={() => {
                                            setFrom(period.from());
                                            setTo(period.to());
                                        }}
                                        className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                                            active ? 'border-indigo-300 bg-indigo-50 text-indigo-700' : 'border-slate-300 text-slate-600 hover:bg-slate-50'
                                        }`}
                                    >
                                        {period.label}
                                    </button>
                                );
                            })}
                        </div>
                        <label className="flex items-center gap-1.5 text-xs text-slate-600">
                            from
                            <input type="date" className="input !w-36 !px-2 !py-1.5 text-xs" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} />
                        </label>
                        <label className="flex items-center gap-1.5 text-xs text-slate-600">
                            to
                            <input type="date" className="input !w-36 !px-2 !py-1.5 text-xs" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} />
                        </label>
                    </div>
                </div>
                <Field label="Group" className="w-52">
                    <select className="select" value={group} onChange={(event) => setGroup(event.target.value)} aria-label="Group">
                        <option value="">All groups</option>
                        <option value="none">No group</option>
                        {groups.map((row) => (
                            <option key={row.name} value={row.name}>
                                {row.name} ({row.campaigns})
                            </option>
                        ))}
                    </select>
                </Field>
                <Field label="Template" className="w-60">
                    <select className="select" value={template} onChange={(event) => setTemplate(event.target.value)} aria-label="Template">
                        <option value="">All templates</option>
                        {templates && <option value="own">Own message, no template ({templates.own})</option>}
                        {templates?.rows.map((row) => (
                            <option key={row.id} value={row.id}>
                                {row.name} ({row.campaigns})
                            </option>
                        ))}
                    </select>
                </Field>
                {filtered && (
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                            setFrom('');
                            setTo('');
                            setGroup('');
                            setTemplate('');
                        }}
                    >
                        Clear the selection
                    </Button>
                )}
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-5">
                <Stat label="Campaigns" value={fmt(overview.campaigns)} hint={`${fmt(overview.failed)} failed · ${fmt(overview.skipped)} skipped`} />
                <Stat label="Emails sent" value={fmt(overview.sent)} tone="emerald" hint={`to ${fmt(overview.people)} people`} />
                <Stat
                    label="Opened"
                    value={percent(overview.opened, overview.counted) ?? '—'}
                    tone="indigo"
                    hint={`of the ${fmt(overview.counted)} emails that were counted`}
                />
                <Stat label="Clicked" value={percent(overview.clicked, overview.counted) ?? '—'} tone="indigo" hint={`${fmt(overview.clicked)} clicked a link`} />
                <Stat label="Bought" value={fmt(overview.bought)} tone="emerald" hint="marked by hand" />
            </div>

            <div className="mt-6 flex flex-wrap items-center gap-2">
                <span className="label !mb-0 mr-1">Combine by</span>
                {VIEWS.map(([name, label]) => (
                    <button
                        key={name}
                        type="button"
                        onClick={() => pick(name)}
                        aria-pressed={by === name}
                        className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                            by === name ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                    >
                        {label}
                    </button>
                ))}
            </div>

            <section className="card mt-3 overflow-hidden">
                <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-6 py-4">
                    <div>
                        <h2 className="text-[15px] font-semibold text-slate-900">{view[1]}</h2>
                        <p className="text-sm text-slate-500">{view[3]}</p>
                    </div>
                    <Button variant="secondary" size="sm" icon={Download} onClick={exportRows} disabled={!rows.length}>
                        Export CSV
                    </Button>
                </header>
                <FiguresTable by={by} rows={rows} sort={sort} onSort={onSort} />
            </section>

            <div className="mt-4 space-y-2 text-sm leading-relaxed text-slate-600">
                {overview.uncounted > 0 && (
                    <p>
                        <span className="font-semibold text-slate-800">{fmt(overview.uncounted)} emails</span> went out before open and click counting was switched on. They are in every
                        number except the open and click rates.
                    </p>
                )}
                {noGroupRow && (
                    <p>
                        “No group” holds the campaigns that have not been given one. Name a group on the <Link to="/campaigns" className="link">Campaigns</Link> page, next to the
                        campaign, or on the campaign’s own page.
                    </p>
                )}
                {by === 'localHour' && overview.sent > shownSent && (
                    <p>
                        By the clock in each person’s state, for the United States.{' '}
                        <span className="font-semibold text-slate-800">{fmt(overview.sent - shownSent)} emails</span> are not in this view: they went to people whose state was not
                        recorded, or outside the United States.
                    </p>
                )}
                <p className="text-xs text-slate-500">
                    Opens are approximate: a mail program that blocks images is not counted, and some load images before anyone reads the email. Clicks are exact. A campaign that
                    finished less than a day ago can still gain opens and clicks.
                </p>
            </div>
        </div>
    );
}
