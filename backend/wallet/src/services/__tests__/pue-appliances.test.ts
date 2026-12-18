import { describe, expect, it, vi } from 'vitest';

const mockDb = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), storage: { from: vi.fn() } }));
vi.mock('../../db/supabase.js', () => ({ adminClient: mockDb }));

import {
    faultUpdateSchema, getApplianceSale, mapDbError, paymentSchema, recoveryUpdateSchema, requireIdempotencyKey, scheduledPaymentSchema, sellAppliance, sellSchema, withBalance,
} from '../pue-appliances.js';

const ids = { meterId: 'METER-1', termsVersion: 'pue-sale-v2', applianceId: '11111111-1111-4111-8111-111111111111', customerId: '22222222-2222-4222-8222-222222222222' };

it('opens stored sale and deposit receipts without signing an unrelated attachment', async () => {
    const saleId = '33333333-3333-4333-8333-333333333333';
    const receipt = (folder: string, key: string) => ({ idempotency_key: key, amount_minor: 100, created_at: '2026-12-01T12:00:00Z', receipt_path: `${folder}/${key}.pdf` });
    const deposit = { ...receipt(ids.applianceId, 'deposit'), idempotency_key: `deposit:${saleId}` };
    const regular = receipt(saleId, 'repayment');
    const unrelated = receipt(ids.customerId, 'unrelated');
    const data = { appliance_id: ids.applianceId, customer_id: ids.customerId, total_minor: 500, pue_appliance_payments: [deposit, regular, unrelated] };
    mockDb.from.mockReturnValue({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data }) }) }) });
    mockDb.rpc.mockReturnValue({ eq: () => ({ order: async () => ({ data: [] }) }) });
    const createSignedUrl = vi.fn(async (path: string) => ({ data: { signedUrl: `https://storage.example.test/${path}` } }));
    mockDb.storage.from.mockReturnValue({ createSignedUrl });

    const sale = await getApplianceSale(saleId);
    expect(sale.payments.map((payment) => payment.receiptUrl)).toEqual([
        `https://storage.example.test/${deposit.receipt_path}`,
        `https://storage.example.test/${regular.receipt_path}`,
        null,
    ]);
    expect(createSignedUrl).toHaveBeenCalledTimes(2);
    expect(sale.payments[0]).not.toHaveProperty('idempotency_key');
});

describe('recovery case updates', () => {
    it('requires evidence for a promised payment, scheduled visit, or resolution', () => {
        expect(recoveryUpdateSchema.safeParse({ status: 'promised' }).success).toBe(false);
        expect(recoveryUpdateSchema.safeParse({ status: 'scheduled' }).success).toBe(false);
        expect(recoveryUpdateSchema.safeParse({ status: 'resolved' }).success).toBe(false);
        expect(recoveryUpdateSchema.safeParse({ status: 'promised', promisedOn: '2027-01-10' }).success).toBe(true);
        expect(recoveryUpdateSchema.safeParse({ status: 'scheduled', visitOn: '2027-01-11' }).success).toBe(true);
        expect(recoveryUpdateSchema.safeParse({ status: 'resolved', resolution: 'Payment confirmed' }).success).toBe(true);
    });
});

describe('sellSchema', () => {
    it('rejects a transfer deposit without confirmation or evidence before accessing the database', async () => {
        const sale = { ...ids, saleType: 'instalment', totalMinor: 18_000, depositMinor: 1_000, termMonths: 19, depositOn: '2026-01-31', depositMethod: 'transfer' };
        await expect(sellAppliance(sale, 'staff')).rejects.toMatchObject({ code: 'payment_confirmation_required' });
        await expect(sellAppliance({ ...sale, depositReceived: true }, 'staff')).rejects.toMatchObject({ code: 'payment_evidence_required' });
    });
    it('requires the account meter and the current terms version', () => {
        const input = { ...ids, saleType: 'full', totalMinor: 100 };
        expect(sellSchema.safeParse({ ...input, meterId: null }).success).toBe(false);
        expect(sellSchema.safeParse({ ...input, termsVersion: undefined }).success).toBe(false);
        expect(sellSchema.safeParse({ ...input, termsVersion: 'obsolete' }).success).toBe(false);
    });
    it('takes an instalment sale with a deposit', () => {
        expect(sellSchema.parse({ ...ids, saleType: 'instalment', totalMinor: 90_000_000, depositMinor: 9_000_000, termMonths: 18, depositOn: '2027-01-01' })).toMatchObject({ depositMethod: 'cash', termMonths: 18 });
    });
    it('requires a supported term and an entered deposit between zero and the price', () => {
        const plan = { ...ids, saleType: 'instalment', totalMinor: 18_000, termMonths: 18, depositOn: '2027-01-01' };
        expect(sellSchema.safeParse({ ...plan, depositMinor: 1_000 }).success).toBe(true);
        expect(sellSchema.safeParse({ ...plan, depositMinor: 7_500 }).success).toBe(true);
        expect(sellSchema.safeParse({ ...plan, depositMinor: 0 }).success).toBe(false);
        expect(sellSchema.safeParse({ ...plan, depositMinor: 18_000 }).success).toBe(false);
        expect(sellSchema.safeParse({ ...plan, depositMinor: 1_800, termMonths: 38 }).success).toBe(false);
    });
    it('supports one to 36 repayments and requires a deposit date', () => {
        const plan = { ...ids, saleType: 'instalment', totalMinor: 18_000, depositMinor: 1_000, depositOn: '2026-01-31' };
        expect(sellSchema.safeParse({ ...plan, termMonths: 2 }).success).toBe(true);
        expect(sellSchema.safeParse({ ...plan, termMonths: 19 }).success).toBe(true);
        expect(sellSchema.safeParse({ ...plan, termMonths: 37 }).success).toBe(true);
        expect(sellSchema.safeParse({ ...plan, termMonths: 1 }).success).toBe(false);
        expect(sellSchema.safeParse({ ...plan, termMonths: 38 }).success).toBe(false);
        expect(sellSchema.safeParse({ ...plan, termMonths: 19, depositOn: undefined }).success).toBe(false);
    });
    it('refuses a deposit above the price', () => {
        expect(() => sellSchema.parse({ ...ids, saleType: 'instalment', totalMinor: 100, depositMinor: 101 })).toThrow();
    });
    it('a full sale takes the whole price or nothing', () => {
        expect(() => sellSchema.parse({ ...ids, saleType: 'full', totalMinor: 100, depositMinor: 50 })).toThrow();
        expect(() => sellSchema.parse({ ...ids, saleType: 'full', totalMinor: 100, depositMinor: 100 })).not.toThrow();
        expect(() => sellSchema.parse({ ...ids, saleType: 'full', totalMinor: 100 })).not.toThrow();
    });
    it('refuses a zero price, fractions and unknown fields', () => {
        expect(() => sellSchema.parse({ ...ids, saleType: 'full', totalMinor: 0 })).toThrow();
        expect(() => sellSchema.parse({ ...ids, saleType: 'full', totalMinor: 10.5 })).toThrow();
        expect(() => sellSchema.parse({ ...ids, saleType: 'full', totalMinor: 10, status: 'completed' })).toThrow();
    });
});

describe('scheduledPaymentSchema', () => {
    it('settles one or more selected months and accepts receipt evidence', () => {
        const month = '33333333-3333-4333-8333-333333333333';
        expect(scheduledPaymentSchema.parse({ instalmentIds: [month], method: 'transfer', reference: 'BANK-1', receiptPath: 'sale/receipt.pdf' })).toMatchObject({ instalmentIds: [month] });
        expect(() => scheduledPaymentSchema.parse({ instalmentIds: [], method: 'cash' })).toThrow();
    });
});

describe('paymentSchema', () => {
    it('accepts cash, transfer and POS only', () => {
        for (const method of ['cash', 'transfer', 'pos']) expect(() => paymentSchema.parse({ amountMinor: 5, method })).not.toThrow();
        expect(() => paymentSchema.parse({ amountMinor: 5, method: 'paystack' })).toThrow();
    });
    it('refuses zero and negative amounts', () => {
        expect(() => paymentSchema.parse({ amountMinor: 0, method: 'cash' })).toThrow();
        expect(() => paymentSchema.parse({ amountMinor: -5, method: 'cash' })).toThrow();
    });
});

describe('faultUpdateSchema', () => {
    it('resolving needs a resolution', () => {
        expect(() => faultUpdateSchema.parse({ status: 'resolved' })).toThrow();
        expect(() => faultUpdateSchema.parse({ status: 'resolved', resolution: 'Replaced the compressor' })).not.toThrow();
        expect(() => faultUpdateSchema.parse({ status: 'in_progress' })).not.toThrow();
    });
});

describe('withBalance', () => {
    it('works the balance out from recorded payments only', () => {
        const row = withBalance({ id: 's1', total_minor: 1000, pue_appliance_payments: [{ amount_minor: 300 }, { amount_minor: 200 }] });
        expect(row).toMatchObject({ paidMinor: 500, balanceMinor: 500 });
        expect('pue_appliance_payments' in row).toBe(false);
    });
    it('with no payments the whole price is owed', () => {
        expect(withBalance({ total_minor: 700 })).toMatchObject({ paidMinor: 0, balanceMinor: 700 });
    });
});

describe('mapDbError', () => {
    it('maps business rules to safe messages with the right status', () => {
        expect(mapDbError({ code: 'P0002', message: 'overpayment' })).toMatchObject({ code: 'overpayment', statusCode: 409 });
        expect(mapDbError({ code: 'P0002', message: 'appliance_not_available' })).toMatchObject({ statusCode: 409 });
        expect(mapDbError({ code: 'P0002', message: 'meter_not_on_customer' })).toMatchObject({ statusCode: 400 });
        expect(mapDbError({ code: '23505' })).toMatchObject({ code: 'duplicate', statusCode: 409 });
    });
    it('never leaks raw database text', () => {
        const error = mapDbError({ code: 'XX000', message: 'password authentication failed for user postgres' });
        expect(error.message).not.toMatch(/password|postgres/i);
        expect(error.statusCode).toBe(503);
    });
    it('says so plainly when the tables are not installed yet', () => {
        expect(mapDbError({ message: 'relation "pue_appliances" does not exist' })).toMatchObject({ code: 'appliances_unavailable' });
    });
});

describe('requireIdempotencyKey', () => {
    it('needs a header of a sensible length', () => {
        expect(requireIdempotencyKey('abcdefgh')).toBe('abcdefgh');
        expect(() => requireIdempotencyKey(undefined)).toThrow();
        expect(() => requireIdempotencyKey('short')).toThrow();
    });
});
