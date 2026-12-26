/**
 * Gift dispatch worker. Acts only on campaigns a human moved to pilot_running or running.
 *
 * Truth rules (never relaxed):
 *   - A gift is `delivered` only when the OEM remote-send task reports success. A task still pending is `sending`
 *     and is reconciled by polling the OEM, never retried blind.
 *   - If the OEM reports different kWh than the gift (beyond tolerance), the token is NOT sent: the meter goes to `review`.
 *   - A token is generated at most once per meter and stored (service-role only); a retry resends that same token.
 *   - No guessed tariff price, no guessed units, no wallet debit and no ledger entry (a gift moves no customer money).
 *
 * Safe to run from several workers: recipients are claimed with FOR UPDATE SKIP LOCKED.
 */
import { adminClient } from '../db/supabase.js';
import { env } from '../config/env.js';
import { assertOemVendAvailable, OemQuotaCircuitError, recordOemQuotaFailure } from './oem-quota-circuit.js';
import { createRemoteSendTask, lookupMeter, pollRemoteSendStatus, TokenEngineError } from './token-engine.js';
import { generateTokenOnce, TOKEN_RESULT_UNKNOWN } from './token-once.js';
import { isDirectCreditMeter } from './vending-strategy.js';
import { energyMinorForKwh, loadTariffPrices, unitsForEnergyMinor, unitsWithinTolerance } from './gift-pricing.js';
import { giftEvent, systemTransition } from './gift-campaigns.js';
import { MAX_GIFT_ATTEMPTS, retryDelayMinutes } from './gift-state.js';
import { deliverQueuedGiftNotices, queueGiftNotices } from './gift-notify.js';

const CONCURRENCY = 3;                 // createRemoteSendTask can wait up to ~60s per meter
const STALE_CLAIM_MINUTES = 10;

interface Recipient {
    id: string; campaign_id: string; meter_id: string; attempts: number; is_pilot: boolean; customer_name: string | null;
    remote_task_id: string | null; status: string;
}

const clip = (s: string) => s.slice(0, 500);
const minutesFromNow = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

async function patchRecipient(id: string, patch: Record<string, unknown>) {
    const { error } = await adminClient.from('gift_campaign_recipients').update(patch).eq('id', id);
    if (error) throw new Error(`recipient ${id} update failed: ${error.message}`);
}

async function markDelivered(campaign: any, r: Recipient, taskId: string, units: number | null, remark: string | null) {
    await patchRecipient(r.id, {
        status: 'delivered', delivered_at: new Date().toISOString(), remote_task_id: taskId, provider_receipt_ref: `task:${taskId}`,
        ...(units != null ? { units_kwh: units } : {}), last_error: null,
    });
    await giftEvent(campaign.id, 'dispatch_confirmed', null, { taskId, units, remark }, r.id);
    await queueGiftNotices(campaign, r.id).catch((e) => console.error('[gift-dispatch] notice queue failed:', e instanceof Error ? e.message : e));
}

async function toReview(campaign: any, r: Recipient, code: string, message: string) {
    await patchRecipient(r.id, { status: 'review', last_error: clip(`${code}: ${message}`), next_attempt_at: null });
    await giftEvent(campaign.id, 'dispatch_review', null, { code, message: clip(message) }, r.id);
}

async function toFailedOrReview(campaign: any, r: Recipient, code: string, message: string) {
    if (r.attempts >= MAX_GIFT_ATTEMPTS) return toReview(campaign, r, code, message);
    const next = minutesFromNow(retryDelayMinutes(r.attempts));
    await patchRecipient(r.id, { status: 'failed', last_error: clip(`${code}: ${message}`), next_attempt_at: next });
    await giftEvent(campaign.id, 'dispatch_retry_scheduled', null, { code, message: clip(message), attempt: r.attempts, nextAttemptAt: next }, r.id);
}

async function processRecipient(campaign: any, r: Recipient): Promise<'ok' | 'paused'> {
    const target = Number(campaign.kwh_per_meter);
    try {
        await giftEvent(campaign.id, 'dispatch_claimed', null, { attempt: r.attempts }, r.id);
        const meter = await lookupMeter(r.meter_id);
        if (isDirectCreditMeter(meter)) {
            await toReview(campaign, r, 'direct_credit_unsupported', 'This meter vends by direct credit, which gift campaigns do not support yet.');
            return 'ok';
        }
        const priceMap = await loadTariffPrices([meter.tariffId]);
        const price = priceMap.get(String(meter.tariffId).toUpperCase().trim());
        if (!price || 'error' in price) {
            await toReview(campaign, r, price && 'error' in price ? price.error : 'tariff_unpriced', `Tariff ${meter.tariffId} has no single price.`);
            return 'ok';
        }

        const { data: stored } = await adminClient.from('gift_campaign_tokens').select('token, units_kwh').eq('recipient_id', r.id).maybeSingle();
        let token = stored?.token as string | undefined;
        let units = stored?.units_kwh != null ? Number(stored.units_kwh) : null;

        if (!token) {
            const energyMinor = energyMinorForKwh(target, price.pricePerKwh);
            const generated = await generateTokenOnce({
                meterId: meter.meterId, customerId: meter.customerId, customerName: meter.customerName, stationId: meter.stationId,
                amountMinor: energyMinor, units: unitsForEnergyMinor(energyMinor, price.pricePerKwh), tariffId: meter.tariffId,
                isThreePhase: meter.isThreePhase, sgc: meter.sgc, oemId: meter.oemId, reference: `gift:${r.id}`,
            });
            token = generated.token; units = Number(generated.units);
            const { error: tokenError } = await adminClient.from('gift_campaign_tokens').upsert({ recipient_id: r.id, token, units_kwh: units }, { onConflict: 'recipient_id' });
            if (tokenError) throw new Error(`token could not be stored: ${tokenError.message}`);
            await patchRecipient(r.id, { priced_amount_minor: energyMinor, token_last4: token.replace(/\s+/g, '').slice(-4) });
            if (!unitsWithinTolerance(units, target)) {
                await toReview(campaign, r, 'units_mismatch', `Meter system reports ${units} kWh for a ${target} kWh gift. Token was not sent.`);
                return 'ok';
            }
        } else if (units != null && !unitsWithinTolerance(units, target)) {
            await toReview(campaign, r, 'units_mismatch', `Stored token is ${units} kWh for a ${target} kWh gift. Token was not sent.`);
            return 'ok';
        }

        await patchRecipient(r.id, { status: 'sending', dispatched_at: new Date().toISOString() });
        await giftEvent(campaign.id, 'dispatch_sent', null, { stationId: meter.stationId }, r.id);
        const task = await createRemoteSendTask({
            customerId: meter.customerId || meter.meterId, customerName: meter.customerName, meterId: meter.meterId,
            stationId: meter.stationId, protocolVersion: meter.protocolVersion, token, reference: `gift:${r.id}`, oemId: meter.oemId,
        });
        if (task.status === 'success') await markDelivered(campaign, r, task.taskId, units, task.remark ?? null);
        else await patchRecipient(r.id, { remote_task_id: task.taskId }); // still running at the OEM: reconcile polls it
        return 'ok';
    } catch (error) {
        const code = error instanceof TokenEngineError ? error.code : (error as { code?: string })?.code ?? 'dispatch_error';
        const message = error instanceof Error ? error.message : 'Dispatch failed.';
        if (code === 'oem_insufficient_quota') {
            await recordOemQuotaFailure(null, message).catch(() => undefined);
            await patchRecipient(r.id, { status: 'queued', attempts: Math.max(r.attempts - 1, 0), last_error: clip(`${code}: ${message}`) });
            await giftEvent(campaign.id, 'oem_circuit_paused', null, { code }, r.id);
            return 'paused';
        }
        if (code.startsWith('energy_authorization')) {
            await patchRecipient(r.id, { status: 'queued', attempts: Math.max(r.attempts - 1, 0), last_error: clip(`${code}: ${message}`) });
            await systemTransition(campaign.id, campaign.status, 'paused', 'paused', { reason: code }, { paused_at: new Date().toISOString() });
            return 'paused';
        }
        if ([TOKEN_RESULT_UNKNOWN, 'token_already_used', 'token_already_sent', 'remote_token_rejected'].includes(code)) { await toReview(campaign, r, code, message); return 'ok'; }
        await toFailedOrReview(campaign, r, code, message);
        return 'ok';
    }
}

/** Poll the OEM for meters whose remote task was started but not yet confirmed. */
async function reconcileInFlight(campaign: any) {
    const { data } = await adminClient.from('gift_campaign_recipients').select('id, campaign_id, meter_id, attempts, is_pilot, customer_name, remote_task_id, status')
        .eq('campaign_id', campaign.id).eq('status', 'sending').not('remote_task_id', 'is', null).limit(50);
    for (const r of (data ?? []) as Recipient[]) {
        try {
            const { data: tok } = await adminClient.from('gift_campaign_tokens').select('token, units_kwh').eq('recipient_id', r.id).maybeSingle();
            const status = await pollRemoteSendStatus(r.remote_task_id!, { meterId: r.meter_id, token: tok?.token });
            if (status.status === 'success') await markDelivered(campaign, r, status.taskId, tok?.units_kwh != null ? Number(tok.units_kwh) : null, status.remark ?? null);
            else if (status.status === 'failed') await toReview(campaign, r, 'remote_send_failed', status.remark ?? 'Meter rejected the token.');
        } catch (e) {
            console.error('[gift-dispatch] reconcile failed:', r.id, e instanceof Error ? e.message : e);
        }
    }
    // Claimed/sending rows with no OEM task that went quiet (worker died): queue them again. A stored token is reused.
    const cutoff = new Date(Date.now() - STALE_CLAIM_MINUTES * 60_000).toISOString();
    await adminClient.from('gift_campaign_recipients').update({ status: 'failed', next_attempt_at: new Date().toISOString(), last_error: 'worker_interrupted: requeued' })
        .eq('campaign_id', campaign.id).in('status', ['claimed', 'sending']).is('remote_task_id', null).lt('claimed_at', cutoff);
}

async function lastClaimAt(campaignId: string): Promise<number> {
    const { data } = await adminClient.from('gift_campaign_events').select('created_at').eq('campaign_id', campaignId).eq('event_type', 'dispatch_claimed').order('id', { ascending: false }).limit(1).maybeSingle();
    return data?.created_at ? new Date(data.created_at).getTime() : 0;
}

async function openCount(campaignId: string, pilotOnly: boolean): Promise<number> {
    let q = adminClient.from('gift_campaign_recipients').select('id', { count: 'exact', head: true }).eq('campaign_id', campaignId).in('status', ['queued', 'claimed', 'sending', 'failed']);
    if (pilotOnly) q = q.eq('is_pilot', true);
    const { count, error } = await q;
    if (error) throw new Error(`open count failed: ${error.message}`);
    return count ?? 0;
}

export interface GiftTickOptions {
    /** Epoch ms after which no new send starts. A serverless caller sets this so the function never runs out of time mid-send. */
    deadlineAt?: number;
}

export async function runGiftDispatchTick(now = new Date(), options: GiftTickOptions = {}): Promise<{ campaigns: number; processed: number }> {
    const timeUp = () => options.deadlineAt !== undefined && Date.now() >= options.deadlineAt;
    // The same live-write switch that guards every money route also stops gift dispatch.
    if (!env.MONEY_WRITES_ENABLED) return { campaigns: 0, processed: 0 };

    // Scheduled campaigns whose time has come start running.
    const { data: due } = await adminClient.from('gift_campaigns').select('id').eq('status', 'scheduled').lte('scheduled_at', now.toISOString());
    for (const c of (due ?? []) as Array<{ id: string }>) await systemTransition(c.id, 'scheduled', 'running', 'started', { scheduled: true }, { started_at: now.toISOString() });

    const { data: active } = await adminClient.from('gift_campaigns').select('*').in('status', ['pilot_running', 'running']);
    let processed = 0;
    for (const campaign of (active ?? []) as any[]) {
        if (timeUp()) break;
        const pilotOnly = campaign.status === 'pilot_running';
        await reconcileInFlight(campaign);

        let blocked = false;
        try { await assertOemVendAvailable(null, now); }
        catch (e) { if (e instanceof OemQuotaCircuitError) blocked = true; else throw e; }

        if (!blocked && now.getTime() - (await lastClaimAt(campaign.id)) >= campaign.batch_interval_seconds * 1000) {
            const { data: claimed, error } = await adminClient.rpc('claim_gift_recipients', { p_campaign_id: campaign.id, p_limit: campaign.batch_size, p_pilot_only: pilotOnly });
            if (error) throw new Error(`claim failed: ${error.message}`);
            const rows = (claimed ?? []) as Recipient[];
            for (let i = 0; i < rows.length; i += CONCURRENCY) {
                if (timeUp()) {
                    // Out of time: give back everything not started so the next run picks it up.
                    await requeueUnsent(rows.slice(i));
                    break;
                }
                const results = await Promise.all(rows.slice(i, i + CONCURRENCY).map((r) => processRecipient(campaign, r)));
                processed += results.length;
                if (results.includes('paused')) {
                    // Put the unprocessed remainder of the batch back; nothing was sent for them.
                    await requeueUnsent(rows.slice(i + CONCURRENCY));
                    break;
                }
            }
        }

        if (await openCount(campaign.id, pilotOnly) === 0) {
            if (pilotOnly) await systemTransition(campaign.id, 'pilot_running', 'pilot_review', 'pilot_completed', { awaiting: 'human_review' });
            else await systemTransition(campaign.id, 'running', 'completed', 'completed', {}, { finished_at: new Date().toISOString() });
        }
    }
    return { campaigns: (active ?? []).length, processed };
}

/** Rows claimed but never started go back to the queue without burning an attempt. */
async function requeueUnsent(rows: Recipient[]): Promise<void> {
    for (const unsent of rows) {
        await adminClient.from('gift_campaign_recipients').update({ status: 'queued', attempts: Math.max(unsent.attempts - 1, 0) }).eq('id', unsent.id).eq('status', 'claimed');
    }
}

/**
 * One cron invocation (production has no always-on worker). A short database lease stops two overlapping
 * invocations from working on the same meters; the lease expires on its own if a run dies.
 */
export const GIFT_CRON_BUDGET_MS = 150_000;
const GIFT_LEASE_SECONDS = 240;

export async function runGiftDispatchCron(): Promise<{ skipped: boolean; campaigns: number; processed: number }> {
    if (!env.MONEY_WRITES_ENABLED) return { skipped: false, campaigns: 0, processed: 0 };
    const { data: holder, error } = await adminClient.rpc('try_acquire_gift_dispatch_lease', { p_seconds: GIFT_LEASE_SECONDS });
    if (error) throw new Error(`gift lease failed: ${error.message}`);
    if (!holder) return { skipped: true, campaigns: 0, processed: 0 };
    // The outcome is written to the lease row so the live board can show "dispatcher last ran ..." or the last error.
    let failure: string | null = null;
    try {
        const result = await runGiftDispatchTick(new Date(), { deadlineAt: Date.now() + GIFT_CRON_BUDGET_MS });
        await deliverQueuedGiftNotices();
        return { skipped: false, ...result };
    } catch (error) {
        failure = error instanceof Error ? error.message : String(error);
        throw error;
    } finally {
        await adminClient.rpc('release_gift_dispatch_lease', { p_holder: holder, p_error: failure }).then(() => undefined, () => undefined);
    }
}
