/**
 * Gift campaign state machine. Pure: no database. The service calls assertTransition before any
 * status write, and the database repeats the approval rules in a trigger.
 */
export type GiftCampaignStatus =
    | 'draft' | 'dry_run_ready' | 'pending_approval' | 'approved' | 'pilot_running' | 'pilot_review'
    | 'scheduled' | 'running' | 'paused' | 'completed' | 'cancelled' | 'killed' | 'rejected';

export type GiftRecipientStatus = 'queued' | 'claimed' | 'sending' | 'delivered' | 'failed' | 'review' | 'excluded';

export class GiftStateError extends Error {
    constructor(message: string, public code: string) {
        super(message);
        this.name = 'GiftStateError';
    }
}

const TRANSITIONS: Record<GiftCampaignStatus, readonly GiftCampaignStatus[]> = {
    draft: ['dry_run_ready', 'cancelled'],
    dry_run_ready: ['dry_run_ready', 'pending_approval', 'draft', 'cancelled'],
    pending_approval: ['approved', 'rejected', 'draft', 'cancelled'],
    approved: ['pilot_running', 'cancelled'],
    pilot_running: ['pilot_review', 'paused', 'killed'],
    pilot_review: ['pilot_running', 'scheduled', 'running', 'cancelled', 'killed'],
    scheduled: ['running', 'paused', 'cancelled', 'killed'],
    running: ['paused', 'completed', 'killed'],
    paused: ['running', 'pilot_running', 'killed'],
    completed: [],
    cancelled: [],
    killed: [],
    rejected: ['draft'],
};

export function canTransition(from: GiftCampaignStatus, to: GiftCampaignStatus): boolean {
    return TRANSITIONS[from]?.includes(to) ?? false;
}

export function assertTransition(from: GiftCampaignStatus, to: GiftCampaignStatus): void {
    if (!canTransition(from, to)) {
        throw new GiftStateError(`A ${from.replace(/_/g, ' ')} campaign cannot become ${to.replace(/_/g, ' ')}.`, 'invalid_transition');
    }
}

/** Statuses in which the dispatch worker may send. */
export const DISPATCHING_STATUSES: readonly GiftCampaignStatus[] = ['pilot_running', 'running'];

/** Recipient statuses that still need work. */
export const OPEN_RECIPIENT_STATUSES: readonly GiftRecipientStatus[] = ['queued', 'claimed', 'sending', 'failed'];

export const MAX_GIFT_ATTEMPTS = 3;

/** Backoff before the next try: 2, 10, 30 minutes. */
export function retryDelayMinutes(attempt: number): number {
    return [2, 10, 30][Math.min(Math.max(attempt, 1), 3) - 1]!;
}
