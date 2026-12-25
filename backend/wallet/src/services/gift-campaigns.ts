/**
 * Gift campaign lifecycle: create, dry-run, maker-checker approval, pilot gate, run control, live board.
 *
 * Every state change goes through assertTransition, writes an append-only gift_campaign_events row and an
 * audit log entry. Nothing here contacts a meter: sending is gift-dispatch.ts, which only acts on campaigns
 * this service has moved to pilot_running or running.
 */
import { z } from 'zod';
import { adminClient } from '../db/supabase.js';
import { logAction } from './audit.js';
import { hashIdempotency } from './idempotency.js';
import { dryRunHash, pickPilotMeters, resolveGiftAudience } from './gift-audience.js';
import { energyMinorForKwh } from './gift-pricing.js';
import { assertTransition, GiftStateError, type GiftCampaignStatus } from './gift-state.js';

export class GiftCampaignError extends Error {
    constructor(message: string, public code: string, public statusCode = 400) {
        super(message);
        this.name = 'GiftCampaignError';
    }
}

export interface GiftActor { userId: string; role: string; ip?: string | null }

const uuid = z.string().uuid();
const fundingSource = z.enum(['beverly_marketing', 'vendor_share', 'split']);
const notifyMode = z.enum(['none', 'sms', 'email', 'sms_email']);

const audienceFields = {
    audienceSource: z.enum(['purchased_recently', 'reporting_recently', 'all_known_meters', 'manual_list']),
    purchasedWithinDays: z.number().int().min(1).max(730).nullish(),
    reportingWithinDays: z.number().int().min(1).max(730).nullish(),
    stationScope: z.enum(['all', 'selected']).default('all'),
    stationIds: z.array(z.string().min(1)).max(500).default([]),
};

export const createCampaignSchema = z.object({
    name: z.string().trim().min(1).max(120),
    occasion: z.string().trim().min(1).max(120),
    messageTemplate: z.string().trim().max(600).nullish(),
    ...audienceFields,
    kwhPerMeter: z.number().positive().max(10_000),
    maxTotalKwh: z.number().positive().max(100_000_000).nullish(),
    fundingSource,
    fundingNote: z.string().trim().max(500).nullish(),
    notifyMode: notifyMode.default('none'),
    scheduledAt: z.string().datetime({ offset: true }).nullish(),
    timezone: z.string().min(1).max(64).default('Africa/Lagos'),
    batchSize: z.number().int().min(1).max(500).default(25),
    batchIntervalSeconds: z.number().int().min(1).max(3600).default(30),
    pilotSize: z.number().int().min(1).max(10).default(3),
}).superRefine((v, ctx) => {
    if (v.audienceSource === 'purchased_recently' && !v.purchasedWithinDays) ctx.addIssue({ code: 'custom', path: ['purchasedWithinDays'], message: 'Required for this audience.' });
    if (v.audienceSource === 'reporting_recently' && !v.reportingWithinDays) ctx.addIssue({ code: 'custom', path: ['reportingWithinDays'], message: 'Required for this audience.' });
    if (v.stationScope === 'selected' && v.stationIds.length === 0) ctx.addIssue({ code: 'custom', path: ['stationIds'], message: 'Choose at least one station.' });
});
export type CreateCampaignInput = z.infer<typeof createCampaignSchema>;

async function event(campaignId: string, type: string, actor: GiftActor | null, detail: Record<string, unknown> = {}, recipientId: string | null = null) {
    const { error } = await adminClient.from('gift_campaign_events').insert({
        campaign_id: campaignId, recipient_id: recipientId, event_type: type,
        actor_type: actor ? 'staff' : 'system', actor_id: actor?.userId ?? null, detail,
    });
    if (error) throw new GiftCampaignError(`Event could not be recorded: ${error.message}`, 'event_write_failed', 500);
}

const audit = (actor: GiftActor, action: string, id: string, after?: Record<string, unknown>) =>
    logAction({ actorUserId: actor.userId, actorType: 'staff', actorRole: actor.role, ip: actor.ip ?? null, action, targetType: 'gift_campaign', targetId: id, after: after ?? null })
        .catch(() => undefined);

export async function getCampaign(id: string): Promise<Record<string, any>> {
    if (!uuid.safeParse(id).success) throw new GiftCampaignError('Campaign id is not valid.', 'invalid_id', 400);
    const { data, error } = await adminClient.from('gift_campaigns').select('*').eq('id', id).maybeSingle();
    if (error) throw new GiftCampaignError(error.message, 'db_error', 500);
    if (!data) throw new GiftCampaignError('Campaign not found.', 'not_found', 404);
    return data;
}

export async function listCampaigns(limit = 50) {
    const { data, error } = await adminClient.from('gift_campaigns').select('*').order('created_at', { ascending: false }).limit(Math.min(limit, 200));
    if (error) throw new GiftCampaignError(error.message, 'db_error', 500);
    return data ?? [];
}

async function setStatus(campaign: Record<string, any>, to: GiftCampaignStatus, patch: Record<string, unknown> = {}) {
    try { assertTransition(campaign.status, to); }
    catch (e) { if (e instanceof GiftStateError) throw new GiftCampaignError(e.message, e.code, 409); throw e; }
    const { data, error } = await adminClient.from('gift_campaigns').update({ status: to, ...patch })
        .eq('id', campaign.id).eq('status', campaign.status).select('*').maybeSingle();
    if (error) throw new GiftCampaignError(error.message, 'db_error', 409);
    if (!data) throw new GiftCampaignError('The campaign changed while you were working. Reload and try again.', 'stale_state', 409);
    return data as Record<string, any>;
}

export async function createCampaign(input: unknown, actor: GiftActor) {
    const v = createCampaignSchema.parse(input);
    const { data, error } = await adminClient.from('gift_campaigns').insert({
        name: v.name, occasion: v.occasion, message_template: v.messageTemplate ?? null,
        audience_source: v.audienceSource, purchased_within_days: v.purchasedWithinDays ?? null,
        reporting_within_days: v.reportingWithinDays ?? null, station_scope: v.stationScope, station_ids: v.stationScope === 'selected' ? v.stationIds : [],
        kwh_per_meter: v.kwhPerMeter, max_total_kwh: v.maxTotalKwh ?? null,
        funding_source: v.fundingSource, funding_note: v.fundingNote ?? null, notify_mode: v.notifyMode,
        scheduled_at: v.scheduledAt ?? null, timezone: v.timezone, batch_size: v.batchSize,
        batch_interval_seconds: v.batchIntervalSeconds, pilot_size: v.pilotSize, created_by: actor.userId,
    }).select('*').single();
    if (error || !data) throw new GiftCampaignError(error?.message ?? 'Campaign could not be created.', 'db_error', 400);
    await event(data.id, 'campaign_created', actor, { kwhPerMeter: v.kwhPerMeter, audienceSource: v.audienceSource });
    await audit(actor, 'gift_campaign.created', data.id, { name: v.name, kwhPerMeter: v.kwhPerMeter });
    return data as Record<string, any>;
}

/** Build (or rebuild) the frozen recipient list and the numbers an approver reviews. */
export async function buildDryRun(campaignId: string, actor: GiftActor, manualMeterIds?: string[]) {
    const campaign = await getCampaign(campaignId);
    if (!['draft', 'dry_run_ready'].includes(campaign.status)) {
        throw new GiftCampaignError('The list can only be rebuilt before the campaign is submitted.', 'invalid_state', 409);
    }
    const kwh = Number(campaign.kwh_per_meter);
    if (campaign.audience_source === 'manual_list' && !manualMeterIds?.length) {
        throw new GiftCampaignError('Send the meter list with every dry-run for a hand-picked campaign.', 'manual_list_required', 422);
    }
    const audience = await resolveGiftAudience({
        source: campaign.audience_source, purchasedWithinDays: campaign.purchased_within_days,
        reportingWithinDays: campaign.reporting_within_days, stationScope: campaign.station_scope,
        stationIds: campaign.station_ids ?? [], manualMeterIds,
    });
    if (audience.included.length === 0) throw new GiftCampaignError('No meters qualify with these rules.', 'empty_audience', 422);

    const pilotIds = pickPilotMeters(audience.included.map((c) => ({ meterId: c.meterId, stationId: c.stationId })), campaign.pilot_size);
    const pilotSet = new Set(pilotIds);
    let estimatedMinor = 0;
    const byStation: Record<string, { meters: number; kwh: number }> = {};
    for (const c of audience.included) {
        const price = audience.pricePerKwhByTariff.get(c.tariffId!.toUpperCase().trim())!;
        estimatedMinor += energyMinorForKwh(kwh, price);
        const key = c.stationId ?? 'unknown';
        byStation[key] = { meters: (byStation[key]?.meters ?? 0) + 1, kwh: Number(((byStation[key]?.kwh ?? 0) + kwh).toFixed(3)) };
    }
    const estimatedKwh = Number((audience.included.length * kwh).toFixed(3));
    if (campaign.max_total_kwh != null && estimatedKwh > Number(campaign.max_total_kwh)) {
        throw new GiftCampaignError(`This list needs ${estimatedKwh} kWh, above the ${campaign.max_total_kwh} kWh cap. Raise the cap or narrow the audience.`, 'cap_exceeded', 422);
    }

    const exclusionCounts: Record<string, number> = {};
    for (const x of audience.excluded) exclusionCounts[x.reason] = (exclusionCounts[x.reason] ?? 0) + 1;
    const wantsSms = ['sms', 'sms_email'].includes(campaign.notify_mode);
    const wantsEmail = ['email', 'sms_email'].includes(campaign.notify_mode);
    const summary = {
        included: audience.included.length, excluded: audience.excluded.length, exclusionReasons: exclusionCounts,
        notInScope: audience.notInScope, estimatedTotalKwh: estimatedKwh, estimatedTotalMinor: estimatedMinor,
        byStation, pilotMeterIds: pilotIds,
        reach: {
            smsContactable: audience.included.filter((c) => c.phone).length,
            emailContactable: audience.included.filter((c) => c.email).length,
            nameUnknown: audience.included.filter((c) => !c.customerName).length,
        },
        notifyMode: campaign.notify_mode,
    };
    const hash = dryRunHash({ kwhPerMeter: kwh, meterIds: audience.included.map((c) => c.meterId), pilotMeterIds: pilotIds });

    const { error: delError } = await adminClient.from('gift_campaign_recipients').delete().eq('campaign_id', campaignId);
    if (delError) throw new GiftCampaignError(`Old list could not be cleared: ${delError.message}`, 'db_error', 409);

    const rows = [
        ...audience.included.map((c) => ({ c, reason: null as string | null })),
        ...audience.excluded.map((x) => ({ c: x.candidate, reason: x.reason as string })),
    ].map(({ c, reason }) => ({
        campaign_id: campaignId, meter_id: c.meterId, customer_id: c.customerId, customer_name: c.customerName,
        station_id: c.stationId, tariff_id: c.tariffId, meter_type: c.meterType, is_pilot: !reason && pilotSet.has(c.meterId),
        status: reason ? 'excluded' : 'queued', exclusion_reason: reason,
        idempotency_key: hashIdempotency(['gift', campaignId, c.meterId]),
        notify_phone: wantsSms ? c.phone : null, notify_email: wantsEmail ? c.email : null, locale: c.locale,
        sms_status: wantsSms && !c.phone ? 'skipped_no_contact' : 'not_sent',
        email_status: wantsEmail && !c.email ? 'skipped_no_contact' : 'not_sent',
    }));
    for (let i = 0; i < rows.length; i += 500) {
        const { error } = await adminClient.from('gift_campaign_recipients').insert(rows.slice(i, i + 500));
        if (error) throw new GiftCampaignError(`List could not be saved: ${error.message}`, 'db_error', 500);
    }

    const updated = await setStatus(campaign, 'dry_run_ready', {
        dry_run_at: new Date().toISOString(), dry_run_hash: hash, dry_run_summary: summary,
        estimated_total_kwh: estimatedKwh, estimated_total_minor: estimatedMinor,
    });
    await event(campaignId, 'dry_run_built', actor, { included: summary.included, excluded: summary.excluded, estimatedTotalKwh: estimatedKwh, hash });
    await audit(actor, 'gift_campaign.dry_run_built', campaignId, { included: summary.included, estimatedTotalKwh: estimatedKwh });
    return { campaign: updated, summary };
}

export async function submitForApproval(campaignId: string, actor: GiftActor) {
    const campaign = await getCampaign(campaignId);
    if (campaign.created_by !== actor.userId) throw new GiftCampaignError('Only the person who created the campaign can submit it.', 'not_maker', 403);
    if (campaign.max_total_kwh == null) throw new GiftCampaignError('Set a kWh cap before submitting.', 'cap_required', 422);
    const updated = await setStatus(campaign, 'pending_approval');
    await event(campaignId, 'submitted', actor);
    await audit(actor, 'gift_campaign.submitted', campaignId);
    return updated;
}

/** Checker approves the exact list they reviewed: the hash must still match the current dry-run. */
export async function approveCampaign(campaignId: string, actor: GiftActor, reviewedHash: string) {
    const campaign = await getCampaign(campaignId);
    if (campaign.created_by === actor.userId) throw new GiftCampaignError('The approver must be a different person from the creator.', 'self_approval', 403);
    if (!reviewedHash || reviewedHash !== campaign.dry_run_hash) {
        throw new GiftCampaignError('The list changed after you opened it. Review the current dry-run and approve again.', 'hash_mismatch', 409);
    }
    const updated = await setStatus(campaign, 'approved', {
        approved_by: actor.userId, approved_at: new Date().toISOString(), approved_dry_run_hash: campaign.dry_run_hash,
    });
    await event(campaignId, 'approved', actor, { hash: campaign.dry_run_hash });
    await audit(actor, 'gift_campaign.approved', campaignId, { hash: campaign.dry_run_hash });
    return updated;
}

export async function rejectCampaign(campaignId: string, actor: GiftActor, reason: string) {
    const campaign = await getCampaign(campaignId);
    if (!reason.trim()) throw new GiftCampaignError('A reason is required.', 'reason_required', 422);
    if (campaign.created_by === actor.userId) throw new GiftCampaignError('The reviewer must be a different person from the creator.', 'self_approval', 403);
    const updated = await setStatus(campaign, 'rejected', { rejected_by: actor.userId, rejected_at: new Date().toISOString(), rejection_reason: reason.trim() });
    await event(campaignId, 'rejected', actor, { reason: reason.trim() });
    await audit(actor, 'gift_campaign.rejected', campaignId, { reason: reason.trim() });
    return updated;
}

/** Approved -> send to the pilot meters only. */
export async function startPilot(campaignId: string, actor: GiftActor) {
    const campaign = await getCampaign(campaignId);
    const updated = await setStatus(campaign, 'pilot_running', { started_at: new Date().toISOString() });
    await event(campaignId, 'pilot_started', actor, { pilotSize: campaign.pilot_size });
    await audit(actor, 'gift_campaign.pilot_started', campaignId);
    return updated;
}

async function pilotRows(campaignId: string) {
    const { data, error } = await adminClient.from('gift_campaign_recipients').select('id, status, attempts').eq('campaign_id', campaignId).eq('is_pilot', true);
    if (error) throw new GiftCampaignError(error.message, 'db_error', 500);
    return (data ?? []) as Array<{ id: string; status: string; attempts: number }>;
}

/** Pilot all delivered and reviewed by a human -> schedule (future time) or start the full run. */
export async function releasePilot(campaignId: string, actor: GiftActor) {
    const campaign = await getCampaign(campaignId);
    // A pilot meter staff excluded (with a recorded reason) no longer blocks release, but at least one meter must have
    // been delivered and confirmed, so the gift path is still proven end to end.
    const pilots = (await pilotRows(campaignId)).filter((p) => p.status !== 'excluded');
    if (pilots.length === 0 || pilots.some((p) => p.status !== 'delivered')) {
        throw new GiftCampaignError('Every pilot meter must show a confirmed delivery, or be excluded with a reason, before the full run can be released.', 'pilot_not_clean', 409);
    }
    const future = campaign.scheduled_at && new Date(campaign.scheduled_at).getTime() > Date.now();
    const target: GiftCampaignStatus = future ? 'scheduled' : 'running';
    const updated = await setStatus(campaign, target, {
        pilot_released_by: actor.userId, pilot_released_at: new Date().toISOString(), ...(target === 'running' ? { started_at: campaign.started_at ?? new Date().toISOString() } : {}),
    });
    await event(campaignId, 'pilot_released', actor, { target });
    await audit(actor, 'gift_campaign.pilot_released', campaignId, { target });
    return updated;
}

/**
 * Take one failed or held pilot meter out of the campaign, with a reason, so a meter that cannot take a token (for example
 * one whose key is out of sync) does not block the full run. Only a meter staff can see is stuck can be excluded, never one
 * that is delivered or still being sent. The reason, the meter's earlier status and its last error go into the event log.
 */
export async function excludePilotMeter(campaignId: string, actor: GiftActor, recipientId: string, reason: string) {
    const campaign = await getCampaign(campaignId);
    if (campaign.status !== 'pilot_review') {
        throw new GiftCampaignError('A pilot meter can only be excluded while the pilot is waiting for review.', 'invalid_state', 409);
    }
    const { data: row, error: readError } = await adminClient.from('gift_campaign_recipients')
        .select('id, meter_id, status, is_pilot, last_error').eq('id', recipientId).eq('campaign_id', campaignId).maybeSingle();
    if (readError) throw new GiftCampaignError(readError.message, 'db_error', 500);
    if (!row || !row.is_pilot) throw new GiftCampaignError('That meter is not a pilot meter in this campaign.', 'not_found', 404);
    if (!['review', 'failed'].includes(row.status as string)) {
        throw new GiftCampaignError('Only a pilot meter that failed or is held for review can be excluded.', 'not_excludable', 409);
    }
    const previousStatus = row.status as string;
    const previousError = (row.last_error as string | null) ?? null;
    // Guarded on the status we just read, so a meter that changed in between is not excluded by mistake.
    const { data: changed, error } = await adminClient.from('gift_campaign_recipients')
        .update({ status: 'excluded', exclusion_reason: 'staff_excluded', next_attempt_at: null })
        .eq('id', recipientId).eq('campaign_id', campaignId).eq('status', previousStatus).select('id');
    if (error) throw new GiftCampaignError(error.message, 'db_error', 500);
    if (!changed || changed.length !== 1) throw new GiftCampaignError('That meter changed while you were excluding it. Reload and try again.', 'conflict', 409);
    await event(campaignId, 'recipient_excluded', actor, {
        reason, pilot: true, meterId: row.meter_id, previousStatus, previousError,
    }, recipientId);
    await audit(actor, 'gift_campaign.pilot_meter_excluded', campaignId, { recipientId, meterId: row.meter_id, reason });
    return { recipientId, meterId: row.meter_id as string };
}

/** Put failed or held pilot meters back in the queue and run the pilot again. */
export async function retryPilot(campaignId: string, actor: GiftActor) {
    const campaign = await getCampaign(campaignId);
    const { error } = await adminClient.from('gift_campaign_recipients')
        .update({ status: 'queued', attempts: 0, next_attempt_at: null, last_error: null })
        .eq('campaign_id', campaignId).eq('is_pilot', true).in('status', ['failed', 'review']);
    if (error) throw new GiftCampaignError(error.message, 'db_error', 500);
    const updated = await setStatus(campaign, 'pilot_running');
    await event(campaignId, 'pilot_started', actor, { retry: true });
    await audit(actor, 'gift_campaign.pilot_retried', campaignId);
    return updated;
}

export async function pauseCampaign(campaignId: string, actor: GiftActor) {
    const campaign = await getCampaign(campaignId);
    const updated = await setStatus(campaign, 'paused', { paused_at: new Date().toISOString() });
    await event(campaignId, 'paused', actor, { from: campaign.status });
    await audit(actor, 'gift_campaign.paused', campaignId);
    return updated;
}

export async function resumeCampaign(campaignId: string, actor: GiftActor) {
    const campaign = await getCampaign(campaignId);
    const target: GiftCampaignStatus = campaign.pilot_released_at ? 'running' : 'pilot_running';
    const updated = await setStatus(campaign, target, { paused_at: null });
    await event(campaignId, 'resumed', actor, { to: target });
    await audit(actor, 'gift_campaign.resumed', campaignId);
    return updated;
}

/** Kill switch: stops claiming immediately. In-flight meters are reconciled, never abandoned silently. */
export async function killCampaign(campaignId: string, actor: GiftActor, reason: string) {
    const campaign = await getCampaign(campaignId);
    if (!reason.trim()) throw new GiftCampaignError('A reason is required.', 'reason_required', 422);
    const updated = await setStatus(campaign, 'killed', { killed_by: actor.userId, kill_reason: reason.trim(), finished_at: new Date().toISOString() });
    await event(campaignId, 'killed', actor, { reason: reason.trim() });
    await audit(actor, 'gift_campaign.killed', campaignId, { reason: reason.trim() });
    return updated;
}

export async function cancelCampaign(campaignId: string, actor: GiftActor) {
    const campaign = await getCampaign(campaignId);
    const updated = await setStatus(campaign, 'cancelled', { finished_at: new Date().toISOString() });
    await event(campaignId, 'cancelled', actor);
    await audit(actor, 'gift_campaign.cancelled', campaignId);
    return updated;
}

/** Worker-initiated state change (no staff actor): auto-pause, pilot_review, completion. Guarded on the current status. */
export async function systemTransition(campaignId: string, from: GiftCampaignStatus, to: GiftCampaignStatus, eventType: string, detail: Record<string, unknown> = {}, patch: Record<string, unknown> = {}) {
    assertTransition(from, to);
    const { data, error } = await adminClient.from('gift_campaigns').update({ status: to, ...patch }).eq('id', campaignId).eq('status', from).select('id').maybeSingle();
    if (error) throw new GiftCampaignError(error.message, 'db_error', 500);
    if (!data) return false; // someone else (e.g. a staff pause or kill) moved it first: respect that.
    await event(campaignId, eventType, null, detail);
    return true;
}

// ---- Live board ---------------------------------------------------------------------------------------

const RECIPIENT_STATUSES = ['queued', 'claimed', 'sending', 'delivered', 'failed', 'review', 'excluded'] as const;

export interface BoardQuery { status?: string; stationId?: string; search?: string; limit?: number; offset?: number }

export async function getBoard(campaignId: string, query: BoardQuery = {}) {
    const campaign = await getCampaign(campaignId);
    const counts: Record<string, number> = {};
    const byStation: Record<string, Record<string, number>> = {};
    let kwhDelivered = 0;
    let lastDeliveredAt: string | null = null;
    const fiveMinAgo = Date.now() - 5 * 60_000;
    let deliveredLast5 = 0;
    const failureReasons: Record<string, number> = {};

    for (let from = 0; ; from += 1000) {
        const { data, error } = await adminClient.from('gift_campaign_recipients')
            .select('station_id, status, units_kwh, delivered_at, last_error, exclusion_reason').eq('campaign_id', campaignId).range(from, from + 999);
        if (error) throw new GiftCampaignError(error.message, 'db_error', 500);
        for (const r of (data ?? []) as any[]) {
            counts[r.status] = (counts[r.status] ?? 0) + 1;
            const st = r.station_id ?? 'unknown';
            byStation[st] = byStation[st] ?? {};
            byStation[st]![r.status] = (byStation[st]![r.status] ?? 0) + 1;
            if (r.status === 'delivered') {
                kwhDelivered += Number(r.units_kwh ?? 0);
                if (r.delivered_at && (!lastDeliveredAt || r.delivered_at > lastDeliveredAt)) lastDeliveredAt = r.delivered_at;
                if (r.delivered_at && new Date(r.delivered_at).getTime() >= fiveMinAgo) deliveredLast5 += 1;
            }
            if (['failed', 'review'].includes(r.status)) {
                const key = String(r.last_error ?? 'unknown').split(':')[0]!.slice(0, 60);
                failureReasons[key] = (failureReasons[key] ?? 0) + 1;
            }
        }
        if (!data || data.length < 1000) break;
    }
    const total = RECIPIENT_STATUSES.filter((s) => s !== 'excluded').reduce((n, s) => n + (counts[s] ?? 0), 0);
    const remaining = (counts.queued ?? 0) + (counts.claimed ?? 0) + (counts.sending ?? 0) + (counts.failed ?? 0);
    const perMinute = deliveredLast5 / 5;

    let list = adminClient.from('gift_campaign_recipients')
        .select('id, meter_id, customer_name, station_id, status, is_pilot, attempts, dispatched_at, delivered_at, units_kwh, last_error, exclusion_reason, sms_status, email_status, provider_receipt_ref', { count: 'exact' })
        .eq('campaign_id', campaignId);
    if (query.status && (RECIPIENT_STATUSES as readonly string[]).includes(query.status)) list = list.eq('status', query.status);
    if (query.stationId) list = list.eq('station_id', query.stationId);
    if (query.search) {
        const term = query.search.replace(/[^\w\s.-]/g, '').trim();
        if (term) list = list.or(`meter_id.ilike.%${term}%,customer_name.ilike.%${term}%`);
    }
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
    const offset = Math.max(query.offset ?? 0, 0);
    const { data: rows, error: listError, count } = await list.order('dispatched_at', { ascending: false, nullsFirst: false }).order('meter_id').range(offset, offset + limit - 1);
    if (listError) throw new GiftCampaignError(listError.message, 'db_error', 500);

    const { data: lastEvent } = await adminClient.from('gift_campaign_events').select('id').eq('campaign_id', campaignId).order('id', { ascending: false }).limit(1).maybeSingle();

    return {
        dispatcher: await dispatcherHealth(),
        campaign: {
            id: campaign.id, name: campaign.name, occasion: campaign.occasion, status: campaign.status, kwhPerMeter: campaign.kwh_per_meter,
            maxTotalKwh: campaign.max_total_kwh, notifyMode: campaign.notify_mode, scheduledAt: campaign.scheduled_at,
            startedAt: campaign.started_at, finishedAt: campaign.finished_at, pilotReleasedAt: campaign.pilot_released_at,
        },
        analytics: {
            total, counts, byStation, kwhDelivered: Number(kwhDelivered.toFixed(3)), lastDeliveredAt,
            deliveredPercent: total ? Number(((counts.delivered ?? 0) / total * 100).toFixed(1)) : 0,
            perMinute: Number(perMinute.toFixed(2)),
            etaMinutes: perMinute > 0 ? Math.ceil(remaining / perMinute) : null,
            failureReasons,
        },
        recipients: { items: rows ?? [], total: count ?? 0, limit, offset },
        lastEventId: lastEvent?.id ?? 0,
    };
}

/**
 * Is anything driving dispatch? Production has no always-on worker, so sending depends on a cron job. The board shows this
 * so a campaign that sits in "queued" explains itself instead of looking healthy. `installed: false` means the cron
 * migration has not been applied to this database.
 */
export async function dispatcherHealth(): Promise<{ installed: boolean; lastRunAt: string | null; lastError: string | null; ageSeconds: number | null }> {
    const { data, error } = await adminClient.from('gift_dispatch_lease').select('last_run_at, last_error').eq('singleton', true).maybeSingle();
    if (error) return { installed: false, lastRunAt: null, lastError: null, ageSeconds: null };
    const lastRunAt = (data?.last_run_at as string | null | undefined) ?? null;
    return {
        installed: true,
        lastRunAt,
        lastError: (data?.last_error as string | null | undefined) ?? null,
        ageSeconds: lastRunAt ? Math.max(0, Math.round((Date.now() - new Date(lastRunAt).getTime()) / 1000)) : null,
    };
}

export async function listEvents(campaignId: string, afterId = 0, limit = 100) {
    const { data, error } = await adminClient.from('gift_campaign_events').select('*').eq('campaign_id', campaignId).gt('id', afterId).order('id').limit(Math.min(limit, 500));
    if (error) throw new GiftCampaignError(error.message, 'db_error', 500);
    return data ?? [];
}

export const giftEvent = event;
