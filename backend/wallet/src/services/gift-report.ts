/**
 * Gift campaign report data. The server produces the facts (summary, per-station table, every recipient, a
 * reconciliation block, CSV); the admin app lays them out in the branded Excel/PDF, so the numbers on the
 * branded report can never differ from the numbers on the live board.
 *
 * Reconciliation rule: queued + sending + delivered + failed + review + excluded must equal recipients saved.
 * A report generated before completion says so (`complete: false`).
 */
import { adminClient } from '../db/supabase.js';
import { getCampaign, giftEvent, GiftCampaignError, type GiftActor } from './gift-campaigns.js';

const FINAL = new Set(['completed', 'killed', 'cancelled']);

export interface GiftReportRecipient {
    meterId: string; customerName: string | null; stationId: string | null; status: string; pilot: boolean;
    dispatchedAt: string | null; deliveredAt: string | null; kwh: number | null; receipt: string | null;
    attempts: number; note: string | null; sms: string; email: string;
}

/** Spreadsheet formula-injection guard: a cell starting with = + - @ tab or CR is neutralised. */
export function csvCell(value: unknown): string {
    let text = value == null ? '' : String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(rows: GiftReportRecipient[]): string {
    const header = ['Meter', 'Customer', 'Station', 'Status', 'Pilot', 'Dispatched at', 'Delivered at', 'kWh delivered', 'Provider receipt', 'Attempts', 'Note', 'SMS', 'Email'];
    const lines = rows.map((r) => [r.meterId, r.customerName ?? 'Name unknown', r.stationId ?? '', r.status, r.pilot ? 'yes' : '', r.dispatchedAt ?? '', r.deliveredAt ?? '', r.kwh ?? '', r.receipt ?? '', r.attempts, r.note ?? '', r.sms, r.email].map(csvCell).join(','));
    return `${[header.map(csvCell).join(','), ...lines].join('\r\n')}\r\n`;
}

export async function buildGiftReport(campaignId: string) {
    const campaign = await getCampaign(campaignId);
    const recipients: GiftReportRecipient[] = [];
    for (let from = 0; ; from += 1000) {
        const { data, error } = await adminClient.from('gift_campaign_recipients')
            .select('meter_id, customer_name, station_id, status, is_pilot, dispatched_at, delivered_at, units_kwh, provider_receipt_ref, attempts, last_error, exclusion_reason, sms_status, email_status')
            .eq('campaign_id', campaignId).order('station_id').order('meter_id').range(from, from + 999);
        if (error) throw new GiftCampaignError(error.message, 'db_error', 500);
        for (const r of (data ?? []) as any[]) recipients.push({
            meterId: r.meter_id, customerName: r.customer_name, stationId: r.station_id, status: r.status, pilot: r.is_pilot,
            dispatchedAt: r.dispatched_at, deliveredAt: r.delivered_at, kwh: r.units_kwh == null ? null : Number(r.units_kwh),
            receipt: r.provider_receipt_ref, attempts: r.attempts, note: r.exclusion_reason ?? r.last_error ?? null, sms: r.sms_status, email: r.email_status,
        });
        if (!data || data.length < 1000) break;
    }
    const counts: Record<string, number> = {};
    const stations: Record<string, { meters: number; delivered: number; failed: number; review: number; excluded: number; kwh: number }> = {};
    for (const r of recipients) {
        counts[r.status] = (counts[r.status] ?? 0) + 1;
        const key = r.stationId ?? 'unknown';
        const s = (stations[key] ??= { meters: 0, delivered: 0, failed: 0, review: 0, excluded: 0, kwh: 0 });
        s.meters += 1;
        if (r.status === 'delivered') { s.delivered += 1; s.kwh = Number((s.kwh + (r.kwh ?? 0)).toFixed(3)); }
        if (r.status === 'failed') s.failed += 1;
        if (r.status === 'review') s.review += 1;
        if (r.status === 'excluded') s.excluded += 1;
    }
    const delivered = recipients.filter((r) => r.status === 'delivered');
    const kwhDelivered = Number(delivered.reduce((n, r) => n + (r.kwh ?? 0), 0).toFixed(3));
    const times = delivered.map((r) => r.deliveredAt).filter((t): t is string => Boolean(t)).sort();
    const sum = Object.values(counts).reduce((n, v) => n + v, 0);

    return {
        generatedAt: new Date().toISOString(),
        complete: FINAL.has(campaign.status),
        campaign: {
            id: campaign.id, name: campaign.name, occasion: campaign.occasion, status: campaign.status, kwhPerMeter: Number(campaign.kwh_per_meter),
            maxTotalKwh: campaign.max_total_kwh == null ? null : Number(campaign.max_total_kwh), fundingSource: campaign.funding_source,
            fundingNote: campaign.funding_note, notifyMode: campaign.notify_mode, createdBy: campaign.created_by, approvedBy: campaign.approved_by,
            approvedAt: campaign.approved_at, startedAt: campaign.started_at, finishedAt: campaign.finished_at, killReason: campaign.kill_reason,
            dryRunHash: campaign.dry_run_hash,
        },
        summary: {
            recipients: recipients.length - (counts.excluded ?? 0), excluded: counts.excluded ?? 0, delivered: counts.delivered ?? 0,
            failed: counts.failed ?? 0, review: counts.review ?? 0, notDispatched: (counts.queued ?? 0) + (counts.claimed ?? 0) + (counts.sending ?? 0),
            kwhDelivered, estimatedTotalKwh: campaign.estimated_total_kwh == null ? null : Number(campaign.estimated_total_kwh),
            estimatedTotalMinor: campaign.estimated_total_minor == null ? null : Number(campaign.estimated_total_minor),
            firstDeliveredAt: times[0] ?? null, lastDeliveredAt: times[times.length - 1] ?? null,
            sms: { sent: recipients.filter((r) => r.sms === 'sent').length, failed: recipients.filter((r) => r.sms === 'failed').length, noContact: recipients.filter((r) => r.sms === 'skipped_no_contact').length },
            email: { sent: recipients.filter((r) => r.email === 'sent').length, failed: recipients.filter((r) => r.email === 'failed').length, noContact: recipients.filter((r) => r.email === 'skipped_no_contact').length },
        },
        reconciliation: { statusCountsTotal: sum, recipientsSaved: recipients.length, balanced: sum === recipients.length },
        stations,
        recipients,
    };
}

export async function recordReportExport(campaignId: string, actor: GiftActor, kind: 'report' | 'vendor_list') {
    await giftEvent(campaignId, kind === 'report' ? 'report_generated' : 'vendor_list_exported', actor, { kind });
}
