import { useState } from 'react';
import { Pause, Play, RotateCcw, Trash2, XCircle } from 'lucide-react';
import { api } from '../lib/api.js';
import { useAction } from '../lib/hooks.js';
import { fmt, fmtDateTime, fmtRelative } from '../lib/format.js';
import { Badge, Button, ConfirmDialog, useToast } from '../lib/ui.jsx';

const STATUS = {
    draft: { label: 'Draft', tone: 'slate' },
    sending: { label: 'Sending', tone: 'indigo' },
    paused: { label: 'Paused', tone: 'amber' },
    completed: { label: 'Completed', tone: 'emerald' },
    cancelled: { label: 'Cancelled', tone: 'slate' },
};

const WAITING = {
    daily_limit: { label: 'Waiting for daily limit', tone: 'amber' },
    rate_limit: { label: 'Rate limited, waiting', tone: 'amber' },
    backoff: { label: 'Retrying shortly', tone: 'amber' },
    network: { label: 'Waiting for internet', tone: 'amber' },
    no_senders: { label: 'No inbox can send', tone: 'rose' },
};

export function CampaignStatus({ campaign }) {
    if (campaign.status === 'sending' && campaign.wait_reason && WAITING[campaign.wait_reason]) {
        return <Badge tone={WAITING[campaign.wait_reason].tone}>{WAITING[campaign.wait_reason].label}</Badge>;
    }
    const base = STATUS[campaign.status] || { label: campaign.status, tone: 'slate' };
    return (
        <Badge tone={base.tone} dot={campaign.status === 'sending'}>
            {base.label}
        </Badge>
    );
}

/**
 * One plain sentence on what the campaign is doing right now.
 *
 * @param {object} campaign
 * @param {{ activeId?: string|null, nextSendAt?: string|null, now?: number, queuePosition?: number }} context
 */
export function campaignActivity(campaign, { activeId = null, nextSendAt = null, now = Date.now(), queuePosition = 0 } = {}) {
    const n = campaign.pending;
    const left = `${fmt(n)} email${n === 1 ? '' : 's'} left`;

    if (campaign.status === 'completed') return `Finished${campaign.finished_at ? ` ${fmtRelative(campaign.finished_at, now)}` : ''}. ${fmt(campaign.sent)} sent.`;
    if (campaign.status === 'cancelled') return `Cancelled${campaign.sent ? ` after ${fmt(campaign.sent)} ${campaign.sent === 1 ? 'email was' : 'emails were'} sent` : ''}.`;
    if (campaign.status === 'draft') return `Not started. ${fmt(campaign.total)} email${campaign.total === 1 ? '' : 's'} queued.`;
    if (campaign.status === 'paused') return `Paused at ${fmt(campaign.sent)} of ${fmt(campaign.total)}. ${left}.`;

    if (campaign.wait_reason === 'daily_limit') return `Every inbox has reached its daily limit. Carries on ${campaign.wait_until ? `at ${fmtDateTime(campaign.wait_until)}` : 'after midnight'}.`;
    if (campaign.wait_reason === 'rate_limit') return 'An inbox was rate limited. Waiting a few minutes before the next email.';
    if (campaign.wait_reason === 'network') return 'This computer has lost its connection to the mail service. Nothing fails while it waits: the campaign carries on by itself when the connection is back.';
    if (campaign.wait_reason === 'no_senders') return 'No selected inbox can send. Switch one on, or fix it, on the Senders page.';
    if (campaign.wait_reason === 'backoff') return 'Some emails hit a temporary problem and are retried in a minute or two.';
    if (queuePosition > 0) return `Queued behind ${queuePosition} ${queuePosition === 1 ? 'campaign' : 'campaigns'} still sending.`;
    if (nextSendAt && new Date(nextSendAt).getTime() > now) return `Next email ${fmtRelative(nextSendAt, now)}. ${left}.`;
    return `Sending. ${left}.`;
}

/**
 * The buttons that act on a campaign.
 *
 * `compact` gives only the pause/resume/start button, for the list. The full
 * set adds cancelling, retrying failed emails and deleting.
 */
export function CampaignActions({ campaign, onChanged, onDeleted, compact = false }) {
    const toast = useToast();
    const [confirmCancel, setConfirmCancel] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState(false);
    const { busy, run } = useAction();

    const act = (request, after) =>
        run(async () => {
            try {
                await request();
                after?.();
                await onChanged?.();
            } catch (err) {
                toast.error(err.message);
            }
        });
    const post = (action, after) => act(() => api.post(`/api/campaigns/${campaign.id}/${action}`), after);

    const size = compact ? 'sm' : 'md';
    let primary = null;
    if (campaign.status === 'sending') {
        primary = (
            <Button variant={compact ? 'secondary' : 'primary'} size={size} icon={Pause} onClick={() => post('pause')} loading={busy}>
                Pause
            </Button>
        );
    } else if (campaign.status === 'paused') {
        primary = (
            <Button size={size} icon={Play} onClick={() => post('resume')} loading={busy}>
                Resume
            </Button>
        );
    } else if (campaign.status === 'draft') {
        primary = (
            <Button size={size} icon={Play} onClick={() => post('start')} loading={busy}>
                Start
            </Button>
        );
    }
    if (compact) return primary;

    const retryable = campaign.failed > 0 && ['completed', 'cancelled', 'paused'].includes(campaign.status);
    const cancellable = ['sending', 'paused', 'draft'].includes(campaign.status);
    const deletable = ['completed', 'cancelled', 'draft'].includes(campaign.status);

    return (
        <div className="flex flex-wrap items-center justify-end gap-2">
            {retryable && (
                <Button variant="secondary" icon={RotateCcw} onClick={() => post('retry')} loading={busy} disabled={busy}>
                    Retry {fmt(campaign.failed)} failed
                </Button>
            )}
            {primary}
            {cancellable && (
                <Button variant="secondary" icon={XCircle} onClick={() => setConfirmCancel(true)} disabled={busy}>
                    Cancel
                </Button>
            )}
            {deletable && (
                <Button variant="ghost" icon={Trash2} onClick={() => setConfirmDelete(true)} disabled={busy} aria-label="Delete campaign">
                    Delete
                </Button>
            )}

            <ConfirmDialog
                open={confirmCancel}
                onClose={() => setConfirmCancel(false)}
                onConfirm={() => post('cancel', () => setConfirmCancel(false))}
                title="Cancel this campaign?"
                confirmLabel="Cancel campaign"
                danger
                busy={busy}
            >
                Emails not sent yet will be skipped. You can start a new campaign for the same people afterwards.
            </ConfirmDialog>
            <ConfirmDialog
                open={confirmDelete}
                onClose={() => setConfirmDelete(false)}
                onConfirm={() => act(() => api.del(`/api/campaigns/${campaign.id}`), () => setConfirmDelete(false))}
                title="Delete this campaign?"
                confirmLabel="Delete"
                danger
                busy={busy}
            >
                Its report is deleted with it. Emails that were already sent are not affected.
            </ConfirmDialog>
        </div>
    );
}
