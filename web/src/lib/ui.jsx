import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, Info, Loader2, X } from 'lucide-react';
import { fmt } from './format.js';

// ── buttons ───────────────────────────────────────────────────────────────

const BUTTON_VARIANTS = {
    primary: 'bg-indigo-600 text-white shadow-sm shadow-indigo-200 hover:bg-indigo-700 disabled:bg-indigo-300',
    secondary: 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 disabled:text-slate-400',
    ghost: 'text-slate-700 hover:bg-slate-100 disabled:text-slate-400',
    danger: 'bg-rose-600 text-white shadow-sm hover:bg-rose-700 disabled:bg-rose-300',
};
const BUTTON_SIZES = {
    sm: 'gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold',
    md: 'gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold',
    lg: 'gap-2 rounded-xl px-5 py-3 text-sm font-semibold',
};

/** The classes of a button, for an element that has to be something else (a download link, for instance). */
export function buttonClass({ variant = 'primary', size = 'md', className = '' } = {}) {
    return `inline-flex shrink-0 items-center justify-center whitespace-nowrap transition active:scale-[0.98] disabled:cursor-not-allowed ${BUTTON_VARIANTS[variant]} ${BUTTON_SIZES[size]} ${className}`;
}

export function Button({ variant = 'primary', size = 'md', icon: Icon, loading = false, children, className = '', type = 'button', ...rest }) {
    return (
        <button
            type={type}
            className={`${buttonClass({ variant, size, className })} disabled:shadow-none disabled:active:scale-100`}
            {...rest}
        >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : Icon ? <Icon className="h-4 w-4" /> : null}
            {children}
        </button>
    );
}

// ── small pieces ──────────────────────────────────────────────────────────

const BADGE_TONES = {
    slate: 'bg-slate-100 text-slate-700 ring-slate-200',
    indigo: 'bg-indigo-50 text-indigo-700 ring-indigo-100',
    sky: 'bg-sky-50 text-sky-700 ring-sky-100',
    emerald: 'bg-emerald-50 text-emerald-700 ring-emerald-100',
    amber: 'bg-amber-50 text-amber-800 ring-amber-200',
    rose: 'bg-rose-50 text-rose-700 ring-rose-100',
};

export function Badge({ tone = 'slate', dot = false, className = '', children }) {
    return (
        <span
            className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${BADGE_TONES[tone]} ${className}`}
        >
            {dot && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
            {children}
        </span>
    );
}

export function Card({ title, description, actions, children, className = '', padded = true }) {
    return (
        <section className={`card ${className}`}>
            {(title || actions) && (
                <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-6 py-4">
                    <div>
                        {title && <h2 className="text-[15px] font-semibold text-slate-900">{title}</h2>}
                        {description && <p className="mt-0.5 text-sm text-slate-500">{description}</p>}
                    </div>
                    {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
                </header>
            )}
            <div className={padded ? 'px-6 py-5' : ''}>{children}</div>
        </section>
    );
}

export function Spinner({ label = 'Loading…', className = '' }) {
    return (
        <div className={`flex items-center justify-center gap-2 py-10 text-sm text-slate-500 ${className}`}>
            <Loader2 className="h-4 w-4 animate-spin" />
            {label}
        </div>
    );
}

/** A labelled input. The label names the input alone: hints and errors sit outside it. */
export function Field({ label, hint, error, children, className = '' }) {
    return (
        <div className={className}>
            <label className="block">
                {label && <span className="label">{label}</span>}
                {children}
            </label>
            {error ? <p className="mt-1.5 text-xs font-medium text-rose-600">{error}</p> : hint ? <p className="mt-1.5 text-xs text-slate-500">{hint}</p> : null}
        </div>
    );
}

export function Checkbox({ checked, indeterminate = false, onChange, disabled = false, className = '', ...rest }) {
    const input = useRef(null);
    useEffect(() => {
        if (input.current) input.current.indeterminate = indeterminate;
    }, [indeterminate]);
    return (
        <input
            ref={input}
            type="checkbox"
            checked={checked}
            onChange={onChange}
            disabled={disabled}
            className={`h-4 w-4 cursor-pointer rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 disabled:cursor-not-allowed disabled:text-slate-300 ${className}`}
            {...rest}
        />
    );
}

export function Toggle({ checked, onChange, label, disabled = false }) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={checked}
            disabled={disabled}
            onClick={() => onChange(!checked)}
            className={`inline-flex items-center gap-2.5 text-left text-sm disabled:cursor-not-allowed disabled:opacity-60 ${disabled ? '' : 'cursor-pointer'}`}
        >
            <span className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition ${checked ? 'bg-indigo-600' : 'bg-slate-300'}`}>
                <span className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition ${checked ? 'translate-x-[19px]' : 'translate-x-[3px]'}`} />
            </span>
            {label}
        </button>
    );
}

export function ProgressBar({ value, max, tone = 'indigo', className = '' }) {
    const percent = max > 0 ? Math.min(100, (value / max) * 100) : 0;
    const tones = { indigo: 'bg-indigo-500', emerald: 'bg-emerald-500', amber: 'bg-amber-500', rose: 'bg-rose-500', slate: 'bg-slate-400' };
    return (
        <div className={`h-1.5 w-full overflow-hidden rounded-full bg-slate-100 ${className}`}>
            <div className={`h-full rounded-full transition-all duration-500 ${tones[tone]}`} style={{ width: `${percent}%` }} />
        </div>
    );
}

export function Stat({ label, value, tone = 'slate', hint }) {
    const tones = { slate: 'text-slate-900', indigo: 'text-indigo-600', emerald: 'text-emerald-600', amber: 'text-amber-600', rose: 'text-rose-600', sky: 'text-sky-600' };
    return (
        <div className="rounded-2xl border border-slate-200 bg-white px-5 py-4">
            <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</div>
            <div className={`mt-1 text-2xl font-semibold tabular-nums ${tones[tone]}`}>{value}</div>
            {hint && <div className="mt-0.5 text-xs text-slate-500">{hint}</div>}
        </div>
    );
}

export function EmptyState({ icon: Icon, title, text, action }) {
    return (
        <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
            {Icon && (
                <div className="mb-4 rounded-2xl bg-slate-100 p-3 text-slate-400">
                    <Icon className="h-6 w-6" />
                </div>
            )}
            <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
            {text && <p className="mt-1 max-w-md text-sm text-slate-500">{text}</p>}
            {action && <div className="mt-5">{action}</div>}
        </div>
    );
}

export function Notice({ tone = 'info', title, children, action }) {
    const styles = {
        info: { box: 'border-sky-200 bg-sky-50 text-sky-900', Icon: Info, icon: 'text-sky-600' },
        warning: { box: 'border-amber-200 bg-amber-50 text-amber-900', Icon: AlertTriangle, icon: 'text-amber-600' },
        success: { box: 'border-emerald-200 bg-emerald-50 text-emerald-900', Icon: CheckCircle2, icon: 'text-emerald-600' },
        danger: { box: 'border-rose-200 bg-rose-50 text-rose-900', Icon: AlertTriangle, icon: 'text-rose-600' },
    };
    const { box, Icon, icon } = styles[tone];
    return (
        <div className={`flex items-start gap-3 rounded-xl border p-4 text-sm ${box}`}>
            <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${icon}`} />
            <div className="min-w-0 flex-1">
                {title && <p className="font-semibold">{title}</p>}
                {children && <div className={`${title ? 'mt-0.5' : ''} leading-relaxed`}>{children}</div>}
                {action && <div className="mt-3">{action}</div>}
            </div>
        </div>
    );
}

/** A number in a small circle: the position of an inbox in the rotation. */
export function OrderDot({ n }) {
    return <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-[11px] font-bold text-white">{n}</span>;
}

// ── dialog ────────────────────────────────────────────────────────────────

export function Modal({ open, onClose, title, description, children, footer, size = 'max-w-lg' }) {
    useEffect(() => {
        if (!open) return undefined;
        const onKey = (event) => {
            if (event.key === 'Escape') onClose?.();
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, [open, onClose]);

    if (!open) return null;
    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div className="absolute inset-0 bg-slate-900/45" onClick={onClose} />
            <div role="dialog" aria-modal="true" className={`relative flex max-h-[90vh] w-full animate-fade-in flex-col rounded-2xl bg-white shadow-pop ${size}`}>
                <header className="flex items-start justify-between gap-4 border-b border-slate-100 px-6 py-4">
                    <div className="min-w-0">
                        <h2 className="text-base font-semibold text-slate-900">{title}</h2>
                        {description && <p className="mt-0.5 text-sm text-slate-500">{description}</p>}
                    </div>
                    <button type="button" onClick={onClose} aria-label="Close" className="-mr-1 rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700">
                        <X className="h-5 w-5" />
                    </button>
                </header>
                <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">{children}</div>
                {footer && <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 px-6 py-4">{footer}</footer>}
            </div>
        </div>
    );
}

export function ConfirmDialog({ open, onClose, onConfirm, title, children, confirmLabel = 'Confirm', danger = false, busy = false }) {
    return (
        <Modal
            open={open}
            onClose={busy ? undefined : onClose}
            title={title}
            size="max-w-md"
            footer={
                <>
                    <Button variant="secondary" onClick={onClose} disabled={busy}>
                        Cancel
                    </Button>
                    <Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm} loading={busy}>
                        {confirmLabel}
                    </Button>
                </>
            }
        >
            <div className="text-sm leading-relaxed text-slate-600">{children}</div>
        </Modal>
    );
}

// ── paging through a long list ───────────────────────────────────────────

export function Pagination({ page, pageSize, total, onPage, onPageSize, noun = 'rows' }) {
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
    const to = Math.min(page * pageSize, total);
    const [typed, setTyped] = useState('');
    useEffect(() => setTyped(''), [page]);

    const jump = () => {
        const wanted = Number.parseInt(typed, 10);
        if (Number.isFinite(wanted) && wanted >= 1 && wanted <= pages) onPage(wanted);
        setTyped('');
    };

    return (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
            <div className="flex items-center gap-3 text-slate-500">
                <span className="tabular-nums">
                    {fmt(from)}–{fmt(to)} of {fmt(total)} {noun}
                </span>
                {onPageSize && (
                    <select className="select !w-auto !py-1.5 text-xs" value={pageSize} onChange={(event) => onPageSize(Number(event.target.value))} aria-label="Rows per page">
                        {[25, 50, 100, 200].map((size) => (
                            <option key={size} value={size}>
                                {size} per page
                            </option>
                        ))}
                    </select>
                )}
            </div>
            <div className="flex items-center gap-2">
                <Button variant="secondary" size="sm" onClick={() => onPage(page - 1)} disabled={page <= 1} aria-label="Previous page">
                    <ChevronLeft className="h-3.5 w-3.5" />
                </Button>
                <span className="flex items-center gap-1.5 text-slate-600">
                    Page
                    <input
                        className="input !w-16 !px-2 !py-1 text-center text-xs"
                        value={typed}
                        placeholder={String(page)}
                        onChange={(event) => setTyped(event.target.value.replace(/[^0-9]/g, ''))}
                        onKeyDown={(event) => event.key === 'Enter' && jump()}
                        onBlur={jump}
                        aria-label="Go to page"
                    />
                    of {fmt(pages)}
                </span>
                <Button variant="secondary" size="sm" onClick={() => onPage(page + 1)} disabled={page >= pages} aria-label="Next page">
                    <ChevronRight className="h-3.5 w-3.5" />
                </Button>
            </div>
        </div>
    );
}

// ── messages that appear for a moment ─────────────────────────────────────

const ToastContext = createContext(null);

const TOAST_STYLES = {
    success: { Icon: CheckCircle2, icon: 'text-emerald-500' },
    error: { Icon: AlertTriangle, icon: 'text-rose-500' },
    info: { Icon: Info, icon: 'text-indigo-500' },
};

export function ToastProvider({ children }) {
    const [toasts, setToasts] = useState([]);

    const dismiss = useCallback((id) => setToasts((list) => list.filter((toast) => toast.id !== id)), []);
    const push = useCallback(
        (tone, message, options = {}) => {
            const id = `${Date.now()}-${Math.random()}`;
            setToasts((list) => [...list.slice(-2), { id, tone, message }]);
            // Bad news stays until it is read; the rest goes away by itself.
            const timeout = options.sticky ? 14000 : tone === 'error' ? 9000 : 4500;
            setTimeout(() => dismiss(id), timeout);
        },
        [dismiss],
    );

    const toast = useMemo(
        () => ({
            success: (message, options) => push('success', message, options),
            error: (message, options) => push('error', message, options),
            info: (message, options) => push('info', message, options),
        }),
        [push],
    );

    return (
        <ToastContext.Provider value={toast}>
            {children}
            <div className="pointer-events-none fixed right-5 top-5 z-[70] flex w-[calc(100%-2.5rem)] max-w-md flex-col gap-2">
                {toasts.map(({ id, tone, message }) => {
                    const { Icon, icon } = TOAST_STYLES[tone];
                    return (
                        <div key={id} role={tone === 'error' ? 'alert' : 'status'} className="pointer-events-auto flex animate-fade-in items-start gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm shadow-pop">
                            <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${icon}`} />
                            <div className="min-w-0 flex-1 whitespace-pre-line leading-relaxed text-slate-700">{message}</div>
                            <button type="button" onClick={() => dismiss(id)} aria-label="Dismiss" className="-mr-1 rounded p-0.5 text-slate-400 hover:text-slate-700">
                                <X className="h-4 w-4" />
                            </button>
                        </div>
                    );
                })}
            </div>
        </ToastContext.Provider>
    );
}

export function useToast() {
    return useContext(ToastContext);
}
