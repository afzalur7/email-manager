import { useState } from 'react';
import { CheckCircle2, Copy, KeyRound } from 'lucide-react';
import { api } from '../lib/api.js';
import { useAction, useAsync, useFetch } from '../lib/hooks.js';
import { Button, Field, Modal, Notice, Toggle, buttonClass, useToast } from '../lib/ui.jsx';
import { ProviderIcon } from './ProviderIcon.jsx';

/**
 * The ways an inbox can be added:
 *
 *   - by signing in with Microsoft, for Outlook and Microsoft 365 mailboxes
 *     (school / A1 accounts included), which needs no password;
 *   - by signing in with Google, for Gmail and Google Workspace;
 *   - with a username and an app password, for any mailbox over SMTP.
 *
 * The sign-ins go through this app's own Google and Microsoft apps. Each app
 * has to know this app's return address, so the dialog checks that beforehand
 * and, if it is missing, shows the address to register.
 */

const SIGNINS = [
    {
        provider: 'microsoft',
        kind: 'outlook',
        name: 'Microsoft',
        title: 'Outlook / Microsoft 365',
        description: 'Personal Outlook and Microsoft 365 mailboxes, including school (A1) accounts. No password needed.',
        register: 'In the Microsoft Entra admin center, open App registrations → the app made for Email Manager → Authentication → Add a redirect URI, and add this address:',
    },
    {
        provider: 'google',
        kind: 'gmail',
        name: 'Google',
        title: 'Gmail / Google Workspace',
        description: 'Personal Gmail and Google Workspace mailboxes. No password needed.',
        register: 'In the Google Cloud Console, open APIs & services → Credentials → the OAuth 2.0 Client ID made for Email Manager → Authorized redirect URIs, and add this address:',
        tip: 'On Google\u2019s permissions page, keep \u201cSend email on your behalf\u201d switched on \u2014 without it the inbox cannot send.',
    },
];

const SMTP_PRESETS = [
    {
        label: 'Gmail / Google Workspace',
        host: 'smtp.gmail.com',
        port: 587,
        secure: false,
        hint: 'Needs an app password, not the account password.',
    },
    {
        label: 'Outlook / Microsoft 365',
        host: 'smtp.office365.com',
        port: 587,
        secure: false,
        hint: 'Most Microsoft 365 and school (A1) tenants block this. Use “Sign in with Microsoft” instead.',
    },
    { label: 'Another provider', host: '', port: 587, secure: false, hint: 'Port 587 is the usual one; port 465 uses implicit TLS.' },
];

const BLANK_INBOX = { email: '', fromName: '', host: '', port: 587, secure: false, user: '', password: '', dailyLimit: 150 };

export default function AddInboxDialog({ onClose, onSmtp }) {
    const setup = useFetch('/api/connect/setup', undefined, []);

    return (
        <Modal
            open
            onClose={onClose}
            title="Add an inbox"
            description="Pick how you want to add it. You can come back and add more at any time."
            size="max-w-2xl"
            footer={
                <Button variant="secondary" onClick={onClose}>
                    Close
                </Button>
            }
        >
            <div className="space-y-3">
                {SIGNINS.map((signin) => (
                    <SignInCard key={signin.provider} {...signin} redirectUri={setup.data?.[signin.provider]?.redirectUri} />
                ))}

                <div className="flex flex-wrap items-start gap-3 rounded-xl border border-slate-200 p-4">
                    <div className="flex h-6 w-6 shrink-0 items-center justify-center text-slate-500">
                        <KeyRound className="h-5 w-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                        <h3 className="text-sm font-semibold text-slate-900">Username and app password</h3>
                        <p className="mt-0.5 text-sm text-slate-500">
                            Any mail provider. Works for Gmail and Google Workspace with an app password. Microsoft 365 and school tenants usually block it, so use the
                            sign-in above for those.
                        </p>
                    </div>
                    <Button variant="secondary" className="shrink-0" onClick={onSmtp}>
                        Add with username and password
                    </Button>
                </div>
            </div>
        </Modal>
    );
}

/** One sign-in: what it is for, whether it is ready, and the way to start it. */
function SignInCard({ provider, kind, name, title, description, register, tip, redirectUri }) {
    const toast = useToast();
    const status = useAsync(() => api.get(`/api/connect/${provider}/status`), [provider]);
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(redirectUri);
            toast.success('Address copied.');
        } catch {
            toast.info(redirectUri);
        }
    };

    const ready = status.data;
    let note;
    if (!ready && status.loading) {
        note = <p className="text-xs text-slate-500">Checking that {name} will accept this app…</p>;
    } else if (ready && !ready.configured) {
        note = (
            <Notice tone="warning" title={`Not set up yet`}>
                The {name} app is not configured in the .env file, so inboxes cannot sign in with {name}.
            </Notice>
        );
    } else if (ready?.setupNeeded === true) {
        note = (
            <Notice
                tone="warning"
                title="One-time setup needed"
                action={
                    <Button size="sm" variant="secondary" icon={Copy} onClick={copy}>
                        Copy address
                    </Button>
                }
            >
                <p>{register}</p>
                <code className="mt-2 block break-all rounded-lg bg-white px-3 py-2 font-mono text-xs text-slate-700 ring-1 ring-slate-200">{redirectUri}</code>
                <p className="mt-2">Until then, {name} refuses the sign-in. A new address takes effect within a few minutes.</p>
            </Notice>
        );
    } else if (ready?.setupNeeded === false) {
        note = (
            <>
                <p className="flex items-start gap-1.5 text-xs text-emerald-700">
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                        Ready. You sign in to the inbox on {name}&rsquo;s own page. The app then asks to send mail from it, to know its address, and to
                    read bounce notices so refused addresses can be blocked automatically. Nothing else.
                    </span>
                </p>
                {tip ? <p className="mt-1.5 text-xs text-slate-500">{tip}</p> : null}
            </>
        );
    } else {
        note = (
            <p className="text-xs text-slate-500">
                Could not check beforehand. If {name}&rsquo;s page refuses, add <code className="break-all font-mono text-[11px] text-slate-700">{redirectUri}</code> to the
                app&rsquo;s settings.
            </p>
        );
    }

    return (
        <div className="rounded-xl border border-slate-200 p-4">
            <div className="flex flex-wrap items-start gap-3">
                <ProviderIcon provider={kind} className="mt-0.5 h-6 w-6 shrink-0" />
                <div className="min-w-0 flex-1">
                    <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
                    <p className="mt-0.5 text-sm text-slate-500">{description}</p>
                </div>
                {ready && !ready.configured ? (
                    <Button className="shrink-0" disabled>
                        Sign in with {name}
                    </Button>
                ) : (
                    <a href={`/connect/${provider}/start`} className={buttonClass({ className: 'shrink-0' })}>
                        Sign in with {name}
                    </a>
                )}
            </div>
            <div className="mt-3">{note}</div>
        </div>
    );
}

/** The username-and-password form. If the login is refused, what was typed stays here to be corrected. */
export function SmtpFormDialog({ onClose, onSaved }) {
    const toast = useToast();
    const [preset, setPreset] = useState(0);
    const [form, setForm] = useState(BLANK_INBOX);
    const [usernameEdited, setUsernameEdited] = useState(false);
    const [formError, setFormError] = useState(null);
    /** The inbox once it has been created, so a corrected password updates it instead of adding it twice. */
    const [savedId, setSavedId] = useState(null);
    const { busy, run } = useAction();

    const change = (key) => (event) => setForm((previous) => ({ ...previous, [key]: event.target.type === 'checkbox' ? event.target.checked : event.target.value }));
    // The username is the address, which is what Gmail and Outlook expect, unless something else is typed.
    const username = usernameEdited ? form.user : form.email;

    const save = () =>
        run(async () => {
            setFormError(null);
            const settings = {
                email: form.email,
                host: form.host,
                port: Number(form.port),
                secure: form.secure,
                user: username,
                password: form.password,
                dailyLimit: Number(form.dailyLimit),
                fromName: form.fromName,
            };
            try {
                let outcome;
                if (savedId) {
                    await api.patch(`/api/senders/${savedId}`, { smtp: { host: settings.host, port: settings.port, secure: settings.secure, user: settings.user, password: settings.password } });
                    outcome = await api.post(`/api/senders/${savedId}/verify`);
                } else {
                    const result = await api.post('/api/senders', settings);
                    outcome = result.verification;
                    if (result.sender?.id) setSavedId(result.sender.id);
                }
                onSaved();
                if (outcome.ok) {
                    toast.success(`${settings.email.trim()} added: ${outcome.message}`);
                    onClose();
                } else {
                    setFormError(outcome.message);
                }
            } catch (err) {
                setFormError(err.message);
            }
        });

    return (
        <Modal
            open
            onClose={onClose}
            title="Add with username and app password"
            description="For a mailbox you sign in to with a username and an app password: Gmail, Google Workspace, or another provider."
            size="max-w-lg"
            footer={
                <>
                    <Button variant="secondary" onClick={onClose} disabled={busy}>
                        Cancel
                    </Button>
                    <Button onClick={save} loading={busy} icon={KeyRound}>
                        {savedId ? 'Check again' : 'Add and check'}
                    </Button>
                </>
            }
        >
            <form
                className="space-y-4"
                onSubmit={(event) => {
                    event.preventDefault();
                    save();
                }}
            >
                <Field label="Kind of mailbox">
                    <div className="grid grid-cols-3 gap-2">
                        {SMTP_PRESETS.map((option, index) => (
                            <button
                                key={option.label}
                                type="button"
                                onClick={() => {
                                    setPreset(index);
                                    setForm((previous) => ({ ...previous, host: option.host, port: option.port, secure: option.secure }));
                                }}
                                className={`rounded-xl border px-2 py-2.5 text-xs font-semibold transition ${
                                    preset === index ? 'border-indigo-300 bg-indigo-50 text-indigo-700' : 'border-slate-300 text-slate-600 hover:bg-slate-50'
                                }`}
                            >
                                {option.label}
                            </button>
                        ))}
                    </div>
                    <p className="mt-1.5 text-xs text-slate-500">{SMTP_PRESETS[preset].hint}</p>
                </Field>

                <div className="grid grid-cols-2 gap-3">
                    <Field label="Email address">
                        <input className="input" type="email" required value={form.email} onChange={change('email')} placeholder="name@gmail.com" autoFocus />
                    </Field>
                    <Field label="Daily limit">
                        <input className="input" type="number" min={1} max={5000} required value={form.dailyLimit} onChange={change('dailyLimit')} />
                    </Field>
                </div>

                <Field label="Name shown to recipients" hint="Optional. Goes in front of the address.">
                    <input className="input" value={form.fromName} onChange={change('fromName')} placeholder="For example: Zara Qureshi" />
                </Field>

                <div className="grid grid-cols-[1fr_110px] gap-3">
                    <Field label="SMTP server">
                        <input className="input" required value={form.host} onChange={change('host')} placeholder="smtp.gmail.com" />
                    </Field>
                    <Field label="Port">
                        <input className="input" type="number" min={1} max={65535} required value={form.port} onChange={change('port')} />
                    </Field>
                </div>

                <div className="grid grid-cols-2 gap-3">
                    <Field label="Username" hint="Filled in with the address, which is what Gmail and Outlook expect.">
                        <input
                            className="input"
                            required
                            value={username}
                            onChange={(event) => {
                                setUsernameEdited(true);
                                setForm((previous) => ({ ...previous, user: event.target.value }));
                            }}
                            autoComplete="off"
                        />
                    </Field>
                    <Field label="App password" hint="Not the account password.">
                        <input className="input" type="password" required value={form.password} onChange={change('password')} autoComplete="new-password" />
                    </Field>
                </div>

                <Notice tone="info">
                    Gmail and Google Workspace: turn on 2-Step Verification for the account, then create an app password at{' '}
                    <span className="font-medium">myaccount.google.com/apppasswords</span>. Spaces in the app password can be left out.
                </Notice>

                <Toggle checked={form.secure} onChange={(value) => setForm((previous) => ({ ...previous, secure: value }))} label="Use implicit TLS (usual for port 465)" />

                {formError && <Notice tone="danger">{formError}</Notice>}
            </form>
        </Modal>
    );
}
