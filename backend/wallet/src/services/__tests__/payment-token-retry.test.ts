import { expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
    const order: any = { id: 'po-1', customer_id: 'c-1', meter_id: 'm-1', amount_minor: 1000, status: 'created', token: null };
    const payment: any = {};
    const generate = vi.fn();
    const store = new Map<string, unknown>();
    const table = (name: string) => {
        let patch: any;
        const query: any = {
            select: () => query, eq: () => query, in: () => query,
            update: (value: any) => { patch = value; return query; },
            maybeSingle: async () => ({ data: name === 'purchase_orders' ? { ...order } : null, error: null }),
            then: (resolve: (value: unknown) => unknown) => {
                if (patch) Object.entries(patch).forEach(([k, v]) => { if (v !== undefined) (name === 'purchase_orders' ? order : payment)[k] = v; });
                return resolve({ data: null, error: null });
            },
        };
        return query;
    };
    return { order, payment, generate, store, db: { from: table, rpc: async () => ({ data: true, error: null }) } };
});

vi.mock('../../db/supabase.js', () => ({ adminClient: h.db }));
vi.mock('../idempotency.js', () => ({
    claimWalletIdempotency: async (_scope: string, key: string) => {
        if (!h.store.has(key)) { h.store.set(key, null); return { state: 'claimed' }; }
        return { state: 'pending' };
    },
    completeWalletIdempotency: async () => {},
    abandonWalletIdempotency: async (_scope: string, key: string) => { h.store.delete(key); },
}));
vi.mock('../audit.js', () => ({ logAction: async () => {} }));
vi.mock('../ledger.js', () => ({ postEntry: async () => {} }));
vi.mock('../wallets.js', () => ({ findWalletByOwner: async () => null, assertWalletCanTransact: () => {} }));
vi.mock('../notifications.js', () => ({ notifyPaymentFailed: async () => {}, notifyTokenPurchased: async () => {}, notifyWalletFunded: async () => {} }));
vi.mock('../vendor-notifications.js', () => ({ notifyVendor: async () => {} }));
vi.mock('../customer-purchase.js', () => ({ sendTokenSmsToCustomer: async () => {}, declaredMeterType: async () => null, effectiveThreePhase: () => false }));
vi.mock('../vending.js', () => ({ createReceipt: async () => ({ id: 'r-1' }) }));
vi.mock('../token-engine.js', () => ({
    TokenEngineError: class extends Error { constructor(message: string, public code: string) { super(message); } },
    lookupMeter: async () => ({ meterId: 'm-1', customerId: 'c-1' }),
    generateCreditToken: h.generate,
}));

it('asks for one token when the reply is lost and the payment is fulfilled again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    h.generate.mockRejectedValue(new Error('reply lost'));
    const { fulfillSuccessfulPaystackTransaction } = await import('../payment-transactions.js');
    const tx = { id: 't-1', purpose: 'token_purchase', actor_type: 'customer', actor_id: 'c-1', amount_minor: 1000, gateway_reference: 'ref', status: 'pending', metadata: { purchase_order_id: 'po-1' } };
    const verified: any = { status: 'success', reference: 'ref', currency: 'NGN', amount: 1000, requestedAmount: 1000, fees: 0 };

    for (const source of ['webhook', 'scheduler'] as const) {
        const result = await fulfillSuccessfulPaystackTransaction({ tx, verified, source });
        expect(result).toEqual({ status: 'blocked', reason: 'token_result_unknown' });
    }
    expect(h.generate).toHaveBeenCalledTimes(1);
    expect(h.payment.fulfillment_next_retry_at).toBeNull();
    expect(h.order).toMatchObject({ status: 'delivery_pending_review', delivery_state: 'token_result_unknown_needs_review' });
});
