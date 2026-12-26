/**
 * Resumable delivery for announcement emails that must be sent one at a time (attachments and inline
 * images). Progress lives on admin_announcement_deliveries, so a run can stop at any point and the next
 * one continues. The request sends what it can, then the announcement-delivery cron finishes the rest.
 *
 * No duplicates: each address has a fixed Resend idempotency key and the attempt is recorded before the
 * send. Resend forgets keys after 24 hours, so an unanswered attempt older than that is never resent; it
 * is marked 'unconfirmed' for someone to check.
 */
import { createHash, randomUUID } from 'node:crypto';
import { adminClient } from '../db/supabase.js';
import { sendQueuedEmail } from '../adapters/resend.js';
import { announcementEmailBuilder, announcementEmailBlocker } from './admin-notifications.js';

const LEASE_MS = 90_000;
const RENEW_EVERY_MS = 30_000;
/** Kept inside Resend's 24 hour idempotency window. */
const RESEND_SAFE_MS = 23 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const PAGE = 1000;
export const ANNOUNCEMENT_CRON_BUDGET_MS = 150_000;

export interface QueueProgress {
    sent: number;
    failed: number;
    pending: number;
    status: 'sending' | 'sent' | 'partial' | 'failed';
}

interface DeliveryRow {
    email: string;
    email_name: string | null;
    email_status: string | null;
    email_message_id: string | null;
    email_first_attempt_at: string | null;
    email_attempts: number | null;
}

export function isMissingQueueColumnError(error: any): boolean {
    const text = [error?.message, error?.details, error?.hint].filter(Boolean).join(' ');
    return /email_queue|email_lease|email_name|email_first_attempt_at|email_attempts|email_error/i.test(text)
        && /column|schema cache|could not find/i.test(text);
}

async function loadRows(announcementId: string): Promise<DeliveryRow[]> {
    const rows: DeliveryRow[] = [];
    for (let from = 0; ; from += PAGE) {
        const { data, error } = await adminClient.from('admin_announcement_deliveries')
            .select('email,email_name,email_status,email_message_id,email_first_attempt_at,email_attempts')
            .eq('announcement_id', announcementId)
            .not('email', 'is', null)
            .order('id', { ascending: true })
            .range(from, from + PAGE - 1);
        if (error) throw error;
        rows.push(...((data ?? []) as DeliveryRow[]));
        if ((data?.length ?? 0) < PAGE) return rows;
    }
}

const isPending = (row: DeliveryRow) => row.email_status === 'queued' || row.email_status === 'sending';

/** Recounts from the delivery rows (one per address) and writes the announcement's status. */
export async function refreshAnnouncementProgress(announcementId: string): Promise<QueueProgress> {
    const byEmail = new Map<string, DeliveryRow>();
    for (const row of await loadRows(announcementId)) byEmail.set(row.email, row);
    let sent = 0;
    let failed = 0;
    let pending = 0;
    for (const row of byEmail.values()) {
        if (isPending(row)) pending++;
        else if (row.email_status === 'failed' || row.email_status === 'unconfirmed') failed++;
        else if (row.email_message_id) sent++;
        else failed++;
    }
    const { data: announcement, error: readError } = await adminClient.from('admin_announcements')
        .select('channel').eq('id', announcementId).maybeSingle();
    if (readError) throw readError;
    const inApp = String(announcement?.channel ?? '').split(',').includes('in_app');
    const status = pending ? 'sending' : !failed ? 'sent' : (!sent && !inApp) ? 'failed' : 'partial';
    const { error } = await adminClient.from('admin_announcements')
        .update({ email_sent_count: sent, email_failed_count: failed, delivery_status: status })
        .eq('id', announcementId);
    if (error) throw error;
    return { sent, failed, pending, status };
}

/** One runner per announcement. The lease expires by itself if that runner is killed. */
async function claimLease(announcementId: string, holder: string): Promise<boolean> {
    const now = Date.now();
    const { data, error } = await adminClient.from('admin_announcements')
        .update({ email_lease_holder: holder, email_lease_until: new Date(now + LEASE_MS).toISOString() })
        .eq('id', announcementId)
        .eq('email_queue', true)
        .or(`email_lease_until.is.null,email_lease_until.lt."${new Date(now).toISOString()}"`)
        .select('id')
        .maybeSingle();
    if (error) throw error;
    return Boolean(data);
}

async function renewLease(announcementId: string, holder: string): Promise<boolean> {
    const { data, error } = await adminClient.from('admin_announcements')
        .update({ email_lease_until: new Date(Date.now() + LEASE_MS).toISOString() })
        .eq('id', announcementId)
        .eq('email_lease_holder', holder)
        .select('id')
        .maybeSingle();
    if (error) throw error;
    return Boolean(data);
}

async function releaseLease(announcementId: string, holder: string): Promise<void> {
    await adminClient.from('admin_announcements')
        .update({ email_lease_holder: null, email_lease_until: null })
        .eq('id', announcementId)
        .eq('email_lease_holder', holder);
}

async function markAddress(announcementId: string, email: string, patch: Record<string, unknown>): Promise<void> {
    const { error } = await adminClient.from('admin_announcement_deliveries')
        .update(patch)
        .eq('announcement_id', announcementId)
        .eq('email', email);
    if (error) throw error;
}

const idempotencyKey = (announcementId: string, email: string) =>
    `announcement:${announcementId}:${createHash('sha256').update(email).digest('hex').slice(0, 32)}`;

async function sendPending(announcementId: string, holder: string, deadlineAt: number): Promise<void> {
    const { data: announcement, error } = await adminClient.from('admin_announcements')
        .select('title,body,email_style,attachment_name,attachment_content_type,attachment_base64,attachment_placement')
        .eq('id', announcementId)
        .single();
    if (error) throw error;
    const build = announcementEmailBuilder({
        title: announcement.title,
        body: announcement.body,
        style: announcement.email_style ?? 'classic',
        attachment: announcement.attachment_base64 ? {
            name: announcement.attachment_name,
            mimeType: announcement.attachment_content_type,
            base64: announcement.attachment_base64,
            placement: announcement.attachment_placement ?? undefined,
        } : null,
    });

    const pending = new Map<string, DeliveryRow>();
    for (const row of await loadRows(announcementId)) if (isPending(row)) pending.set(row.email, row);

    let renewedAt = Date.now();
    for (const row of pending.values()) {
        if (Date.now() >= deadlineAt) return;
        if (Date.now() - renewedAt >= RENEW_EVERY_MS) {
            if (!(await renewLease(announcementId, holder))) return;
            renewedAt = Date.now();
        }
        const firstAttempt = row.email_first_attempt_at;
        if (firstAttempt && Date.now() - Date.parse(firstAttempt) > RESEND_SAFE_MS) {
            await markAddress(announcementId, row.email, {
                email_status: 'unconfirmed', status: 'email_failed',
                email_error: 'No answer from the email provider within 24 hours. Check Resend before sending again.',
            });
            continue;
        }
        const attempts = (row.email_attempts ?? 0) + 1;
        // Recorded before the send: if this run dies now, the next one knows Resend may have the email.
        await markAddress(announcementId, row.email, {
            email_status: 'sending',
            email_first_attempt_at: firstAttempt ?? new Date().toISOString(),
            email_attempts: attempts,
        });
        const outcome = await sendQueuedEmail(build({ email: row.email, name: row.email_name || 'there' }), idempotencyKey(announcementId, row.email));
        if (outcome.kind === 'sent') {
            await markAddress(announcementId, row.email, {
                email_message_id: outcome.messageId, email_status: 'sent', status: 'email_sent', email_error: null,
            });
        } else if (outcome.kind === 'halt') {
            // Quota, rate limit or configuration: nothing was accepted, so put it back and stop.
            await markAddress(announcementId, row.email, {
                email_status: row.email_status, email_first_attempt_at: firstAttempt, email_attempts: attempts - 1, email_error: outcome.message,
            });
            console.warn('[announcement-delivery] paused:', announcementId, outcome.message);
            return;
        } else {
            const final = outcome.kind === 'rejected' ? 'failed'
                : outcome.kind === 'conflict' || attempts >= MAX_ATTEMPTS ? 'unconfirmed' : null;
            await markAddress(announcementId, row.email, {
                ...(final ? { email_status: final, status: 'email_failed' } : {}),
                email_error: outcome.message.slice(0, 500),
            });
        }
    }
}

/**
 * Sends as much of one announcement as fits before the deadline. Safe to call at any time: it does
 * nothing while another run holds the lease.
 */
export async function runAnnouncementDelivery(announcementId: string, deadlineAt: number): Promise<QueueProgress> {
    const holder = randomUUID();
    if (await claimLease(announcementId, holder)) {
        try {
            const blocker = await announcementEmailBlocker();
            if (blocker) console.warn('[announcement-delivery] waiting:', announcementId, blocker);
            else await sendPending(announcementId, holder, deadlineAt);
        } finally {
            await releaseLease(announcementId, holder);
        }
    }
    return refreshAnnouncementProgress(announcementId);
}

/** Cron entry point: continues every unfinished announcement, oldest first. */
export async function runAnnouncementDeliveryCron(): Promise<{ announcements: number }> {
    const deadlineAt = Date.now() + ANNOUNCEMENT_CRON_BUDGET_MS;
    const { data, error } = await adminClient.from('admin_announcements')
        .select('id')
        .eq('email_queue', true)
        .eq('delivery_status', 'sending')
        .order('created_at', { ascending: true })
        .limit(10);
    if (error) throw error;
    let announcements = 0;
    let failure: unknown = null;
    for (const row of data ?? []) {
        if (Date.now() >= deadlineAt) break;
        // One broken announcement must not hold up the others.
        try {
            await runAnnouncementDelivery(row.id, deadlineAt);
            announcements++;
        } catch (runError) {
            failure = runError;
            console.error('[announcement-delivery] run failed:', row.id, runError);
        }
    }
    if (failure) throw failure;
    return { announcements };
}
