import { beforeEach, describe, expect, it, vi } from 'vitest';

interface Call { table: string; op: string; payload: any; filters: any[][]; single: boolean; head: boolean }
const h = vi.hoisted(() => ({
    calls: [] as any[],
    rpcCalls: [] as any[],
    events: [] as any[],
    transitions: [] as any[],
    campaign: null as any,
    recipient: null as any,
    storedToken: null as any,
    tariffRows: [] as any[],
    openCount: 1,
    env: { MONEY_WRITES_ENABLED: true },
    meter: null as any,
    generate: null as any,
    send: null as any,
    notified: [] as string[],
    quotaRecorded: [] as string[],
    leaseHolder: 'lease-1' as string | null,
    delivered: 0,
    extraRecipients: [] as any[],
}));

vi.mock('../../config/env.js', () => ({ env: h.env }));
vi.mock('../../db/supabase.js', () => {
    function chain(table: string) {
        const state: Call = { table, op: 'select', payload: null, filters: [], single: false, head: false };
        const run = () => Promise.resolve(respond(state));
        const api: any = new Proxy({}, {
            get(_t, prop: string) {
                if (prop === 'then') return (res: any, rej: any) => run().then(res, rej);
                return (...args: any[]) => {
                    if (prop === 'select' && state.op === 'select') { if (args[1]?.head) state.head = true; }
                    else if (['insert', 'update', 'upsert', 'delete'].includes(prop)) { state.op = prop; state.payload = args[0]; }
                    else if (prop === 'maybeSingle' || prop === 'single') { state.single = true; return run(); }
                    else if (prop !== 'select') state.filters.push([prop, ...args]);
                    return api;
                };
            },
        });
        return api;
    }
    function respond(c: Call) {
        h.calls.push(c);
        const has = (name: string, ...rest: any[]) => c.filters.some((f) => f[0] === name && rest.every((r, i) => JSON.stringify(f[i + 1]) === JSON.stringify(r)));
        if (c.table === 'gift_campaigns' && c.op === 'select') return { data: has('eq', 'status', 'scheduled') || has('lte') ? [] : [h.campaign], error: null };
        if (c.table === 'gift_campaign_events' && c.op === 'select') return { data: null, error: null };
        if (c.table === 'gift_campaign_tokens' && c.op === 'select') return { data: h.storedToken, error: null };
        if (c.table === 'gift_campaign_tokens' && c.op === 'upsert') { h.storedToken = c.payload; return { data: null, error: null }; }
        if (c.table === 'tariff_rate_history') return { data: h.tariffRows, error: null };
        if (c.table === 'gift_campaign_recipients' && c.op === 'select') {
            if (c.head) return { count: h.openCount, data: null, error: null };
            return { data: [], error: null }; // nothing in flight to reconcile
        }
        return { data: null, error: null };
    }
    return { adminClient: { from: (t: string) => chain(t), rpc: async (name: string, args: any) => { h.rpcCalls.push({ name, args }); if (name === 'try_acquire_gift_dispatch_lease') return { data: h.leaseHolder, error: null }; if (name === 'release_gift_dispatch_lease') return { data: null, error: null }; return { data: [h.recipient, ...h.extraRecipients], error: null }; } } };
});
vi.mock('../oem-quota-circuit.js', () => ({
    OemQuotaCircuitError: class extends Error {},
    assertOemVendAvailable: async () => undefined,
    recordOemQuotaFailure: async (_oem: unknown, message: string) => { h.quotaRecorded.push(message); },
}));
vi.mock('../token-engine.js', () => {
    class TokenEngineError extends Error { constructor(m: string, public code: string, public retryable = false) { super(m); } }
    return {
        TokenEngineError,
        lookupMeter: async () => h.meter,
        generateCreditToken: (...a: any[]) => h.generate(...a),
        createRemoteSendTask: (...a: any[]) => h.send(...a),
        pollRemoteSendStatus: async () => ({ taskId: 't', status: 'pending' }),
    };
});
vi.mock('../gift-campaigns.js', () => ({
    giftEvent: async (campaignId: string, type: string, _actor: unknown, detail: any, recipientId: string | null) => { h.events.push({ type, detail, recipientId }); },
    systemTransition: async (...a: any[]) => { h.transitions.push(a.slice(0, 4)); return true; },
}));
vi.mock('../gift-notify.js', () => ({
    queueGiftNotices: async (_c: unknown, id: string) => { h.notified.push(id); },
    deliverQueuedGiftNotices: async () => { h.delivered += 1; return { sms: 0, email: 0 }; },
}));

import { runGiftDispatchCron, runGiftDispatchTick } from '../gift-dispatch.js';
import { TokenEngineError } from '../token-engine.js';

const recipientUpdates = () => h.calls.filter((c) => c.table === 'gift_campaign_recipients' && c.op === 'update').map((c) => c.payload);
const lastStatus = () => recipientUpdates().map((p) => p.status).filter(Boolean).at(-1);

beforeEach(() => {
    Object.assign(h, { calls: [], rpcCalls: [], events: [], transitions: [], storedToken: null, notified: [], quotaRecorded: [], openCount: 1, leaseHolder: 'lease-1', delivered: 0, extraRecipients: [] });
    h.env.MONEY_WRITES_ENABLED = true;
    h.campaign = { id: 'camp-1', status: 'running', kwh_per_meter: 5, batch_size: 25, batch_interval_seconds: 30 };
    h.recipient = { id: 'rec-1', campaign_id: 'camp-1', meter_id: 'M1', attempts: 1, is_pilot: false, customer_name: 'Ada', remote_task_id: null, status: 'claimed' };
    h.tariffRows = [{ tariff_id: 'T1', unit_price_ngn: 100, effective_price_ngn: 100 }];
    h.meter = { meterId: 'M1', customerId: 'C1', customerName: 'Ada', stationId: 'S1', tariffId: 'T1', protocolVersion: '2.2', isThreePhase: false, sgc: null, oemId: null };
    h.generate = vi.fn(async () => ({ token: '1234 5678 9012 3456 7890', tokenRecordId: 'x', amountMinor: 50_000, units: 5, generatedAt: 'now', upstreamPayload: {} }));
    h.send = vi.fn(async () => ({ taskId: 'task-9', status: 'success', remark: null }));
});

describe('gift dispatch', () => {
    it('marks delivered only after the meter system confirms, then queues the customer notice', async () => {
        await runGiftDispatchTick();
        expect(h.generate).toHaveBeenCalledTimes(1);
        const input = h.generate.mock.calls[0][0];
        expect(input.amountMinor).toBe(50_000);           // 5 kWh x 100 NGN x 100 kobo, energy only, no VAT
        expect(input.units).toBe(5);
        expect(h.send).toHaveBeenCalledTimes(1);
        const delivered = recipientUpdates().find((p) => p.status === 'delivered');
        expect(delivered).toMatchObject({ provider_receipt_ref: 'task:task-9', units_kwh: 5 });
        expect(h.notified).toEqual(['rec-1']);
        expect(h.storedToken.token).toBe('1234 5678 9012 3456 7890');
    });

    it('leaves a still-running remote task as sending, never delivered', async () => {
        h.send = vi.fn(async () => ({ taskId: 'task-9', status: 'pending', remark: null }));
        await runGiftDispatchTick();
        expect(recipientUpdates().some((p) => p.status === 'delivered')).toBe(false);
        expect(recipientUpdates().some((p) => p.status === 'sending')).toBe(true);
        expect(recipientUpdates().some((p) => p.remote_task_id === 'task-9')).toBe(true);
        expect(h.notified).toEqual([]);
    });

    it('holds the gift for review and sends nothing when the meter system reports different kWh', async () => {
        h.generate = vi.fn(async () => ({ token: '1111 2222', tokenRecordId: 'x', amountMinor: 50_000, units: 9.6, generatedAt: 'now', upstreamPayload: {} }));
        await runGiftDispatchTick();
        expect(h.send).not.toHaveBeenCalled();
        expect(lastStatus()).toBe('review');
        expect(recipientUpdates().at(-1).last_error).toContain('units_mismatch');
        expect(h.storedToken.token).toBe('1111 2222');    // kept, so a human can inspect it and nothing is regenerated
        expect(h.notified).toEqual([]);
    });

    it('resends the stored token instead of generating a second one', async () => {
        h.storedToken = { token: 'AAAA BBBB', units_kwh: 5 };
        await runGiftDispatchTick();
        expect(h.generate).not.toHaveBeenCalled();
        expect(h.send.mock.calls[0][0].token).toBe('AAAA BBBB');
    });

    it('sends nothing for a direct-credit meter', async () => {
        h.meter = { ...h.meter, vendingStrategy: 'direct_credit' };
        await runGiftDispatchTick();
        expect(h.generate).not.toHaveBeenCalled();
        expect(lastStatus()).toBe('review');
        expect(recipientUpdates().at(-1).last_error).toContain('direct_credit_unsupported');
    });

    it('refuses to price from an unknown tariff', async () => {
        h.tariffRows = [];
        await runGiftDispatchTick();
        expect(h.generate).not.toHaveBeenCalled();
        expect(lastStatus()).toBe('review');
        expect(recipientUpdates().at(-1).last_error).toContain('tariff_unpriced');
    });

    it('retries a meter that is offline with backoff, then holds it after three tries', async () => {
        h.generate = vi.fn(async () => { throw new TokenEngineError('Meter is offline', 'meter_offline', true); });
        await runGiftDispatchTick();
        const first = recipientUpdates().at(-1);
        expect(first.status).toBe('failed');
        expect(new Date(first.next_attempt_at).getTime()).toBeGreaterThan(Date.now());
        expect(h.events.some((e) => e.type === 'dispatch_retry_scheduled')).toBe(true);

        h.calls = [];
        h.recipient = { ...h.recipient, attempts: 3 };
        await runGiftDispatchTick();
        expect(recipientUpdates().at(-1).status).toBe('review');
    });

    it('stops on an exhausted OEM quota without burning the meter\'s attempt', async () => {
        h.generate = vi.fn(async () => { throw new TokenEngineError('quota is insufficient', 'oem_insufficient_quota'); });
        await runGiftDispatchTick();
        expect(h.quotaRecorded).toHaveLength(1);
        expect(recipientUpdates().at(-1)).toMatchObject({ status: 'queued', attempts: 0 });
        expect(h.events.some((e) => e.type === 'oem_circuit_paused')).toBe(true);
    });

    it('treats an ambiguous remote rejection as review, never delivered', async () => {
        h.send = vi.fn(async () => { throw new TokenEngineError('already sent', 'token_already_sent'); });
        await runGiftDispatchTick();
        expect(lastStatus()).toBe('review');
        expect(h.notified).toEqual([]);
    });

    it('does nothing at all while money writes are switched off', async () => {
        h.env.MONEY_WRITES_ENABLED = false;
        const result = await runGiftDispatchTick();
        expect(result).toEqual({ campaigns: 0, processed: 0 });
        expect(h.rpcCalls).toHaveLength(0);
        expect(h.generate).not.toHaveBeenCalled();
    });

    it('claims only pilot meters during the pilot, and moves to pilot review once none are open', async () => {
        h.campaign.status = 'pilot_running';
        h.openCount = 0;
        await runGiftDispatchTick();
        expect(h.rpcCalls[0].args.p_pilot_only).toBe(true);
        expect(h.transitions).toContainEqual(['camp-1', 'pilot_running', 'pilot_review', 'pilot_completed']);
    });

    it('completes a running campaign only when nothing is open', async () => {
        h.openCount = 0;
        await runGiftDispatchTick();
        expect(h.transitions).toContainEqual(['camp-1', 'running', 'completed', 'completed']);
        h.transitions = []; h.openCount = 2;
        await runGiftDispatchTick();
        expect(h.transitions).toEqual([]);
    });

    describe('cron path', () => {
        const many = () => [1, 2, 3].map((n) => ({ ...h.recipient, id: `rec-${n + 1}`, meter_id: `M${n + 1}`, attempts: 2 }));

        it('starts nothing once the time budget is already spent', async () => {
            h.extraRecipients = many();
            await runGiftDispatchTick(new Date(), { deadlineAt: Date.now() - 1 });
            expect(h.generate).not.toHaveBeenCalled();
            expect(h.send).not.toHaveBeenCalled();
        });

        it('gives unstarted meters back without burning an attempt when time runs out mid-batch', async () => {
            h.extraRecipients = many();           // 4 claimed rows: first chunk of 3 runs, the 4th is left over
            const realNow = Date.now();
            let checks = 0;
            const spy = vi.spyOn(Date, 'now').mockImplementation(() => (checks++ < 3 ? realNow : realNow + 10_000_000));
            await runGiftDispatchTick(new Date(realNow), { deadlineAt: realNow + 60_000 });
            spy.mockRestore();
            const requeued = h.calls.filter((c) => c.table === 'gift_campaign_recipients' && c.op === 'update' && c.payload?.status === 'queued');
            expect(requeued.length).toBeGreaterThan(0);
            expect(requeued.every((c) => c.payload.attempts === 1)).toBe(true);
        });

        it('does nothing while money writes are off, without taking the lease', async () => {
            h.env.MONEY_WRITES_ENABLED = false;
            expect(await runGiftDispatchCron()).toEqual({ skipped: false, campaigns: 0, processed: 0 });
            expect(h.rpcCalls).toEqual([]);
        });

        it('skips the whole run when another run holds the lease', async () => {
            h.leaseHolder = null;
            expect((await runGiftDispatchCron()).skipped).toBe(true);
            expect(h.generate).not.toHaveBeenCalled();
            expect(h.rpcCalls.map((c) => c.name)).toEqual(['try_acquire_gift_dispatch_lease']);
        });

        it('runs one tick, sends queued notices, and releases the lease', async () => {
            await runGiftDispatchCron();
            expect(h.send).toHaveBeenCalledTimes(1);
            expect(h.delivered).toBe(1);
            const names = h.rpcCalls.map((c) => c.name);
            expect(names[0]).toBe('try_acquire_gift_dispatch_lease');
            expect(names.at(-1)).toBe('release_gift_dispatch_lease');
            expect(h.rpcCalls.at(-1).args).toEqual({ p_holder: 'lease-1', p_error: null });
        });

        it('releases the lease and records the error when the tick throws', async () => {
            h.rpcCalls = [];
            h.campaign = null;                    // the campaign query yields [null], which the tick cannot read
            await expect(runGiftDispatchCron()).rejects.toThrow();
            const release = h.rpcCalls.at(-1);
            expect(release.name).toBe('release_gift_dispatch_lease');
            expect(release.args.p_holder).toBe('lease-1');
            expect(typeof release.args.p_error).toBe('string');
            expect(release.args.p_error.length).toBeGreaterThan(0);
        });
    });
});
