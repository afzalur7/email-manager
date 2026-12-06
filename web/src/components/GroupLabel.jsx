import { useEffect, useRef, useState } from 'react';
import { Badge, useToast } from '../lib/ui.jsx';
import { api } from '../lib/api.js';

/**
 * The group a campaign went to: a short name the sender gives it ("Pages
 * 1–3", "SPED teachers, MA"), so the statistics can combine campaigns that
 * emailed the same people. Click to set it, change it or clear it.
 *
 * `groups` are the names already in use, offered as the list is typed in.
 */
export default function GroupLabel({ campaign, groups = [], onChanged, className = '' }) {
    const toast = useToast();
    const [editing, setEditing] = useState(false);
    const [value, setValue] = useState(campaign.group || '');
    const input = useRef(null);

    useEffect(() => setValue(campaign.group || ''), [campaign.group]);
    useEffect(() => {
        if (editing) input.current?.focus();
    }, [editing]);

    const finish = async () => {
        const group = value.trim();
        setEditing(false);
        if (group === (campaign.group || '')) return;
        try {
            await api.patch(`/api/campaigns/${campaign.id}`, { group });
            onChanged?.();
        } catch (err) {
            toast.error(err.message);
        }
    };

    if (editing) {
        return (
            <span className={`inline-flex items-center gap-1 ${className}`}>
                <input
                    ref={input}
                    list="campaign-groups"
                    className="input !w-44 !rounded-lg !px-2 !py-1 text-xs"
                    value={value}
                    placeholder="For example: Pages 1–3"
                    maxLength={60}
                    onChange={(event) => setValue(event.target.value)}
                    onBlur={finish}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter') finish();
                        if (event.key === 'Escape') {
                            setValue(campaign.group || '');
                            setEditing(false);
                        }
                    }}
                />
                <datalist id="campaign-groups">
                    {groups.map((name) => (
                        <option key={name} value={name} />
                    ))}
                </datalist>
            </span>
        );
    }

    return (
        <button
            type="button"
            title={campaign.group ? 'Change or clear this group' : 'Name the group these people belong to — it combines campaigns in the statistics'}
            onClick={() => setEditing(true)}
            className={`inline-flex max-w-full items-center rounded-full text-left transition hover:opacity-80 ${className}`}
        >
            {campaign.group ? (
                <Badge tone="indigo" className="max-w-full">
                    <span className="truncate">{campaign.group}</span>
                </Badge>
            ) : (
                <span className="inline-flex items-center gap-1 rounded-full border border-dashed border-slate-300 px-2 py-0.5 text-xs font-medium text-slate-400 hover:border-indigo-300 hover:text-indigo-600">
                    + group
                </span>
            )}
        </button>
    );
}
