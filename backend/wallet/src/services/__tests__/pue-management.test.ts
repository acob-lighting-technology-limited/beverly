import { describe, expect, it } from 'vitest';
import { assessRisk, buildManagementView } from '../pue-management.js';
import { assertUnitEdit } from '../pue-appliances.js';
import { reconcileCount, stockLevels } from '../pue-stock.js';

const today = '2026-12-08';
const month = (sale_id: string, due_on: string, paid_minor = 0) => ({ sale_id, due_on, amount_minor: 1000, paid_minor, status: paid_minor >= 1000 ? 'paid' : 'scheduled' });

describe('appliance management view', () => {
    const view = buildManagementView({
        today,
        staffNames: new Map([['u1', 'Ada']]),
        sales: [
            { id: 'a', status: 'active', station_id: 'OGUFA', created_by: 'u1' },
            { id: 'x', status: 'repossessed', station_id: 'OGUFA', created_by: 'u1' },
        ],
        months: [
            month('a', '2026-12-01'), month('a', '2026-11-01'), month('a', '2026-09-01'),
            month('a', '2026-10-01', 1000), month('a', '2027-01-01', 400), month('a', today), month('x', '2026-09-01'),
        ],
    });

    it('ages arrears and ignores ended plans and today’s dues', () => {
        expect(view.arrears.total).toEqual({ upTo30Minor: 1000, upTo60Minor: 1000, over60Minor: 1000, totalMinor: 3000, sales: 1 });
        expect(view.arrears.byStation).toEqual([expect.objectContaining({ name: 'OGUFA', totalMinor: 3000, sales: 1 })]);
        expect(view.arrears.byAttendant[0]).toMatchObject({ name: 'Ada', sales: 1 });
    });

    it('works out collection and expected cash, leaving a month with nothing due unrated', () => {
        expect(view.collection.find((c) => c.month === '2026-10')).toMatchObject({ dueMinor: 1000, collectedMinor: 1000, rate: 100 });
        expect(view.collection.find((c) => c.month === '2026-08')?.rate).toBeNull();
        expect(view.expected.months[0]).toEqual({ month: '2027-01', expectedMinor: 600 });
    });
});

describe('appliance customer risk', () => {
    it('says unknown when there is no history', () => {
        expect(assessRisk({ sales: [], purchases: [], today }).level).toBe('unknown');
    });
    it('is high after a repossession and low with a steady record', () => {
        expect(assessRisk({ sales: [{ status: 'repossessed', grace_days: 5, pue_appliance_instalments: [] }], purchases: [], today }).level).toBe('high');
        const purchases = ['2026-12-01', '2026-11-01', '2026-10-01'].map((created_at) => ({ created_at }));
        expect(assessRisk({ sales: [], purchases, today }).level).toBe('low');
    });
    it('does not count a backdated deposit as a late repayment', () => {
        const sales = [{ status: 'active', grace_days: 5, pue_appliance_instalments: [{ id: 'deposit', due_on: '2026-01-01', status: 'paid', paid_at: '2026-12-08T12:00:00Z' }], pue_appliance_payments: [{ reference: 'deposit', pue_appliance_payment_allocations: [{ instalment_id: 'deposit' }] }] }];
        expect(assessRisk({ sales, purchases: [], today }).level).toBe('unknown');
    });
    it('flags an overdue month on a live plan', () => {
        const sales = [{ status: 'active', grace_days: 5, pue_appliance_instalments: [{ due_on: '2026-11-20', status: 'scheduled', paid_at: null }] }];
        expect(assessRisk({ sales, purchases: [], today }).level).toBe('medium');
    });
});

describe('appliance stock', () => {
    it('flags a station below its minimum', () => {
        const levels = stockLevels([{ station_id: 'OGUFA', type_id: 't', min_qty: 2 }], [{ station_id: 'OGUFA', type_id: 't' }, { station_id: 'OTHER', type_id: 't' }]);
        expect(levels[0]).toMatchObject({ available: 1, low: true });
    });
    it('reconciles a count without regard to case', () => {
        expect(reconcileCount(['FR-1', 'FR-2'], [' fr-1', 'FR-1', 'FR-9'])).toMatchObject({ missing: ['FR-2'], unexpected: ['FR-9'], expectedCount: 2 });
    });
    it('keeps moves and inspections on their own steps', () => {
        expect(() => assertUnitEdit({ status: 'in_stock', station_id: 'A' }, { stationId: 'B' })).toThrow(/transfer/);
        expect(() => assertUnitEdit({ status: 'inspection', station_id: 'A' }, { status: 'in_stock' })).toThrow();
        expect(() => assertUnitEdit({ status: 'in_stock', station_id: null }, { stationId: 'B' })).not.toThrow();
        expect(() => assertUnitEdit({ status: 'sold', station_id: 'A' }, { stationId: 'A', status: 'sold' })).not.toThrow();
    });
});
