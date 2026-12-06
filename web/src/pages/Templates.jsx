import { useState } from 'react';
import { FileText, Pencil, Plus, Trash2 } from 'lucide-react';
import { useAction, useFetch } from '../lib/hooks.js';
import { api } from '../lib/api.js';
import { fmtDateTime } from '../lib/format.js';
import { Button, EmptyState, Modal, Notice, Field, Spinner, buttonClass, useToast } from '../lib/ui.jsx';
import EmailEditor from '../components/EmailEditor.jsx';

/**
 * The templates a campaign can start from. They belong to this app and live
 * in its own database: made, changed and removed here.
 */
export default function Templates() {
    const toast = useToast();
    const list = useFetch('/api/templates', undefined, []);
    const [editing, setEditing] = useState(null); // { id?, name, subject, body }
    const [deleting, setDeleting] = useState(null);
    const rows = list.data?.rows ?? [];

    const save = useAction();
    const doSave = async () => {
        const result = editing.id
            ? await api.patch(`/api/templates/${editing.id}`, { name: editing.name, subject: editing.subject, body: editing.body })
            : await api.post('/api/templates', { name: editing.name, subject: editing.subject, body: editing.body });
        if (result.error) {
            toast.error(result.error);
            return;
        }
        toast.success(editing.id ? 'Template saved.' : 'Template created.');
        setEditing(null);
        list.reload();
    };

    const remove = async () => {
        const result = await api.del(`/api/templates/${deleting.id}`);
        if (result.error) return toast.error(result.error);
        toast.success(`Removed "${deleting.name}".`);
        setDeleting(null);
        list.reload();
    };

    return (
        <div>
            <header className="flex flex-wrap items-start justify-between gap-4">
                <div>
                    <h1 className="text-xl font-semibold text-slate-900">Templates</h1>
                    <p className="mt-1 text-sm text-slate-600">What a campaign starts from. {rows.length ? `${rows.length} template${rows.length === 1 ? '' : 's'}.` : 'None yet.'}</p>
                </div>
                <Button icon={Plus} onClick={() => setEditing({ name: '', subject: '', body: '' })}>
                    New template
                </Button>
            </header>

            {list.error ? (
                <div className="mt-5">
                    <Notice tone="danger">{list.error.message}</Notice>
                </div>
            ) : !list.data ? (
                <Spinner label="Loading templates…" />
            ) : rows.length === 0 ? (
                <div className="mt-5">
                    <EmptyState
                        icon={FileText}
                        title="No templates yet"
                        text="Write a message once, and start later campaigns from it."
                        action={
                            <Button variant="secondary" icon={Plus} onClick={() => setEditing({ name: '', subject: '', body: '' })}>
                                New template
                            </Button>
                        }
                    />
                </div>
            ) : (
                <section className="card mt-5 overflow-hidden">
                    <table className="w-full border-collapse">
                        <thead>
                            <tr className="bg-slate-50/60">
                                <th className="th">Name</th>
                                <th className="th">Subject</th>
                                <th className="th">Changed</th>
                                <th className="th w-56 text-right">Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((template) => (
                                <tr key={template.id} className="border-t border-slate-100 hover:bg-slate-50">
                                    <td className="td font-medium text-slate-900">{template.name}</td>
                                    <td className="td max-w-md">
                                        <span className="block truncate text-slate-600">{template.subject || <span className="text-slate-400">—</span>}</span>
                                    </td>
                                    <td className="td whitespace-nowrap text-slate-500">
                                        {template.updated_at ? fmtDateTime(template.updated_at) : <span className="text-slate-400">—</span>}
                                    </td>
                                    <td className="td">
                                        <div className="flex justify-end gap-1.5">
                                            <button type="button" className={buttonClass({ variant: 'secondary', size: 'sm' })} onClick={() => setEditing({ ...template })}>
                                                <Pencil className="h-3.5 w-3.5" />
                                                Edit
                                            </button>
                                            <button type="button" className={buttonClass({ variant: 'danger', size: 'sm' })} onClick={() => setDeleting(template)}>
                                                <Trash2 className="h-3.5 w-3.5" />
                                                Remove
                                            </button>
                                        </div>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </section>
            )}

            {editing && <TemplateDialog template={editing} onChange={setEditing} onSave={() => save.run(doSave)} saving={save.busy} onClose={() => setEditing(null)} />}
            {deleting && (
                <Modal
                    open
                    onClose={() => setDeleting(null)}
                    title={`Remove "${deleting.name}"?`}
                    footer={
                        <>
                            <Button variant="secondary" onClick={() => setDeleting(null)}>
                                Keep it
                            </Button>
                            <Button variant="danger" icon={Trash2} onClick={remove}>
                                Remove
                            </Button>
                        </>
                    }
                >
                    Campaigns already sent with it are not affected; anything not yet written will have to be rebuilt.
                </Modal>
            )}
        </div>
    );
}

function TemplateDialog({ template, onChange, onSave, saving, onClose }) {
    const invalid = !template.name.trim() || (!template.subject.trim() && !/<img\b/i.test(template.body));

    return (
        <Modal
            open
            onClose={onClose}
            title={template.id ? `Edit "${template.name}"` : 'New template'}
            description="The tags — first name, sender name and the rest — are filled in for each person, exactly as in a campaign."
            size="max-w-3xl"
            footer={
                <>
                    <Button variant="secondary" onClick={onClose}>
                        Cancel
                    </Button>
                    <Button onClick={onSave} disabled={saving || invalid}>
                        {saving ? 'Saving…' : 'Save template'}
                    </Button>
                </>
            }
        >
            <div className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Name" hint="How it appears in the template list.">
                        <input className="input" value={template.name} onChange={(event) => onChange({ ...template, name: event.target.value })} autoFocus={!template.id} />
                    </Field>
                    <Field label="Subject line" hint="Tags work here too.">
                        <input className="input" value={template.subject} onChange={(event) => onChange({ ...template, subject: event.target.value })} />
                    </Field>
                </div>
                <div className="overflow-hidden rounded-xl border border-slate-200">
                    <EmailEditor value={template.body} onChange={(body) => onChange({ ...template, body })} />
                </div>
            </div>
        </Modal>
    );
}
