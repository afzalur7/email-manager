import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Tag } from 'lucide-react';
import { Button } from '../lib/ui.jsx';

/**
 * The tags that can be dropped into a subject or message, such as
 * {{contact.first_name}}. "Person" tags work for candidates and contacts
 * alike.
 */

const GROUPS = [
    {
        name: 'Person',
        audience: null,
        items: [
            ['First name', 'contact.first_name'],
            ['Last name', 'contact.last_name'],
            ['Email', 'contact.email'],
            ['Secondary email', 'contact.secondary_email'],
            ['Mobile', 'contact.mobile'],
            ['City', 'contact.mailing_city'],
            ['State', 'contact.mailing_state_code'],
            ['Zip code', 'contact.mailing_zip'],
        ],
    },
    {
        name: 'Candidate',
        audience: 'candidates',
        items: [
            ['Stage', 'candidate.candidate_stage'],
            ['Domain', 'candidate.primary_domain'],
            ['Certified', 'candidate.is_certified'],
            ['Experience (years)', 'candidate.experience_years'],
            ['Current salary', 'candidate.current_salary'],
            ['Expected salary', 'candidate.expected_salary'],
            ['Current hourly rate', 'candidate.current_hourly_rate'],
            ['Expected hourly rate', 'candidate.expected_hourly_rate'],
            ['Marketing status', 'candidate.marketed_status'],
        ],
    },
    {
        name: 'Contact',
        audience: 'contacts',
        items: [
            ['Job title', 'contact.job_title'],
            ['Department', 'contact.department'],
            ['Work phone', 'contact.work_phone'],
            ['Contact status', 'contact.contact_status'],
        ],
    },
    {
        name: 'School',
        audience: 'schools',
        items: [
            ['School name', 'school.school_name'],
            ['City', 'school.mailing_city'],
            ['State', 'school.mailing_state'],
            ['County', 'school.mailing_county'],
            ['Website', 'school.website'],
            ['School type', 'school.school_type'],
            ['Phone', 'school.contact_number'],
        ],
    },
    { name: 'You (the sender)', audience: null, items: [['Your name', 'sender.name'], ['Your email', 'sender.email']] },
    { name: 'Date', audience: null, items: [['Today', 'system.today_date'], ['Year', 'system.current_year']] },
];

/**
 * @param {object} props
 * @param {(tag: string) => void} props.onPick  Called with the tag text to insert.
 * @param {string[]} props.audience  Which lists are selected, so the groups that apply come first.
 */
export default function MergeTagMenu({ onPick, audience = [] }) {
    const [open, setOpen] = useState(false);
    const root = useRef(null);

    useEffect(() => {
        if (!open) return undefined;
        const close = (event) => {
            if (root.current && !root.current.contains(event.target)) setOpen(false);
        };
        document.addEventListener('mousedown', close);
        return () => document.removeEventListener('mousedown', close);
    }, [open]);

    // Groups that match what is being mailed come first; the rest stay available.
    const ordered = [...GROUPS].sort((a, b) => {
        const rank = (group) => (group.audience === null ? 0 : audience.includes(group.audience) ? -1 : 1);
        return rank(a) - rank(b);
    });

    return (
        <div ref={root} className="relative inline-block">
            <Button variant="secondary" size="sm" icon={Tag} onClick={() => setOpen((value) => !value)} aria-expanded={open}>
                Insert tag
                <ChevronDown className={`h-3.5 w-3.5 transition ${open ? 'rotate-180' : ''}`} />
            </Button>
            {open && (
                <div className="absolute right-0 top-full z-30 mt-2 max-h-80 w-64 animate-fade-in overflow-y-auto rounded-xl border border-slate-200 bg-white p-2 shadow-pop">
                    {ordered.map((group) => (
                        <div key={group.name}>
                            <div className="px-2.5 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{group.name}</div>
                            {group.items.map(([label, tag]) => (
                                <button
                                    key={tag}
                                    type="button"
                                    onClick={() => {
                                        onPick(`{{${tag}}}`);
                                        setOpen(false);
                                    }}
                                    className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-100"
                                >
                                    <span>{label}</span>
                                    <code className="font-mono text-[11px] text-slate-400">{tag.split('.').pop()}</code>
                                </button>
                            ))}
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}
