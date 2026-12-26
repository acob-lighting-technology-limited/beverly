import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
    order: {} as any,
    holdStatus: 'active',
    command: null as { status: string } | null,
    store: new Map<string, unknown>(),
    generate: vi.fn(),
    capture: vi.fn(),
}));

vi.mock('../../db/supabase.js', () => ({
    adminClient: {
        from(table: string) {
            let patch: any;
            const query: any = {
                select: () => query, eq: () => query, insert: () => query,
                update: (value: any) => { patch = value; return query; },
                maybeSingle: async () => ({
                    data: table === 'purchase_orders' ? { ...h.order }
                        : table === 'wallet_holds' ? { status: h.holdStatus }
                        : table === 'oem_commands' ? h.command : null,
                    error: null,
                }),
                then(resolve: (value: unknown) => unknown) {
                    if (patch && table === 'purchase_orders') Object.assign(h.order, patch);
                    return resolve({ data: null, error: null });
                },
            };
            return query;
        },
    },
}));
vi.mock('../../services/idempotency.js', async (original) => ({
    ...(await original() as any),
    claimWalletIdempotency: async (scope: string, key: string) => {
        const k = `${scope}:${key}`;
        if (!h.store.has(k)) { h.store.set(k, null); return { state: 'claimed' }; }
        return h.store.get(k) ? { state: 'replay', responsePayload: h.store.get(k) } : { state: 'pending' };
    },
    completeWalletIdempotency: async (scope: string, key: string, payload: unknown) => { h.store.set(`${scope}:${key}`, payload); },
    abandonWalletIdempotency: async (scope: string, key: string) => { if (h.store.get(`${scope}:${key}`) === null) h.store.delete(`${scope}:${key}`); },
}));
vi.mock('../../services/token-engine.js', async (original) => ({
    ...(await original() as any),
    lookupMeter: async () => ({ meterId: 'm-1', customerId: 'c-1' }),
    generateCreditToken: h.generate,
}));
vi.mock('../../services/ledger.js', async (original) => ({ ...(await original() as any), captureHold: h.capture }));
vi.mock('../../services/audit.js', () => ({ logAction: async () => {} }));

import adminRoutes from '../admin.js';

const id = '11111111-1111-4111-8111-111111111111';

async function retry(body: Record<string, unknown> = {}) {
    const app = Fastify();
    app.decorate('requireStaff', () => async (req: any) => {
        req.actor = { userId: id, actorId: id, type: 'staff', role: 'super-admin', stationIds: ['*'] };
    });
    await app.register(adminRoutes);
    try {
        return await app.inject({ method: 'POST', url: `/purchases/${id}/retry-vend`, payload: body });
    } finally { await app.close(); }
}

beforeEach(() => {
    h.order = { id, status: 'hold_active', hold_id: 'hold-1', token: null, meter_id: 'm-1', amount_minor: 1000 };
    h.holdStatus = 'active';
    h.command = null;
    h.store.clear();
    h.generate.mockReset().mockResolvedValue({ token: 'T1' });
    h.capture.mockReset().mockResolvedValue({});
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('POST /purchases/:id/retry-vend', () => {
    it('does not mark the order delivered when the money capture fails, then reuses the token', async () => {
        h.capture.mockRejectedValueOnce(new Error('capture failed'));
        expect((await retry()).statusCode).toBe(400);
        expect(h.order).toMatchObject({ status: 'hold_active', token: 'T1' });

        expect((await retry()).statusCode).toBe(200);
        expect(h.order.status).toBe('delivered');
        expect(h.generate).toHaveBeenCalledTimes(1);
    });

    it('requests no token when the hold is gone', async () => {
        h.holdStatus = 'released';
        const response = await retry();
        expect(response.json().error).toBe('hold_unavailable');
        expect(h.generate).not.toHaveBeenCalled();
    });

    it('skips capture for a hold already captured', async () => {
        h.holdStatus = 'captured';
        expect((await retry()).statusCode).toBe(200);
        expect(h.capture).not.toHaveBeenCalled();
    });

    it.each([
        ['is dispatching', () => { h.order.status = 'dispatching'; }],
        ['already reached the meter system', () => { h.command = { status: 'unknown' }; }],
    ])('needs staff confirmation when the order %s', async (_name, arrange) => {
        arrange();
        expect((await retry()).json().error).toBe('token_result_unknown');
        expect(h.generate).not.toHaveBeenCalled();
        expect((await retry({ confirmedNoTokenIssued: true })).statusCode).toBe(200);
        expect(h.generate).toHaveBeenCalledTimes(1);
    });
});
