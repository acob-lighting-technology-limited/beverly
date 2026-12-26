/**
 * Feature-flag-gated transactional emails fired from admin.ts route handlers
 * (staff invitation, role/station assignment, admin announcements). Extracted
 * so admin.ts doesn't re-grow past the module-boundaries line cap for adding
 * one more notification type — each call site here collapses to one line.
 */
import { adminClient } from '../db/supabase.js';
import { isFlagEnabled } from './feature-flags.js';
import { isResendConfigured, sendEmail, sendBatch } from '../adapters/resend.js';
import { sendWebPush } from './push-notifications.js';
import {
    staffInvitationEmail, roleAssignmentEmail, stationAssignmentEmail, adminAnnouncementEmail,
    type AnnouncementEmailStyle, type AnnouncementInlineImage,
} from '../emails/templates.js';
import { resolveAttachmentPlacement, type AnnouncementAttachment } from './announcement-delivery.js';

async function findStaffUser(userId: string): Promise<{ email?: string; user_name?: string; auth_user_id?: string } | null> {
    const { data } = await adminClient.from('users')
        .select('email, user_name, auth_user_id')
        .or(`auth_user_id.eq.${userId},user_id.eq.${userId}`)
        .maybeSingle();
    return data as { email?: string; user_name?: string; auth_user_id?: string } | null;
}

export async function notifyStaffAccountChange(userId: string, type: string, title: string, body: string, dedupeKey: string): Promise<void> {
    const staff = await findStaffUser(userId);
    if (!staff?.auth_user_id) return;
    const { data, error } = await adminClient.from('notifications').upsert({
        customer_id: null, recipient_type: 'staff', recipient_id: staff.auth_user_id,
        type, title, body, metadata: { path: '/profile' }, dedupe_key: dedupeKey, read: false,
    }, { onConflict: 'recipient_type,recipient_id,dedupe_key', ignoreDuplicates: true }).select('id').maybeSingle();
    if (error) throw error;
    if (data) await sendWebPush('staff', staff.auth_user_id, { title, body, url: '/profile', tag: `notification:${data.id}` }, 'admin');
}

async function flagEnabled(key: string): Promise<boolean> {
    try {
        return await isFlagEnabled(key);
    } catch {
        return false;
    }
}

export async function staffInvitationReadiness(): Promise<{
    ready: boolean;
    reason?: 'disabled' | 'not_configured';
}> {
    if (!(await flagEnabled('notifications.email.staff_invitation'))) return { ready: false, reason: 'disabled' };
    if (!isResendConfigured()) return { ready: false, reason: 'not_configured' };
    return { ready: true };
}

export async function notifyStaffInvitation(opts: {
    email: string;
    fullName: string;
    roleLabel: string;
    setupUrl: string;
    permissionLabels: string[];
    stationScope: string;
    /** Beverly portals the invitee may sign in to, by display name. */
    portalLabels?: string[];
    idempotencyKey: string;
}): Promise<{ status: 'sent' | 'not_sent'; messageId?: string; messageIds?: string[]; reason?: 'disabled' | 'not_configured' | 'provider_error' }> {
    try {
        const readiness = await staffInvitationReadiness();
        if (!readiness.ready) return { status: 'not_sent', reason: readiness.reason };
        const content = staffInvitationEmail({
            fullName: opts.fullName,
            loginEmail: opts.email,
            roleLabel: opts.roleLabel,
            setupUrl: opts.setupUrl,
            permissionLabels: opts.permissionLabels,
            stationScope: opts.stationScope,
            portalLabels: opts.portalLabels,
        });
        const results = await sendBatch([
            { to: opts.email, subject: content.subject, html: content.html, text: content.text, tag: 'staff-invitation' },
        ], opts.idempotencyKey);
        return { status: 'sent', messageId: results[0]?.messageId, messageIds: results.map((result) => result.messageId) };
    } catch {
        return { status: 'not_sent', reason: 'provider_error' };
    }
}

export async function notifyRoleAssignment(userId: string, roleLabel: string): Promise<void> {
    try {
        await notifyStaffAccountChange(userId, 'role_update', 'Your access role changed', `Your Beverly role is now ${roleLabel}.`, `role.assignment.${userId}.${Date.now()}`).catch(() => undefined);
        const staff = await findStaffUser(userId);
        if (!staff?.email) return;
        if (!(await flagEnabled('notifications.email.role_assignment'))) return;
        const content = roleAssignmentEmail({ fullName: staff.user_name || 'there', roleLabel });
        await sendEmail({ to: staff.email, subject: content.subject, html: content.html, text: content.text, tag: 'role-assignment' });
    } catch { /* non-fatal */ }
}

export async function notifyStationAssignment(opts: {
    email: string | null | undefined;
    name: string;
    stationLabel: string;
    previousStationLabel?: string | null;
}): Promise<void> {
    try {
        if (!opts.email) return;
        if (!(await flagEnabled('notifications.email.station_assignment'))) return;
        const content = stationAssignmentEmail({
            name: opts.name || 'there',
            stationLabel: opts.stationLabel,
            previousStationLabel: opts.previousStationLabel ?? null,
        });
        await sendEmail({ to: opts.email, subject: content.subject, html: content.html, text: content.text, tag: 'station-assignment' });
    } catch { /* non-fatal */ }
}

/** Why announcement email cannot be sent right now, or null when it can. */
export async function announcementEmailBlocker(): Promise<string | null> {
    if (!(await flagEnabled('notifications.email.admin_announcement'))) return 'Announcement email delivery is disabled.';
    if (!isResendConfigured()) return 'Resend email delivery is not configured.';
    return null;
}

/** Builds each recipient's message. Shared by the batch send and the resumable queue. */
export function announcementEmailBuilder(body: {
    title: string;
    body: string;
    style?: AnnouncementEmailStyle;
    attachment?: AnnouncementAttachment | null;
}) {
    const placement = resolveAttachmentPlacement(body.attachment);
    const isInlineImage = Boolean(body.attachment && (placement === 'top' || placement === 'bottom'));
    const attachmentBuffer = body.attachment ? Buffer.from(body.attachment.base64, 'base64') : null;
    const inlineImage: AnnouncementInlineImage | null =
        isInlineImage && body.attachment && (placement === 'top' || placement === 'bottom')
            ? { src: 'cid:announcement-attachment', alt: body.attachment.name, placement }
            : null;
    return (recipient: { email: string; name: string }) => {
        const content = adminAnnouncementEmail({
            name: recipient.name,
            title: body.title,
            body: body.body,
            style: body.style ?? 'classic',
            inlineImage,
        });
        return {
            to: recipient.email,
            subject: content.subject,
            html: content.html,
            text: content.text,
            tag: 'admin-announcement',
            attachments: body.attachment && attachmentBuffer
                ? [{
                    filename: body.attachment.name,
                    content: attachmentBuffer,
                    contentType: body.attachment.mimeType,
                    ...(isInlineImage ? { inlineContentId: 'announcement-attachment' } : {}),
                }]
                : undefined,
        };
    };
}

export async function notifyAdminAnnouncement(
    recipients: Array<{ email?: string | null; name: string }>,
    body: {
        title: string;
        body: string;
        style?: AnnouncementEmailStyle;
        attachment?: AnnouncementAttachment | null;
    },
    idempotencyKey: string,
): Promise<{ sent: number; recipients: number; messages: Array<{ email: string; messageId: string }> }> {
    const blocker = await announcementEmailBlocker();
    if (blocker) throw new Error(blocker);
    const uniqueRecipients = new Map<string, { email: string; name: string }>();
    for (const recipient of recipients) {
        const email = recipient.email?.trim().toLowerCase();
        if (email && !uniqueRecipients.has(email)) uniqueRecipients.set(email, { email, name: recipient.name });
    }
    const messages = Array.from(uniqueRecipients.values()).map(announcementEmailBuilder(body));
    if (!messages.length) throw new Error('No reachable email recipients were found.');
    const results = await sendBatch(messages, idempotencyKey);
    return {
        sent: results.length,
        recipients: messages.length,
        messages: results.map((result, index) => ({ email: messages[index].to, messageId: result.messageId })),
    };
}
