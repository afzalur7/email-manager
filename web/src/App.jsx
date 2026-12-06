import { Component, useEffect, useState } from 'react';
import { AlertTriangle, Ban, BarChart3, FileText, Mail, RefreshCw, Send, Users } from 'lucide-react';
import { Link, RouterProvider, usePathParts } from './lib/router.jsx';
import { SelectionProvider, useSelection } from './lib/selection.jsx';
import { Button, ToastProvider } from './lib/ui.jsx';
import { api } from './lib/api.js';
import { fmt } from './lib/format.js';
import BasketBar from './components/BasketBar.jsx';
import People from './pages/People.jsx';
import Compose from './pages/Compose.jsx';
import Campaigns from './pages/Campaigns.jsx';
import CampaignDetail from './pages/CampaignDetail.jsx';
import Statistics from './pages/Statistics.jsx';
import Senders from './pages/Senders.jsx';
import Templates from './pages/Templates.jsx';
import BlockedAddresses from './pages/BlockedAddresses.jsx';

const NAV = [
    { to: '/people', label: 'People', icon: Users, match: ['people', 'compose'] },
    { to: '/campaigns', label: 'Campaigns', icon: Send, match: ['campaigns'] },
    { to: '/statistics', label: 'Statistics', icon: BarChart3, match: ['statistics'] },
    { to: '/templates', label: 'Templates', icon: FileText, match: ['templates'] },
    { to: '/senders', label: 'Senders', icon: Mail, match: ['senders'] },
    { to: '/blocked', label: 'Blocked addresses', icon: Ban, match: ['blocked'] },
];

/** Which lists are in the selection, for putting the relevant merge tags first. */
function useAudience() {
    const selection = useSelection();
    return ['candidates', 'contacts', 'schools'].filter((type) => selection.counts[type] > 0);
}

function Page() {
    const parts = usePathParts();
    const [head, second] = parts;
    const audience = useAudience();

    if (head === 'compose') return <Compose audience={audience} />;
    if (head === 'campaigns') return second ? <CampaignDetail id={second} /> : <Campaigns />;
    if (head === 'statistics') return <Statistics />;
    if (head === 'templates') return <Templates />;
    if (head === 'senders') return <Senders />;
    if (head === 'blocked') return <BlockedAddresses />;
    return <People />;
}

/** Shows a page fault as a message with a way back, instead of an empty screen. */
class PageBoundary extends Component {
    constructor(props) {
        super(props);
        this.state = { error: null };
    }

    static getDerivedStateFromError(error) {
        return { error };
    }

    componentDidCatch(error) {
        console.error(error);
    }

    render() {
        const { error } = this.state;
        if (!error) return this.props.children;
        return (
            <div className="mx-auto mt-16 max-w-md rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-card">
                <AlertTriangle className="mx-auto h-6 w-6 text-rose-500" />
                <h2 className="mt-3 text-base font-semibold text-slate-900">This page ran into a problem</h2>
                <p className="mt-1 text-sm text-slate-500">{error.message}</p>
                <div className="mt-5 flex justify-center gap-2">
                    <Button variant="secondary" icon={RefreshCw} onClick={() => this.setState({ error: null })}>
                        Try again
                    </Button>
                    <Link to="/people" className="link text-sm">
                        Back to People
                    </Link>
                </div>
            </div>
        );
    }
}

function Sidebar() {
    const [head] = usePathParts();
    const [meta, setMeta] = useState(null);

    useEffect(() => {
        api.get('/api/meta')
            .then(setMeta)
            .catch(() => setMeta({ error: true }));
    }, []);

    const counts = meta?.people?.counts;

    return (
        <aside className="fixed inset-y-0 left-0 z-30 flex w-60 flex-col border-r border-slate-200 bg-white">
            <div className="flex items-center gap-3 px-5 pb-4 pt-5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm shadow-indigo-200">
                    <Mail className="h-5 w-5" />
                </div>
                <div className="leading-tight">
                    <div className="text-sm font-semibold text-slate-900">Email Manager</div>
                    <div className="text-xs text-slate-500">Bulk email</div>
                </div>
            </div>

            <nav className="mt-2 space-y-0.5 px-3">
                {NAV.map(({ to, label, icon: Icon, match }) => {
                    const active = match.includes(head) || (to === '/people' && !head);
                    return (
                        <Link
                            key={to}
                            to={to}
                            className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition ${
                                active ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                            }`}
                        >
                            <Icon className="h-4 w-4" />
                            {label}
                        </Link>
                    );
                })}
            </nav>

            <div className="mt-auto px-5 pb-5">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed text-slate-600">
                    <div className="font-semibold text-slate-700">People</div>
                    {!meta ? (
                        <div className="text-slate-400">Checking…</div>
                    ) : meta.error || !meta.people?.ok ? (
                        <div className="text-rose-600">The people database cannot be reached.</div>
                    ) : (
                        <div>
                            {fmt(counts.candidates)} candidates, {fmt(counts.contacts)} contacts, {fmt(counts.schools)} schools
                        </div>
                    )}
                </div>
            </div>
        </aside>
    );
}

function Shell() {
    const [head] = usePathParts();
    // On the compose page the selection is shown in the page itself.
    const hideBasket = head === 'compose';

    return (
        <div className="min-h-screen">
            <Sidebar />
            <main className="pl-60">
                <div className="mx-auto max-w-[1440px] px-8 pb-28 pt-6">
                    <PageBoundary>
                        <Page />
                    </PageBoundary>
                </div>
            </main>
            <BasketBar hidden={hideBasket} />
        </div>
    );
}

export default function App() {
    return (
        <RouterProvider>
            <ToastProvider>
                <SelectionProvider>
                    <Shell />
                </SelectionProvider>
            </ToastProvider>
        </RouterProvider>
    );
}
