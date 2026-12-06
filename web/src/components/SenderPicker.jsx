import { OrderDot, Badge } from '../lib/ui.jsx';
import { fmt } from '../lib/format.js';
import { ProviderIcon, providerLabel } from './ProviderIcon.jsx';

/** Can this inbox be used in a campaign right now? */
export const isUsable = (sender) => sender.enabled && sender.status !== 'error' && sender.has_credentials !== false;

export function SenderStatusBadge({ sender }) {
    // What is wrong with an inbox matters more than whether it is switched on.
    if (sender.status === 'error') return <Badge tone="rose" dot>Needs attention</Badge>;
    if (!sender.enabled) return <Badge tone="slate">Off</Badge>;
    if (sender.capped_today) return <Badge tone="amber">Limit reached</Badge>;
    if (sender.remaining_today <= 0) return <Badge tone="amber">Daily limit reached</Badge>;
    if (sender.status === 'unverified') return <Badge tone="sky">Not checked yet</Badge>;
    return <Badge tone="emerald" dot>Ready</Badge>;
}

/**
 * Choose and order the inboxes a campaign rotates through.
 *
 * Inboxes are numbered in the order they are picked, because that order is
 * the rotation: email 1 from inbox 1, email 2 from inbox 2, and so on.
 */
export default function SenderPicker({ senders, selectedIds, onChange, emailCount }) {
    const order = new Map(selectedIds.map((id, index) => [id, index + 1]));
    const selected = selectedIds.map((id) => senders.find((sender) => sender.id === id)).filter(Boolean);
    const usable = senders.filter(isUsable);
    const share = selected.length ? Math.ceil(emailCount / selected.length) : 0;

    const toggle = (id) => {
        // Switching off removes the inbox; switching on puts it at the end of the rotation.
        onChange(selectedIds.includes(id) ? selectedIds.filter((other) => other !== id) : [...selectedIds, id]);
    };

    const warnings = selected.filter((sender) => isUsable(sender) && sender.remaining_today < share);

    return (
        <div>
            <div className="mb-2 flex items-center justify-between gap-3">
                <span className="text-sm text-slate-600">
                    {selected.length === 0
                        ? 'No inbox picked yet.'
                        : selected.length === 1
                          ? 'Every email goes out from this one inbox.'
                          : `Emails rotate through ${selected.length} inboxes in this order.`}
                </span>
                {usable.length > 0 && (
                    <button type="button" className="link text-sm" onClick={() => onChange(usable.map((sender) => sender.id))}>
                        Use every usable inbox
                    </button>
                )}
            </div>

            <ul className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200">
                {senders.map((sender) => {
                    const picked = order.has(sender.id);
                    const usableInbox = isUsable(sender);
                    return (
                        <li key={sender.id}>
                            <button
                                type="button"
                                onClick={() => toggle(sender.id)}
                                aria-pressed={picked}
                                className={`flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition ${usableInbox ? 'hover:bg-slate-50' : 'hover:bg-slate-50/60'} ${
                                    picked ? 'bg-indigo-50/70' : ''
                                }`}
                            >
                                {picked ? (
                                    <OrderDot n={order.get(sender.id)} />
                                ) : (
                                    <span className={`h-5 w-5 shrink-0 rounded-full border-2 ${usableInbox ? 'border-slate-300' : 'border-slate-200'}`} />
                                )}
                                <ProviderIcon provider={sender.provider} className="h-5 w-5 shrink-0" />
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate text-sm font-medium text-slate-900">{sender.email}</span>
                                    <span className="block truncate text-xs text-slate-500">{providerLabel(sender)}</span>
                                </span>
                                <span className="hidden shrink-0 text-xs tabular-nums text-slate-500 sm:block" title="Sent today / daily limit">
                                    {fmt(sender.sent_today)} / {fmt(sender.daily_limit)}
                                </span>
                                <SenderStatusBadge sender={sender} />
                            </button>
                        </li>
                    );
                })}
            </ul>

            {selected.length > 0 && emailCount > 0 && (
                <div className="mt-3 space-y-1.5 text-sm">
                    <p className="text-slate-700">
                        About <span className="font-semibold text-slate-900">{fmt(share)} emails from each inbox</span>
                        <span className="text-slate-500">
                            {' '}
                            ({fmt(emailCount)} ÷ {selected.length}); the last few are spread so the counts differ by one at most.
                        </span>
                    </p>
                    {warnings.map((sender) => (
                        <p key={sender.id} className="text-amber-700">
                            <span className="font-medium">{sender.email}</span> can send only {fmt(sender.remaining_today)} more today (limit {fmt(sender.daily_limit)}). After that it
                            drops out until midnight and the other inboxes take its share. You can raise the limit on the Senders page.
                        </p>
                    ))}
                    {selected.some((sender) => sender.status === 'unverified' && sender.enabled) && (
                        <p className="text-slate-500">Inboxes marked “Not checked yet” are checked when they send their first email.</p>
                    )}
                </div>
            )}
        </div>
    );
}
