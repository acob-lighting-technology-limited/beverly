/**
 * Appliance impact on electricity use: what each meter used before its appliance and what it uses after,
 * beside meters at the same station that never received one.
 *
 * Only days with real consecutive readings count. With too few of them the answer is "not enough data".
 * A change next to a comparison group is evidence, not proof, that the appliance caused it.
 *
 * Used by: routes/pue-collections.ts, worker.ts and api/reference.js (daily job).
 */
import { z } from 'zod';
import { adminClient } from '../db/supabase.js';
import { mapDbError, namedCustomer, PueApplianceError } from './pue-appliances.js';
import { readAll } from './pue-analytics.js';

export const BASELINE_DAYS = 60;
export const AFTER_DAYS = 90;
export const SETTLE_DAYS = 7;
export const MIN_DAYS = 14;
const DAY = 86_400_000;
const addDays = (date: string, count: number) => new Date(Date.parse(`${date}T00:00:00Z`) + count * DAY).toISOString().slice(0, 10);
const lagosDay = (at: number) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Lagos' }).format(new Date(at));
const round = (value: number, places = 3) => Math.round(value * 10 ** places) / 10 ** places;

/** Before: the days up to the sale. After: the latest days once the appliance has settled in. */
export function impactWindows(installedOn: string, endedOn: string | null, today: string) {
    const afterEnd = addDays(endedOn && endedOn < today ? endedOn : today, -1);
    const settled = addDays(installedOn, SETTLE_DAYS);
    const earliest = addDays(afterEnd, -(AFTER_DAYS - 1));
    return {
        before: { from: addDays(installedOn, -BASELINE_DAYS), to: addDays(installedOn, -1) },
        after: { from: settled > earliest ? settled : earliest, to: afterEnd },
    };
}

export function averageUse(rows: { kwh: number | string; value_ngn: number | string | null }[]) {
    const priced = rows.filter((r) => r.value_ngn !== null);
    return {
        days: rows.length,
        kwhPerDay: rows.length ? round(rows.reduce((s, r) => s + Number(r.kwh), 0) / rows.length) : null,
        valuePerDay: priced.length ? round(priced.reduce((s, r) => s + Number(r.value_ngn), 0) / priced.length, 2) : null,
    };
}

export interface ImpactRow {
    sale_id: string; station_id: string; meter_id: string; installed_on: string;
    baseline_days: number; baseline_kwh_per_day: number | null; baseline_value_per_day: number | null;
    after_days: number; after_kwh_per_day: number | null; after_value_per_day: number | null;
    station_baseline_kwh_per_day: number | null; station_after_kwh_per_day: number | null;
    other_appliance: boolean; computed_at?: string;
}

export function assessImpact(row: ImpactRow) {
    const n = (v: number | null) => (v === null ? null : Number(v));
    const before = n(row.baseline_kwh_per_day);
    const after = n(row.after_kwh_per_day);
    const measured = row.baseline_days >= MIN_DAYS && row.after_days >= MIN_DAYS && before !== null && after !== null;
    if (!measured) return { outcome: 'not_enough_data' as const, changeKwhPerDay: null, changePercent: null, netPercent: null, monthlyValueChangeNgn: null };
    const changePercent = before > 0 ? round(((after - before) / before) * 100, 1) : null;
    const controlBefore = n(row.station_baseline_kwh_per_day);
    const controlAfter = n(row.station_after_kwh_per_day);
    const control = controlBefore && controlAfter !== null ? ((controlAfter - controlBefore) / controlBefore) * 100 : null;
    const netPercent = changePercent !== null && control !== null ? round(changePercent - control, 1) : null;
    // Judged against the comparison group where there is one; 15% either way is treated as no real change.
    const judged = netPercent ?? changePercent;
    const outcome = judged === null ? (after > 0 ? 'increased' as const : 'unchanged' as const)
        : judged > 15 ? 'increased' as const : judged < -15 ? 'decreased' as const : 'unchanged' as const;
    const valueBefore = n(row.baseline_value_per_day);
    const valueAfter = n(row.after_value_per_day);
    return {
        outcome,
        changeKwhPerDay: round(after - before),
        changePercent,
        netPercent,
        monthlyValueChangeNgn: valueBefore !== null && valueAfter !== null ? round((valueAfter - valueBefore) * 30, 2) : null,
    };
}

export function summariseImpact(rows: (ImpactRow & { appliance: string })[]) {
    const assessed = rows.map((row) => ({ ...row, ...assessImpact(row) }));
    const group = (key: (row: (typeof assessed)[number]) => string) => {
        const map = new Map<string, (typeof assessed)>();
        for (const row of assessed) map.set(key(row), [...(map.get(key(row)) ?? []), row]);
        return [...map.entries()].map(([name, items]) => ({ name, ...totals(items) })).sort((a, b) => b.measured - a.measured);
    };
    const totals = (items: typeof assessed) => {
        const measured = items.filter((r) => r.outcome !== 'not_enough_data');
        const mean = (pick: (r: (typeof measured)[number]) => number | null) => {
            const values = measured.map(pick).filter((v): v is number => v !== null);
            return values.length ? round(values.reduce((a, b) => a + b, 0) / values.length) : null;
        };
        return {
            sales: items.length,
            measured: measured.length,
            increased: measured.filter((r) => r.outcome === 'increased').length,
            unchanged: measured.filter((r) => r.outcome === 'unchanged').length,
            decreased: measured.filter((r) => r.outcome === 'decreased').length,
            beforeKwhPerDay: mean((r) => (r.baseline_kwh_per_day === null ? null : Number(r.baseline_kwh_per_day))),
            afterKwhPerDay: mean((r) => (r.after_kwh_per_day === null ? null : Number(r.after_kwh_per_day))),
            netPercent: mean((r) => r.netPercent),
            monthlyValueChangeNgn: measured.some((r) => r.monthlyValueChangeNgn !== null)
                ? round(measured.reduce((s, r) => s + (r.monthlyValueChangeNgn ?? 0), 0), 2) : null,
        };
    };
    return { overall: totals(assessed), byAppliance: group((r) => r.appliance), byStation: group((r) => r.station_id), items: assessed };
}

type ImpactSale = { id: string; meter_id: string; station_id: string; status: string; created_at: string; ended_at: string | null; deployment_status: string; deployed_on: string | null };

/** The day use began. Null while the customer is still waiting for the appliance. */
export function startedOn(sale: { created_at: string; deployment_status: string; deployed_on: string | null }) {
    if (sale.deployment_status === 'deployed') return sale.deployed_on;
    // Older sales never recorded a delivery, so the sale date is the best known start.
    return sale.deployment_status === 'unrecorded' ? lagosDay(Date.parse(sale.created_at)) : null;
}

const dailyUse = async (station: string, meter: string, from: string, to: string) => {
    if (from > to) return [];
    const { data, error } = await adminClient.rpc('pue_meter_daily_use', { p_station: station, p_meter: meter, p_from: from, p_to: to });
    if (error) throw mapDbError(error);
    return (data ?? []) as { reading_date: string; kwh: number; value_ngn: number | null }[];
};

/** Measures one sale and stores it. A fuller earlier baseline is kept if old readings have since gone. */
async function measure(sale: ImpactSale, previous: ImpactRow | undefined, all: ImpactSale[], stationUse: (s: string, f: string, t: string) => Promise<number | null>, today: string) {
    const installedOn = startedOn(sale)!;
    const windows = impactWindows(installedOn, sale.ended_at ? lagosDay(Date.parse(sale.ended_at)) : null, today);
    const [before, after] = await Promise.all([
        dailyUse(sale.station_id, sale.meter_id, windows.before.from, windows.before.to).then(averageUse),
        dailyUse(sale.station_id, sale.meter_id, windows.after.from, windows.after.to).then(averageUse),
    ]);
    const keep = previous && previous.installed_on === installedOn && previous.baseline_days > before.days;
    const row: ImpactRow = {
        sale_id: sale.id, station_id: sale.station_id, meter_id: sale.meter_id, installed_on: installedOn,
        baseline_days: keep ? previous.baseline_days : before.days,
        baseline_kwh_per_day: keep ? previous.baseline_kwh_per_day : before.kwhPerDay,
        baseline_value_per_day: keep ? previous.baseline_value_per_day : before.valuePerDay,
        station_baseline_kwh_per_day: keep ? previous.station_baseline_kwh_per_day : await stationUse(sale.station_id, windows.before.from, windows.before.to),
        after_days: after.days, after_kwh_per_day: after.kwhPerDay, after_value_per_day: after.valuePerDay,
        station_after_kwh_per_day: windows.after.from > windows.after.to ? null : await stationUse(sale.station_id, windows.after.from, windows.after.to),
        // Another appliance on the same meter means the change cannot be put down to this one.
        other_appliance: all.some((o) => o.id !== sale.id && o.meter_id === sale.meter_id),
        computed_at: new Date().toISOString(),
    };
    const { error } = await adminClient.from('pue_appliance_impact').upsert(row, { onConflict: 'sale_id' });
    if (error) throw mapDbError(error);
}

const BATCH = 60;

/** Daily. Works through the least recently measured sales so one run stays short. */
export async function refreshApplianceImpact(today = lagosDay(Date.now())): Promise<void> {
    const [sales, stored] = await Promise.all([
        readAll<ImpactSale>((a, b) => adminClient.from('pue_appliance_sales').select('id, meter_id, station_id, status, created_at, ended_at, deployment_status, deployed_on').not('meter_id', 'is', null).not('station_id', 'is', null).order('id').range(a, b)),
        readAll<ImpactRow>((a, b) => adminClient.from('pue_appliance_impact').select('*').order('sale_id').range(a, b)),
    ]);
    const previous = new Map(stored.rows.map((r) => [r.sale_id, r]));
    const cache = new Map<string, Promise<number | null>>();
    const stationUse = (station: string, from: string, to: string) => {
        const key = `${station}|${from}|${to}`;
        if (!cache.has(key)) {
            cache.set(key, Promise.resolve(adminClient.rpc('pue_station_daily_use', { p_station: station, p_from: from, p_to: to })).then(({ data, error }) => {
                if (error) throw mapDbError(error);
                return data === null ? null : Number(data);
            }));
        }
        return cache.get(key)!;
    };
    const inUse = sales.rows.filter((sale) => startedOn(sale));
    const queue = [...inUse].sort((a, b) => (previous.get(a.id)?.computed_at ?? '').localeCompare(previous.get(b.id)?.computed_at ?? '')).slice(0, BATCH);
    for (const sale of queue) await measure(sale, previous.get(sale.id), inUse, stationUse, today);
}

type SaleNames = { pue_appliance_sales: { status: string; customers: Parameters<typeof namedCustomer>[0]; pue_appliances: { serial_number: string; pue_appliance_types: { name: string } | null } | null } | null };

export async function impactReport() {
    const stored = await readAll<ImpactRow & SaleNames>((a, b) => adminClient.from('pue_appliance_impact')
        .select('*, pue_appliance_sales(status, customers(full_name, name, customer_name), pue_appliances(serial_number, pue_appliance_types(name)))')
        .order('sale_id').range(a, b));
    const rows = stored.rows.map(({ pue_appliance_sales: sale, ...row }) => ({
        ...row,
        status: sale?.status ?? null,
        customer: namedCustomer(sale?.customers)?.full_name ?? 'Unnamed customer',
        serial: sale?.pue_appliances?.serial_number ?? '',
        appliance: sale?.pue_appliances?.pue_appliance_types?.name ?? 'Unknown',
    }));
    return { ...summariseImpact(rows), truncated: stored.truncated, rules: { baselineDays: BASELINE_DAYS, afterDays: AFTER_DAYS, settleDays: SETTLE_DAYS, minDays: MIN_DAYS } };
}

/** Day by day use around one sale, for the chart. Days without real readings are simply absent. */
export async function impactSeries(saleId: string, today = lagosDay(Date.now())) {
    z.string().uuid().parse(saleId);
    const { data, error } = await adminClient.from('pue_appliance_sales').select('meter_id, station_id, created_at, deployment_status, deployed_on').eq('id', saleId).maybeSingle();
    if (error) throw mapDbError(error);
    if (!data?.meter_id || !data.station_id) throw new PueApplianceError('meter_required', 'This sale has no meter and station to measure.', 404);
    const installedOn = startedOn(data);
    if (!installedOn) throw new PueApplianceError('not_deployed', 'The customer has not received this appliance yet.', 409);
    const from = addDays(installedOn, -BASELINE_DAYS);
    const days = await dailyUse(data.station_id, data.meter_id, from, addDays(today, -1));
    return { installedOn, from, days };
}
