import Fastify from 'fastify';
import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ release: vi.fn(), fulfil: vi.fn(), log: vi.fn() }));

vi.mock('../../db/supabase.js', () => ({
    adminClient: {
        from() {
            const query: any = {
                select: () => query, eq: () => query,
                maybeSingle: async () => ({ data: { id: 'p', gateway_reference: 'ref', status: 'requires_review', metadata: { purchase_order_id: 'po-1' } }, error: null }),
            };
            return query;
        },
    },
}));
vi.mock('../../services/token-once.js', () => ({ releaseTokenRequest: h.release }));
vi.mock('../../services/payment-webhooks.js', () => ({ processPaystackChargeSuccess: h.fulfil }));
vi.mock('../../services/audit.js', () => ({ logAction: h.log }));

import routes from '../admin-payment-recovery.js';

async function retry(payload: Record<string, unknown>) {
    const app = Fastify();
    app.addHook('preHandler', async (req: any) => { req.actor = { userId: 'staff-1' }; });
    await app.register(routes);
    try {
        return await app.inject({
            method: 'POST', url: '/payments/11111111-1111-4111-8111-111111111111/retry-fulfillment',
            headers: { 'idempotency-key': 'retry-key-0001' }, payload,
        });
    } finally { await app.close(); }
}

beforeEach(() => {
    h.release.mockReset().mockResolvedValue(undefined);
    h.fulfil.mockReset().mockResolvedValue({ status: 'fulfilled' });
    h.log.mockReset().mockResolvedValue(undefined);
});

it('keeps the token request locked without staff confirmation', async () => {
    expect((await retry({})).statusCode).toBe(200);
    expect(h.release).not.toHaveBeenCalled();
});

it('unlocks and audits before retrying once staff confirm', async () => {
    expect((await retry({ confirmedNoTokenIssued: true })).statusCode).toBe(200);
    expect(h.release).toHaveBeenCalledWith('po-1');
    expect(h.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'vending.token_request.released', actorUserId: 'staff-1' }));
    expect(h.release.mock.invocationCallOrder[0]).toBeLessThan(h.fulfil.mock.invocationCallOrder[0]!);
});
