import { ArrowRight, Users, X } from 'lucide-react';
import { Link, useRouter } from '../lib/router.jsx';
import { useSelection } from '../lib/selection.jsx';
import { Button } from '../lib/ui.jsx';
import { fmt } from '../lib/format.js';

/** The bar at the bottom of every page: who is picked, and the way to the compose page. */
export default function BasketBar({ hidden = false }) {
    const selection = useSelection();
    const { navigate } = useRouter();
    if (hidden || selection.total === 0) return null;

    const parts = [
        ['candidates', 'candidate'],
        ['contacts', 'contact'],
        ['schools', 'school'],
    ]
        .filter(([type]) => selection.counts[type] > 0)
        .map(([type, noun]) => `${fmt(selection.counts[type])} ${noun}${selection.counts[type] === 1 ? '' : 's'}`);

    return (
        <div className="fixed inset-x-0 bottom-0 z-40 px-5 pb-5 pl-64">
            <div className="mx-auto flex max-w-3xl animate-fade-in items-center gap-4 rounded-2xl bg-slate-900 py-3 pl-5 pr-3 text-white shadow-pop">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-500/20 text-indigo-300">
                    <Users className="h-5 w-5" />
                </div>
                <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold">{fmt(selection.total)} selected</div>
                    <div className="truncate text-xs text-slate-300">{parts.join(' · ')}</div>
                </div>
                <Link to="/people" className="text-sm text-slate-300 hover:text-white" onClick={selection.clear}>
                    <X className="mr-1 inline h-4 w-4" />
                    Clear
                </Link>
                <Button icon={ArrowRight} onClick={() => navigate('/compose')}>
                    Compose email
                </Button>
            </div>
        </div>
    );
}
