/**
 * PUE revenue tracking: every naira from contract to cash for appliances (sold, collected, still owed,
 * overdue, lost) with swap takings alongside. Worked out from recorded sales and append-only payments.
 *
 * Used by: routes/pue-collections.ts.
 */
import { z } from 'zod';
import { adminClient } from '../db/supabase.js';
import { readAll } from './pue-analytics.js';
import { namedCustomer } from './pue-appliances.js';

export interface RevenueSale { vat_minor?: number; id: string; status: string; total_minor: number; station_id: string | null; created_at: string; appliance: string; serial: string; customer: string }
export interface RevenuePayment { id: string; sale_id: string; amount_minor: number; method: string; reference: string | null; receipt_path: string | null; created_at: string; paid_on?: string | null }
export interface RevenueMonth { sale_id: string; due_on: string; amount_minor: number; paid_minor: number; status: string }
export interface SwapMoney { kind: string; amount_minor: number; created_at: string }

const lagosDay = (iso: string) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Lagos' }).format(new Date(iso));

export function buildRevenue(input: { sales: RevenueSale[]; payments: RevenuePayment[]; months: RevenueMonth[]; swaps: SwapMoney[]; from: string; to: string; today: string }) {
    const { from, to, today } = input;
    const inRange = (day: string) => day >= from && day <= to;
    const sales = new Map(input.sales.map((s) => [s.id, s]));
    const paid = new Map<string, number>();
    for (const p of input.payments) paid.set(p.sale_id, (paid.get(p.sale_id) ?? 0) + Number(p.amount_minor));

    const position = { contractedMinor: 0, collectedMinor: 0, outstandingMinor: 0, overdueMinor: 0, lostMinor: 0 };
    const groups = { station: new Map<string, Totals>(), appliance: new Map<string, Totals>() };
    const monthly = new Map<string, { month: string; contractedMinor: number; collectedMinor: number; swapMinor: number }>();
    const monthOf = (day: string) => {
        const month = day.slice(0, 7);
        const row = monthly.get(month) ?? { month, contractedMinor: 0, collectedMinor: 0, swapMinor: 0 };
        monthly.set(month, row);
        return row;
    };
    const group = (map: Map<string, Totals>, name: string) => {
        const row = map.get(name) ?? { contractedMinor: 0, collectedMinor: 0, outstandingMinor: 0 };
        map.set(name, row);
        return row;
    };

    // Position is the whole book to date; period figures only count what happened between the two dates.
    for (const sale of input.sales) {
        const total = Number(sale.total_minor);
        const received = paid.get(sale.id) ?? 0;
        const ended = sale.status === 'cancelled' || sale.status === 'repossessed';
        const owed = Math.max(0, total - received);
        position.contractedMinor += total;
        position.collectedMinor += received;
        position[ended ? 'lostMinor' : 'outstandingMinor'] += owed;
        const day = lagosDay(sale.created_at);
        for (const [map, name] of [[groups.station, sale.station_id || 'Not recorded'], [groups.appliance, sale.appliance]] as const) {
            const row = group(map, name);
            if (inRange(day)) row.contractedMinor += total;
            if (!ended) row.outstandingMinor += owed;
        }
        if (inRange(day)) monthOf(day).contractedMinor += total;
    }
    for (const row of input.months) {
        if (row.status === 'scheduled' && row.due_on < today && sales.get(row.sale_id)?.status === 'active') {
            position.overdueMinor += Number(row.amount_minor) - Number(row.paid_minor);
        }
    }

    const methods = new Map<string, { method: string; count: number; amountMinor: number }>();
    const ledger = [];
    let periodCollectedMinor = 0;
    let periodVatMinor = 0;
    let unevidencedCount = 0;
    for (const payment of input.payments) {
        const day = payment.paid_on ?? lagosDay(payment.created_at);
        if (!inRange(day)) continue;
        const sale = sales.get(payment.sale_id);
        const amount = Number(payment.amount_minor);
        periodCollectedMinor += amount;
        // Each payment carries its share of the sale's VAT.
        const vatShare = sale && Number(sale.total_minor) > 0 ? Math.round((amount * Number(sale.vat_minor ?? 0)) / Number(sale.total_minor)) : 0;
        periodVatMinor += vatShare;
        monthOf(day).collectedMinor += amount;
        const method = methods.get(payment.method) ?? { method: payment.method, count: 0, amountMinor: 0 };
        method.count += 1;
        method.amountMinor += amount;
        methods.set(payment.method, method);
        group(groups.station, sale?.station_id || 'Not recorded').collectedMinor += amount;
        group(groups.appliance, sale?.appliance ?? 'Unknown').collectedMinor += amount;
        // Hand-recorded money with neither a reference nor a receipt cannot be checked later.
        const unevidenced = payment.method !== 'paystack' && !payment.reference && !payment.receipt_path;
        if (unevidenced) unevidencedCount += 1;
        ledger.push({ id: payment.id, date: day, customer: sale?.customer ?? 'Unknown', serial: sale?.serial ?? '', appliance: sale?.appliance ?? 'Unknown', station: sale?.station_id ?? '', method: payment.method, reference: payment.reference, amountMinor: amount, vatMinor: vatShare, unevidenced });
    }

    let swapMinor = 0;
    for (const swap of input.swaps) {
        const day = lagosDay(swap.created_at);
        if (!inRange(day)) continue;
        const amount = (swap.kind === 'refund' ? -1 : 1) * Number(swap.amount_minor);
        swapMinor += amount;
        monthOf(day).swapMinor += amount;
    }

    const ranked = (map: Map<string, Totals>) => [...map.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.collectedMinor - a.collectedMinor);
    return {
        from, to, position,
        period: { collectedMinor: periodCollectedMinor, vatMinor: periodVatMinor, swapMinor, unevidencedCount },
        monthly: [...monthly.values()].sort((a, b) => a.month.localeCompare(b.month)),
        byMethod: [...methods.values()].sort((a, b) => b.amountMinor - a.amountMinor),
        byStation: ranked(groups.station),
        byAppliance: ranked(groups.appliance),
        ledger: ledger.sort((a, b) => b.date.localeCompare(a.date)),
    };
}
type Totals = { contractedMinor: number; collectedMinor: number; outstandingMinor: number };

export async function revenueReport(query: unknown, today = lagosDay(new Date().toISOString())) {
    const { from, to } = z.object({
        from: z.iso.date().default(`${Number(today.slice(0, 4)) - 1}${today.slice(4, 7)}-01`),
        to: z.iso.date().default(today),
    }).parse(query);
    type SaleSelect = Omit<RevenueSale, 'appliance' | 'serial' | 'customer'> & { customers: Parameters<typeof namedCustomer>[0]; pue_appliances: { serial_number: string; pue_appliance_types: { name: string } | null } | null };
    const [sales, payments, months, swaps] = await Promise.all([
        readAll<SaleSelect>((a, b) => adminClient.from('pue_appliance_sales').select('id, status, total_minor, vat_minor, station_id, created_at, customers(full_name, name, customer_name), pue_appliances(serial_number, pue_appliance_types(name))').order('id').range(a, b)),
        readAll<RevenuePayment>((a, b) => adminClient.from('pue_appliance_payments').select('id, sale_id, amount_minor, method, reference, receipt_path, created_at, paid_on').order('id').range(a, b)),
        readAll<RevenueMonth>((a, b) => adminClient.from('pue_appliance_instalments').select('sale_id, due_on, amount_minor, paid_minor, status').order('id').range(a, b)),
        readAll<SwapMoney>((a, b) => adminClient.from('pue_swap_payments').select('kind, amount_minor, created_at').order('created_at').range(a, b)),
    ]);
    const rows = sales.rows.map((s) => ({
        ...s,
        appliance: s.pue_appliances?.pue_appliance_types?.name ?? 'Unknown',
        serial: s.pue_appliances?.serial_number ?? '',
        customer: namedCustomer(s.customers)?.full_name ?? 'Unnamed customer',
    }));
    return {
        ...buildRevenue({ sales: rows, payments: payments.rows, months: months.rows, swaps: swaps.rows, from, to, today }),
        truncated: sales.truncated || payments.truncated || months.truncated || swaps.truncated,
    };
}
