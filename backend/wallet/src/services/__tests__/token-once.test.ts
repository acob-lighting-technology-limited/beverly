import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
    class TokenEngineError extends Error {
        constructor(message: string, public code: string, public retryable = false) { super(message); }
    }
    return { TokenEngineError, store: new Map<string, unknown>(), generate: vi.fn() };
});

// Same contract as fn_claim / fn_complete / fn_abandon_wallet_idempotency.
vi.mock('../idempotency.js', () => ({
    claimWalletIdempotency: async (scope: string, key: string) => {
        const k = `${scope}:${key}`;
        if (!h.store.has(k)) { h.store.set(k, null); return { state: 'claimed' }; }
        return h.store.get(k) ? { state: 'replay', responsePayload: h.store.get(k) } : { state: 'pending' };
    },
    completeWalletIdempotency: async (scope: string, key: string, payload: unknown) => { h.store.set(`${scope}:${key}`, payload); },
    abandonWalletIdempotency: async (scope: string, key: string) => { if (h.store.get(`${scope}:${key}`) === null) h.store.delete(`${scope}:${key}`); },
}));
vi.mock('../token-engine.js', () => ({ TokenEngineError: h.TokenEngineError, generateCreditToken: h.generate }));

const { generateTokenOnce } = await import('../token-once.js');
const input = { reference: 'po-1' } as any;
const unknown = { code: 'token_result_unknown' };

beforeEach(() => {
    h.store.clear();
    h.generate.mockReset().mockResolvedValue({ token: 'T1' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('generateTokenOnce', () => {
    it.each([
        ['lost reply', new h.TokenEngineError('down', 'energy_transport_unavailable', true)],
        ['server error', new h.TokenEngineError('502', 'energy_5xx', true)],
        ['reply without a token', new h.TokenEngineError('empty', 'token_missing')],
        ['unreadable reply', new SyntaxError('bad json')],
    ])('never asks again after a %s', async (_name, error) => {
        h.generate.mockRejectedValueOnce(error);
        await expect(generateTokenOnce(input)).rejects.toMatchObject(unknown);
        await expect(generateTokenOnce(input)).rejects.toMatchObject(unknown);
        expect(h.generate).toHaveBeenCalledTimes(1);
    });

    it('allows a retry after an explicit refusal', async () => {
        h.generate.mockRejectedValueOnce(new h.TokenEngineError('offline', 'meter_offline', true));
        await expect(generateTokenOnce(input)).rejects.toMatchObject({ code: 'meter_offline' });
        await expect(generateTokenOnce(input)).resolves.toMatchObject({ token: 'T1' });
        expect(h.generate).toHaveBeenCalledTimes(2);
    });

    it('returns the stored token instead of asking twice, even when staff confirm', async () => {
        await generateTokenOnce(input);
        await expect(generateTokenOnce(input, { confirmedNotIssued: true })).resolves.toMatchObject({ token: 'T1' });
        expect(h.generate).toHaveBeenCalledTimes(1);
    });

    it('sends one request when two callers race', async () => {
        const results = await Promise.allSettled([generateTokenOnce(input), generateTokenOnce(input)]);
        expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
        expect(h.generate).toHaveBeenCalledTimes(1);
    });

    it('holds back orders that failed ambiguously before requests were recorded', async () => {
        const priorFailure = 'token_delivery_failed: Energy backend is temporarily unavailable';
        await expect(generateTokenOnce(input, { priorFailure })).rejects.toMatchObject(unknown);
        await expect(generateTokenOnce(input, { priorFailure })).rejects.toMatchObject(unknown);
        expect(h.generate).not.toHaveBeenCalled();
        await expect(generateTokenOnce(input, { priorFailure, confirmedNotIssued: true })).resolves.toMatchObject({ token: 'T1' });
    });
});
