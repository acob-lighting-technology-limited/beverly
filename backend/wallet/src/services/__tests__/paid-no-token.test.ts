import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ tables: {} as Record<string, any[]> }));

// Small in-memory stand-in for the query builder.
vi.mock('../../db/supabase.js', () => ({
    adminClient: {
        from(name: string) {
            const rows = (h.tables[name] ??= []);
            const filters: ((r: any) => boolean)[] = [];
            let patch: any;
            let slice: [number, number] = [0, 1e9];
            const q: any = {
                select: () => q, order: () => q,
                eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return q; },
                in: (k: string, v: unknown[]) => { filters.push((r) => v.includes(r[k])); return q; },
                range: (a: number, b: number) => { slice = [a, b + 1]; return q; },
                update: (p: any) => { patch = p; return q; },
                insert: (p: any) => { rows.push(p); return q; },
                upsert: (list: any[]) => {
                    for (const item of list) if (!rows.some((r) => r.exception_key === item.exception_key)) rows.push({ id: `case-${rows.length + 1}`, ...item });
                    return q;
                },
                then: (resolve: (v: unknown) => unknown) => {
                    const hit = rows.filter((r) => filters.every((f) => f(r)));
                    if (patch) hit.forEach((r) => Object.assign(r, patch));
                    return resolve({ data: hit.slice(...slice).map((r) => ({ ...r })), error: null });
                },
            };
            return q;
        },
    },
}));

const { classifyOrder, detectPaidNoToken, runCaseDetection } = await import('../paid-no-token.js');

const now = Date.parse('2026-12-26T12:00:00Z');
const ago = (min: number) => new Date(now - min * 60_000).toISOString();
const order = (patch: Record<string, unknown> = {}) => ({
    id: 'po-1', status: 'hold_active', purchase_mode: 'wallet', delivery_state: null, token: null, hold_id: 'h-1',
    receipt_id: null, amount_minor: 5000, station_id: 's-1', meter_id: 'm-1', created_at: ago(60), ...patch,
}) as any;
const held = { holdStatus: 'active', paid: false, paymentBlocked: false };

describe('classifyOrder', () => {
    it.each([
        ['R3', order(), held],
        ['R4', order({ token: 'x', status: 'delivery_pending_review' }), held],
        ['R5', order({ purchase_mode: 'remote_send', status: 'dispatching', token: 'x' }), held],
        ['R6', order({ status: 'delivered', delivery_state: 'payment_processed_delivery_unconfirmed' }), { ...held, holdStatus: 'captured' }],
        ['R7', order({ status: 'failed' }), held],
        ['R2', order({ status: 'delivery_pending_review', hold_id: null }), { holdStatus: null, paid: true, paymentBlocked: true }],
    ])('flags %s', (rule, row, money) => {
        expect(classifyOrder(row, money, now)?.ruleId).toBe(rule);
    });

    it.each([
        ['nothing was paid', order({ hold_id: null }), { holdStatus: null, paid: false, paymentBlocked: false }],
        ['the money was released', order({ status: 'failed' }), { ...held, holdStatus: 'released' }],
        ['it is still inside the wait time', order({ created_at: ago(5) }), held],
        ['delivery succeeded', order({ status: 'delivered' }), held],
    ])('stays quiet when %s', (_name, row, money) => {
        expect(classifyOrder(row, money, now)).toBeNull();
    });
});

describe('detectPaidNoToken', () => {
    beforeEach(() => {
        h.tables = { purchase_orders: [order()], wallet_holds: [{ id: 'h-1', status: 'active' }] };
    });
    const cases = () => h.tables.operations_exceptions!;

    it('opens one case and leaves a staff status alone on the next run', async () => {
        await detectPaidNoToken(now);
        expect(cases()).toHaveLength(1);
        cases()[0].status = 'escalated';
        await detectPaidNoToken(now);
        expect(cases()).toHaveLength(1);
        expect(cases()[0]).toMatchObject({ status: 'escalated', rule_id: 'R3', money_at_risk_minor: 5000 });
    });

    it('stores no token in the evidence', async () => {
        h.tables.purchase_orders![0].token = 'SECRET-TOKEN';
        await detectPaidNoToken(now);
        expect(JSON.stringify(cases())).not.toContain('SECRET-TOKEN');
    });

    it('resolves only with proof, and reopens if the problem returns', async () => {
        await detectPaidNoToken(now);
        Object.assign(h.tables.purchase_orders![0], { status: 'delivered', receipt_id: null });
        await detectPaidNoToken(now);
        expect(cases()[0].status).toBe('open');

        h.tables.purchase_orders![0].receipt_id = 'r-1';
        await detectPaidNoToken(now);
        expect(cases()[0]).toMatchObject({ status: 'resolved', proof_ref: 'receipt:r-1' });

        Object.assign(h.tables.purchase_orders![0], { status: 'hold_active', receipt_id: null });
        await detectPaidNoToken(now);
        expect(cases()[0].status).toBe('open');
        expect(h.tables.operations_exception_events).toHaveLength(2);
    });

    it('does nothing from cron until switched on', async () => {
        delete process.env.CASE_DETECTION_ENABLED;
        await expect(runCaseDetection()).resolves.toEqual({ skipped: 'disabled' });
        expect(h.tables.operations_exceptions).toBeUndefined();
    });
});
