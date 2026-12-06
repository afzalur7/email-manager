import { BarChart3 } from 'lucide-react';
import { Link } from '../lib/router.jsx';
import { fmt, fmtDate } from '../lib/format.js';
import { Badge, EmptyState } from '../lib/ui.jsx';

/** The ways campaigns are combined: `[view, title, heading, what one row is]`. */
export const VIEWS = [
    ['campaign', 'Campaign', 'Campaign', 'One row for each campaign that sent email, or tried to.'],
    ['group', 'Group', 'Group', 'Campaigns that went to the same group of people.'],
    ['round', 'Mailing round', 'Mailing', 'The first mailing each group had, the second, and so on, all groups together.'],
    ['template', 'Template', 'Template', 'The template the email started from. Older campaigns are matched to a template whose email is exactly theirs.'],
    ['times', 'First time or again', 'Email', 'Whether it was a person’s first email from this app, or a later one.'],
    ['day', 'Day', 'Day', 'The day the email was sent, by your clock.'],
    ['weekday', 'Weekday', 'Weekday', 'The day of the week the email was sent, by your clock.'],
    ['hour', 'Hour', 'Hour', 'The hour the email was sent, by your clock.'],
    ['localHour', 'Hour, their time', 'Hour', 'The hour the email arrived, by the clock where each person is.'],
    ['state', 'State or country', 'State or country', 'Where the people are, as recorded with them.'],
    ['role', 'Role', 'Role', 'What the people do, as recorded with them.'],
];

/** What a row is called that stands for "none" of its kind. */
const NONE = { group: 'No group', round: 'No group', template: 'Own message', state: 'Not recorded', role: 'Not recorded' };
const NUMERIC = ['campaigns', 'sent', 'opened', 'clicked', 'bought'];

/** A share in percent with one decimal at most; null when there is nothing to take a share of. */
export const percent = (part, whole) => {
    if (!whole) return null;
    const value = Math.round((part / whole) * 1000) / 10;
    return `${Number.isInteger(value) ? value : value.toFixed(1)}%`;
};
/** A row's open or click rate, as text for a spreadsheet. */
export const rate = (row, part) => percent(row[part], row.counted) ?? '';

const ordinal = (n) => {
    const tail = n % 100;
    return `${n}${tail >= 11 && tail <= 13 ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th'}`;
};

/** A row's own name: what it is called, before "none" is filled in. */
const ownTitle = (row, by) => {
    if (by === 'campaign') return row.name;
    if (by === 'day') return fmtDate(new Date(`${row.key}T00:00:00`));
    return row.label || null;
};
export const title = (row, by) => ownTitle(row, by) || NONE[by] || String(row.key);

/** Rows in the order a column heading was clicked for; as they came otherwise. */
export function sortRows(rows, { by, column, dir }) {
    if (!column) return rows;
    const numeric = NUMERIC.includes(column);
    return [...rows].sort((a, b) =>
        numeric ? (a[column] - b[column]) * dir : String(ownTitle(a, by) ?? '').localeCompare(String(ownTitle(b, by) ?? '')) * dir,
    );
}

/** A count with a bar behind it and its share, for comparing rows at a glance. */
function Rate({ part, whole, top = 1 }) {
    const share = whole ? part / whole : null;
    return (
        <div className="flex items-center gap-2">
            <span className="w-9 text-right text-sm font-medium tabular-nums text-slate-800">{fmt(part)}</span>
            <div className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-slate-100">
                <div className="h-full rounded-full bg-indigo-500" style={{ width: `${share === null ? 0 : Math.max((share / top) * 100, part ? 3 : 0)}%` }} />
            </div>
            <span className="min-w-10 whitespace-nowrap text-xs tabular-nums text-slate-500">{share === null ? 'not counted' : percent(part, whole)}</span>
        </div>
    );
}

function SortHeading({ label, column, sort, onSort, className = '' }) {
    const active = sort?.column === column;
    return (
        <th className={`th ${className}`}>
            <button
                type="button"
                onClick={() => onSort(column)}
                className={`inline-flex items-center gap-1 font-semibold uppercase tracking-wide transition hover:text-slate-800 ${active ? 'text-indigo-700' : ''}`}
                title="Sort by this column"
            >
                {label}
                {active && <span aria-hidden>{sort.dir < 0 ? '↓' : '↑'}</span>}
            </button>
        </th>
    );
}

/**
 * One statistics view as a table: a row per campaign, per group, per day —
 * whatever `by` says — with the opens and clicks of each.
 */
export default function FiguresTable({ by, rows, sort, onSort }) {
    const view = VIEWS.find(([name]) => name === by);
    if (!rows.length) {
        return <EmptyState icon={BarChart3} title="Nothing to show for this selection" text="Widen the period, or clear the group and template choices." />;
    }
    const max = (part) => Math.max(1, ...rows.map((row) => (row.counted ? row[part] / row.counted : 0)));

    return (
        <div className="overflow-x-auto">
            <table className="w-full border-collapse">
                <thead>
                    <tr className="bg-slate-50/60">
                        <SortHeading label={view[2]} column="label" sort={sort} onSort={onSort} className="min-w-[220px]" />
                        <SortHeading label="Campaigns" column="campaigns" sort={sort} onSort={onSort} className="text-right" />
                        <SortHeading label="Sent" column="sent" sort={sort} onSort={onSort} className="text-right" />
                        <SortHeading label="Opened" column="opened" sort={sort} onSort={onSort} />
                        <SortHeading label="Clicked" column="clicked" sort={sort} onSort={onSort} />
                        <SortHeading label="Bought" column="bought" sort={sort} onSort={onSort} className="text-right" />
                    </tr>
                </thead>
                <tbody>
                    {rows.map((row) => {
                        const own = ownTitle(row, by);
                        return (
                            <tr key={row.key ?? row.id} className="border-t border-slate-100 transition hover:bg-slate-50">
                                <td className="td min-w-[220px]">
                                    {by === 'campaign' ? (
                                        <>
                                            <Link to={`/campaigns/${row.id}`} className="font-medium text-slate-900 hover:text-indigo-700">
                                                {row.name}
                                            </Link>
                                            <div className="mt-0.5 flex max-w-md flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                                                <span>{fmtDate(row.started)}</span>
                                                {row.round > 0 && <Badge tone="indigo">{ordinal(row.round)} mailing</Badge>}
                                                {row.group && <span>Group: {row.group}</span>}
                                                <span>{row.template_name || 'own message'}</span>
                                            </div>
                                        </>
                                    ) : own ? (
                                        <span className="font-medium text-slate-900">{own}</span>
                                    ) : (
                                        <span className="text-slate-400">{title(row, by)}</span>
                                    )}
                                </td>
                                <td className="td text-right tabular-nums">{fmt(row.campaigns)}</td>
                                <td className="td text-right tabular-nums" title={`${fmt(row.people)} people`}>
                                    {fmt(row.sent)}
                                </td>
                                <td className="td">
                                    <Rate part={row.opened} whole={row.counted} top={max('opened')} />
                                </td>
                                <td className="td">
                                    <Rate part={row.clicked} whole={row.counted} top={max('clicked')} />
                                </td>
                                <td className="td text-right tabular-nums">
                                    {fmt(row.bought)}
                                    {row.bought > 0 && <span className="ml-1 text-xs text-slate-500">{percent(row.bought, row.sent)}</span>}
                                </td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}
