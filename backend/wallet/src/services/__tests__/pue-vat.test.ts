import { describe, expect, it, vi } from 'vitest';

vi.mock('../../db/supabase.js', () => ({ adminClient: {} }));

import { addVat, assertVatTotal, vatInside, vatSettingsSchema } from '../pue-vat.js';

const on = { enabled: true, rateBasisPoints: 750 };

describe('PUE VAT arithmetic', () => {
    it('adds VAT on top and takes it back out to the same kobo', () => {
        for (const price of [1, 99, 130_000, 10_000_000, 90_000_001, 987_654_321]) {
            const total = addVat(price, 750);
            expect(vatInside(total, 750)).toBe(total - price);
        }
    });
    it('takes VAT from inside an inclusive price', () => {
        expect(vatInside(10_750_000, 750)).toBe(750_000);
        expect(vatInside(10_750_000, 0)).toBe(0);
    });
});

describe('selling an item with VAT added on top', () => {
    it('accepts a total that is the price plus VAT', () => {
        expect(() => assertVatTotal('exclusive', on, 10_750_000, 10_000_000)).not.toThrow();
    });
    it('refuses a total that left VAT out, or no price before VAT', () => {
        expect(() => assertVatTotal('exclusive', on, 10_000_000, 10_000_000)).toThrow(/VAT has changed/);
        expect(() => assertVatTotal('exclusive', on, 10_750_000, undefined)).toThrow(/VAT has changed/);
    });
    it('checks nothing for inclusive items or while VAT is off', () => {
        expect(() => assertVatTotal('inclusive', on, 5000, undefined)).not.toThrow();
        expect(() => assertVatTotal('exclusive', { enabled: false, rateBasisPoints: 750 }, 5000, undefined)).not.toThrow();
    });
});

describe('VAT settings', () => {
    it('will not turn VAT on without a rate, or take a rate above 100%', () => {
        expect(vatSettingsSchema.safeParse({ enabled: true, rateBasisPoints: 0 }).success).toBe(false);
        expect(vatSettingsSchema.safeParse({ enabled: false, rateBasisPoints: 20_000 }).success).toBe(false);
        expect(vatSettingsSchema.safeParse(on).success).toBe(true);
    });
});

describe('VAT in the revenue report', () => {
    it('gives each payment its share of the sale VAT', async () => {
        const { buildRevenue } = await import('../pue-revenue.js');
        const report = buildRevenue({
            sales: [{ id: 's1', status: 'active', total_minor: 10_750, vat_minor: 750, station_id: null, created_at: '2026-12-01T09:00:00Z', appliance: 'Freezer', serial: 'A1', customer: 'Ada' }],
            payments: [{ id: 'p1', sale_id: 's1', amount_minor: 4300, method: 'cash', reference: 'R1', receipt_path: null, created_at: '2026-12-02T09:00:00Z' }],
            months: [], swaps: [], from: '2026-12-01', to: '2026-12-31', today: '2026-12-10',
        });
        expect(report.period.vatMinor).toBe(300);
    });
});
