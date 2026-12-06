import { fmtDateTime, fmtRelative } from '../lib/format.js';

/** When this app last emailed this person. */
export default function LastEmailed({ app, now = Date.now() }) {
    if (!app) return <span className="text-slate-400">Never</span>;
    return (
        <span className="block" title={`Sent from Email Manager on ${fmtDateTime(app)}`}>
            {fmtRelative(app, now)}
        </span>
    );
}
