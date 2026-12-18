import { describe, expect, it } from 'vitest';
import { laterStage, planStage, promiseBroken } from '../pue-escalation.js';
import { assessImpact, averageUse, impactWindows, type ImpactRow } from '../pue-impact.js';
import { buildRevenue } from '../pue-revenue.js';

const settings = { reminderDays: 3, callDays: 7, visitDays: 7 };

describe('appliance escalation', () => {
    const stage = (today: string) => planStage('2026-12-01', 5, today, settings)?.stage ?? null;
    it('moves through each stage for its set number of days', () => {
        expect([stage('2026-12-06'), stage('2026-12-07'), stage('2026-12-09'), stage('2026-12-10'), stage('2026-12-17'), stage('2026-12-24')])
            .toEqual([null, 'reminder', 'reminder', 'call', 'visit', 'disconnect_approval']);
        expect(planStage('2026-12-01', 5, '2026-12-07', settings)?.dueOn).toBe('2026-12-10');
    });
    it('never steps back', () => { expect(laterStage('visit', 'reminder')).toBe('visit'); });
    it('breaks a promise only after its date, with the debt unpaid', () => {
        expect(promiseBroken('2026-12-05', '2026-12-01', '2026-12-05')).toBe(false);
        expect(promiseBroken('2026-12-05', '2026-12-01', '2026-12-06')).toBe(true);
        expect(promiseBroken('2026-12-05', null, '2026-12-06')).toBe(false);
        expect(promiseBroken('2026-12-05', '2026-12-20', '2026-12-25')).toBe(false);
    });
});

describe('appliance impact', () => {
    const row: ImpactRow = {
        sale_id: 's', station_id: 'A', meter_id: 'm', installed_on: '2026-06-01', other_appliance: false,
        baseline_days: 30, baseline_kwh_per_day: 1, baseline_value_per_day: 100,
        after_days: 30, after_kwh_per_day: 2, after_value_per_day: 200,
        station_baseline_kwh_per_day: 1, station_after_kwh_per_day: 1.1,
    };
    it('compares the change with meters that got no appliance', () => {
        expect(assessImpact(row)).toMatchObject({ outcome: 'increased', changePercent: 100, netPercent: 90, monthlyValueChangeNgn: 3000 });
    });
    it('gives no verdict on too few days', () => {
        expect(assessImpact({ ...row, after_days: 5 })).toMatchObject({ outcome: 'not_enough_data', changePercent: null });
        expect(averageUse([])).toEqual({ days: 0, kwhPerDay: null, valuePerDay: null });
    });
    it('leaves out the settling week', () => {
        expect(impactWindows('2026-12-01', null, '2026-12-31')).toEqual({ before: { from: '2026-10-02', to: '2026-11-30' }, after: { from: '2026-12-08', to: '2026-12-30' } });
    });
});

describe('appliance revenue', () => {
    it('splits the book into collected, owed, overdue and lost', () => {
        const sale = (id: string, status: string) => ({ id, status, total_minor: 1000, station_id: 'A', created_at: '2026-11-01T10:00:00Z', appliance: 'Fridge', serial: id, customer: 'C' });
        const report = buildRevenue({
            sales: [sale('a', 'active'), sale('x', 'repossessed')],
            payments: [{ id: 'p', sale_id: 'a', amount_minor: 400, method: 'cash', reference: null, receipt_path: null, created_at: '2026-11-02T10:00:00Z' }],
            months: [{ sale_id: 'a', due_on: '2026-12-01', amount_minor: 300, paid_minor: 0, status: 'scheduled' }],
            swaps: [{ kind: 'payment', amount_minor: 50, created_at: '2026-11-03T10:00:00Z' }, { kind: 'refund', amount_minor: 20, created_at: '2026-11-03T11:00:00Z' }],
            from: '2026-01-01', to: '2026-12-08', today: '2026-12-08',
        });
        expect(report.position).toEqual({ contractedMinor: 2000, collectedMinor: 400, outstandingMinor: 600, overdueMinor: 300, lostMinor: 1000 });
        expect(report.period).toEqual({ collectedMinor: 400, vatMinor: 0, swapMinor: 30, unevidencedCount: 1 });
    });
});


describe('backdated deposit revenue', () => {
    it('reports the selected payment date instead of the recording date', () => {
        const report = buildRevenue({ sales: [{ id: 's', status: 'active', total_minor: 1000, station_id: 'A', created_at: '2026-12-01T12:00:00Z', appliance: 'Unit', serial: '1', customer: 'Customer' }], payments: [{ id: 'p', sale_id: 's', amount_minor: 100, method: 'cash', reference: 'deposit', receipt_path: null, created_at: '2026-12-01T12:00:00Z', paid_on: '2026-11-15' }], months: [], swaps: [], from: '2026-11-01', to: '2026-11-30', today: '2026-12-01' });
        expect(report.period.collectedMinor).toBe(100);
        expect(report.ledger[0].date).toBe('2026-11-15');
    });
});
