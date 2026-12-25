/**
 * Labels, tones and small pure helpers for the gift campaign screens. No network, no Vue.
 * Wording is the single place a status name becomes text, so the list, the board and the report agree.
 */
export type GiftCampaignStatus =
    | 'draft' | 'dry_run_ready' | 'pending_approval' | 'approved' | 'pilot_running' | 'pilot_review'
    | 'scheduled' | 'running' | 'paused' | 'completed' | 'cancelled' | 'killed' | 'rejected';

export type GiftRecipientStatus = 'queued' | 'claimed' | 'sending' | 'delivered' | 'failed' | 'review' | 'excluded';

export type BadgeTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

const CAMPAIGN_LABELS: Record<GiftCampaignStatus, [string, BadgeTone]> = {
    draft: ['Draft', 'neutral'],
    dry_run_ready: ['Dry-run ready', 'info'],
    pending_approval: ['Awaiting approval', 'warning'],
    approved: ['Approved', 'info'],
    pilot_running: ['Pilot running', 'warning'],
    pilot_review: ['Pilot done, review needed', 'warning'],
    scheduled: ['Scheduled', 'info'],
    running: ['Running', 'success'],
    paused: ['Paused', 'warning'],
    completed: ['Completed', 'success'],
    cancelled: ['Cancelled', 'neutral'],
    killed: ['Stopped', 'danger'],
    rejected: ['Rejected', 'danger'],
};

const RECIPIENT_LABELS: Record<GiftRecipientStatus, [string, BadgeTone]> = {
    queued: ['Queued', 'neutral'],
    claimed: ['Starting', 'info'],
    sending: ['Sending', 'info'],
    delivered: ['Delivered', 'success'],
    failed: ['Retrying', 'warning'],
    review: ['Needs review', 'danger'],
    excluded: ['Excluded', 'neutral'],
};

export const campaignStatusLabel = (s: string) => CAMPAIGN_LABELS[s as GiftCampaignStatus]?.[0] ?? s.replace(/_/g, ' ');
export const campaignStatusTone = (s: string): BadgeTone => CAMPAIGN_LABELS[s as GiftCampaignStatus]?.[1] ?? 'neutral';
export const recipientStatusLabel = (s: string) => RECIPIENT_LABELS[s as GiftRecipientStatus]?.[0] ?? s.replace(/_/g, ' ');
export const recipientStatusTone = (s: string): BadgeTone => RECIPIENT_LABELS[s as GiftRecipientStatus]?.[1] ?? 'neutral';

/** Campaigns the live board should keep refreshing. */
export const LIVE_STATUSES: readonly string[] = ['pilot_running', 'pilot_review', 'scheduled', 'running', 'paused'];
/** Nothing will ever change again. */
export const FINAL_STATUSES: readonly string[] = ['completed', 'cancelled', 'killed', 'rejected'];

const EXCLUSION_TEXT: Record<string, string> = {
    staff_excluded: 'Excluded by staff',
    no_station: 'No station on record',
    no_tariff: 'No tariff on record',
    tariff_unpriced: 'Tariff has no price',
    tariff_ambiguous: 'Tariff has more than one price',
    direct_credit_unsupported: 'Direct-credit meter (not supported)',
    open_fraud_block: 'Open fraud block',
    manual_meter_not_found: 'Meter not found',
};

const FAILURE_TEXT: Record<string, string> = {
    meter_offline: 'Meter offline',
    units_mismatch: 'kWh did not match the gift',
    direct_credit_unsupported: 'Direct-credit meter (not supported)',
    tariff_unpriced: 'Tariff has no price',
    tariff_ambiguous: 'Tariff has more than one price',
    token_already_used: 'Token already used',
    token_already_sent: 'Token already sent',
    remote_token_rejected: 'Meter rejected the token',
    remote_send_failed: 'Remote send failed',
    oem_insufficient_quota: 'Meter system quota exhausted',
    worker_interrupted: 'Interrupted, requeued',
};

/** Turns `exclusion_reason` or `last_error` (`code: message`) into short readable text. */
export function reasonLabel(raw: string | null | undefined): string {
    if (!raw) return '';
    const code = String(raw).split(':')[0]!.trim();
    return EXCLUSION_TEXT[code] ?? FAILURE_TEXT[code] ?? code.replace(/_/g, ' ');
}

export function formatKwh(value: number | string | null | undefined): string {
    if (value === null || value === undefined || value === '') return '—';
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    return `${Number(n.toFixed(2)).toLocaleString('en-NG')} kWh`;
}

export function formatWhen(iso: string | null | undefined): string {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('en-NG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function formatEta(minutes: number | null | undefined): string {
    if (minutes === null || minutes === undefined) return 'Not enough data yet';
    if (minutes < 1) return 'Under a minute';
    if (minutes < 60) return `About ${minutes} min`;
    const h = Math.floor(minutes / 60);
    return `About ${h} h ${minutes % 60} min`;
}

export type DispatcherState = 'ok' | 'error' | 'not_installed' | 'never_run' | 'stale';
/** A cron run is due every minute; three minutes of silence means the scheduler is not driving dispatch. */
export const DISPATCHER_STALE_SECONDS = 180;

export interface DispatcherLike { installed: boolean; lastRunAt: string | null; lastError: string | null; ageSeconds: number | null }

export function dispatcherState(d: DispatcherLike | null | undefined): DispatcherState {
    if (!d) return 'ok'; // an older server that does not report it: say nothing rather than guess
    if (!d.installed) return 'not_installed';
    if (d.lastError) return 'error';
    if (!d.lastRunAt) return 'never_run';
    return (d.ageSeconds ?? Infinity) > DISPATCHER_STALE_SECONDS ? 'stale' : 'ok';
}

export function dispatcherMessage(d: DispatcherLike | null | undefined): string {
    switch (dispatcherState(d)) {
        case 'not_installed': return 'Sending is waiting for the scheduler, which is not set up on this database yet (the gift dispatch migration has not been applied).';
        case 'never_run': return 'Sending is waiting for the scheduler. It has not run once yet. Check that the cron job is scheduled and its secrets are set.';
        case 'stale': return `Sending has stalled: the scheduler last ran ${Math.round((d!.ageSeconds ?? 0) / 60)} min ago. It should run every minute.`;
        case 'error': return `The scheduler is running but its last run failed: ${d!.lastError}`;
        default: return '';
    }
}

/** Share of recipients in a status, as a whole-number percentage for a progress bar. */
export function percent(part: number, total: number): number {
    if (!total || part <= 0) return 0;
    return Math.min(100, Math.round((part / total) * 100));
}

/** Local `datetime-local` text to an ISO string with the offset, or null when empty or invalid. */
export function localInputToIso(value: string): string | null {
    if (!value) return null;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
