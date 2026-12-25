/**
 * Emails each vendor the list of gifted meters at the stations they serve, so they can tell those customers.
 * Staff preview who will get what, then send. Only confirmed deliveries are listed and no token is ever included.
 * The same list is not sent to the same vendor twice: each send is recorded before the email goes out, and a
 * failed send is recorded too so it can be tried again.
 */
import { createHash } from 'node:crypto';
import { adminClient } from '../db/supabase.js';
import { sendEmail } from '../adapters/resend.js';
import { genericEmail } from '../emails/templates.js';
import { logAction } from './audit.js';
import { isFlagEnabled } from './feature-flags.js';
import { giftEvent, GiftCampaignError, type GiftActor } from './gift-campaigns.js';
import { buildGiftReport } from './gift-report.js';
import { buildVendorWorkbook } from './gift-workbook.js';

export interface VendorTarget { vendorId: string; vendorName: string; email: string; stations: string[]; meters: number; alreadySent: boolean }
export interface VendorEmailPlan {
    vendors: VendorTarget[];
    vendorsWithoutEmail: string[];
    stationsWithoutVendor: Array<{ stationId: string; meters: number }>;
}

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const fail = (message: string) => new GiftCampaignError(message, 'db_error', 500);

async function loadPlan(campaignId: string) {
    const report = await buildGiftReport(campaignId);
    if (!report.complete) throw new GiftCampaignError('Vendor lists can be emailed once the campaign has finished.', 'invalid_state', 409);
    const delivered = report.recipients.filter((r) => r.status === 'delivered' && r.stationId);
    if (!delivered.length) throw new GiftCampaignError('No meter has been credited, so there is nothing to send.', 'nothing_to_send', 409);
    const stationIds = [...new Set(delivered.map((r) => r.stationId as string))].sort();

    const { data: orgs, error } = await adminClient.from('vendor_organizations')
        .select('id, legal_name, trading_name, contact_email, operating_stations')
        .in('status', ['active', 'approved']).overlaps('operating_stations', stationIds);
    if (error) throw fail(error.message);

    const missingEmail = (orgs ?? []).filter((o: any) => !String(o.contact_email ?? '').trim()).map((o: any) => o.id);
    const fallback = new Map<string, string>();
    if (missingEmail.length) {
        const { data: users, error: userError } = await adminClient.from('vendor_users')
            .select('vendor_organization_id, email').eq('status', 'active').in('vendor_organization_id', missingEmail).order('email');
        if (userError) throw fail(userError.message);
        for (const u of (users ?? []) as any[]) if (u.email && !fallback.has(u.vendor_organization_id)) fallback.set(u.vendor_organization_id, u.email);
    }

    const { data: events, error: eventError } = await adminClient.from('gift_campaign_events')
        .select('id, detail').eq('campaign_id', campaignId).eq('event_type', 'vendor_list_exported').order('id');
    if (eventError) throw fail(eventError.message);
    const lastOutcome = new Map<string, string>();
    for (const e of (events ?? []) as any[]) {
        if (e.detail?.kind === 'vendor_email') lastOutcome.set(`${e.detail.vendorId}:${e.detail.listHash}`, e.detail.outcome);
    }

    const plan: VendorEmailPlan = { vendors: [], vendorsWithoutEmail: [], stationsWithoutVendor: [] };
    const hashes = new Map<string, string>();
    const covered = new Set<string>();
    for (const org of (orgs ?? []) as any[]) {
        const stations = stationIds.filter((s) => (org.operating_stations ?? []).includes(s));
        const vendorName = org.trading_name || org.legal_name || 'Vendor';
        const email = String(org.contact_email ?? '').trim() || fallback.get(org.id) || '';
        if (!email) { plan.vendorsWithoutEmail.push(vendorName); continue; }
        const meters = delivered.filter((r) => stations.includes(r.stationId as string)).map((r) => r.meterId).sort();
        const listHash = createHash('sha256').update(meters.join(',')).digest('hex').slice(0, 16);
        hashes.set(org.id, listHash);
        stations.forEach((s) => covered.add(s));
        const outcome = lastOutcome.get(`${org.id}:${listHash}`);
        plan.vendors.push({ vendorId: org.id, vendorName, email, stations, meters: meters.length, alreadySent: Boolean(outcome) && outcome !== 'failed' });
    }
    plan.vendors.sort((a, b) => a.vendorName.localeCompare(b.vendorName));
    plan.stationsWithoutVendor = stationIds.filter((s) => !covered.has(s))
        .map((stationId) => ({ stationId, meters: delivered.filter((r) => r.stationId === stationId).length }));
    return { report, plan, hashes };
}

export async function previewVendorEmails(campaignId: string): Promise<VendorEmailPlan> {
    return (await loadPlan(campaignId)).plan;
}

export async function sendVendorEmails(campaignId: string, actor: GiftActor) {
    let enabled = false;
    try { enabled = await isFlagEnabled('notifications.email'); } catch { /* treated as off */ }
    if (!enabled) throw new GiftCampaignError('Email notifications are switched off. Turn on notifications.email first.', 'channel_disabled', 409);

    const { report, plan, hashes } = await loadPlan(campaignId);
    let sent = 0;
    const failed: Array<{ vendorName: string; message: string }> = [];
    for (const vendor of plan.vendors.filter((v) => !v.alreadySent)) {
        const detail = { kind: 'vendor_email', vendorId: vendor.vendorId, listHash: hashes.get(vendor.vendorId), stations: vendor.stations, meters: vendor.meters };
        await giftEvent(campaignId, 'vendor_list_exported', actor, { ...detail, outcome: 'sending' });
        try {
            const content = genericEmail({
                fullName: vendor.vendorName,
                title: `${report.campaign.occasion} gift: meters credited at ${vendor.stations.join(', ')}`,
                body: `The attached list shows ${vendor.meters} meter(s) at ${vendor.stations.join(', ')} that have been credited with a gift of energy from Beverly. Please tell these customers. They do not need a token or any payment.`,
            });
            await sendEmail({
                to: vendor.email, subject: content.subject, html: content.html, text: content.text, tag: 'gift_vendor_list',
                attachments: [{ filename: `gifted-meters-${vendor.stations.join('-')}.xlsx`, content: await buildVendorWorkbook(report, vendor.stations), contentType: XLSX_TYPE }],
            });
            sent += 1;
        } catch (error) {
            const message = (error instanceof Error ? error.message : String(error)).slice(0, 200);
            failed.push({ vendorName: vendor.vendorName, message });
            await giftEvent(campaignId, 'vendor_list_exported', actor, { ...detail, outcome: 'failed', message });
        }
    }
    await logAction({ actorUserId: actor.userId, actorType: 'staff', actorRole: actor.role, ip: actor.ip ?? null, action: 'gift_campaign.vendor_lists_emailed', targetType: 'gift_campaign', targetId: campaignId, after: { sent, failed: failed.length } }).catch(() => undefined);
    return { sent, failed, skipped: plan.vendors.filter((v) => v.alreadySent).length };
}
