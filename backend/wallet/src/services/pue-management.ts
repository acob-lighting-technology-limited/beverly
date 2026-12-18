/**
 * Beverly PUE appliance management view: arrears, collection rate, expected cash, customer repayment
 * risk and the weekly manager summary.
 *
 * Worked out from recorded sales, repayment months and delivered electricity purchases only. Where a
 * record does not exist the answer is "unknown", never zero risk.
 *
 * Used by: routes/pue-appliances.ts, worker.ts, api/reference.js (weekly summary job).
 */
import { z } from 'zod';
import { adminClient } from '../db/supabase.js';
import { sendEmail } from '../adapters/resend.js';
import { genericEmail } from '../emails/templates.js';
import { isFlagEnabled } from './feature-flags.js';
import { readAll } from './pue-analytics.js';
import { mapDbError } from './pue-appliances.js';
import { listStaff, listStockLevels, staffName } from './pue-stock.js';

const DAY = 86_400_000;
export const lagosDay = (at = Date.now()) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Lagos' }).format(new Date(at));
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);
const addMonths = (month: string, count: number) => {
    const [y, m] = month.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1 + count, 1)).toISOString().slice(0, 7);
};

export interface PlanSale { id: string; status: string; station_id: string | null; created_by: string | null }
export interface PlanMonth { sale_id: string; due_on: string; amount_minor: number; paid_minor: number; status: string }

const emptyBuckets = () => ({ upTo30Minor: 0, upTo60Minor: 0, over60Minor: 0, totalMinor: 0, sales: 0 });

export function buildManagementView(input: { sales: PlanSale[]; months: PlanMonth[]; staffNames: Map<string, string>; today: string }) {
    const { today } = input;
    const sales = new Map(input.sales.map((sale) => [sale.id, sale]));
    const thisMonth = today.slice(0, 7);
    const collection = Array.from({ length: 6 }, (_, i) => ({ month: addMonths(thisMonth, i - 5), dueMinor: 0, collectedMinor: 0 }));
    const expected = [1, 2, 3].map((n) => ({ month: addMonths(thisMonth, n), expectedMinor: 0 }));
    let laterThisMonthMinor = 0;
    const total = emptyBuckets();
    const byStation = new Map<string, ReturnType<typeof emptyBuckets>>();
    const byAttendant = new Map<string, ReturnType<typeof emptyBuckets>>();
    const counted = new Set<string>();

    for (const row of input.months) {
        const sale = sales.get(row.sale_id);
        // Cancelled and repossessed plans are no longer expected to pay.
        if (!sale || !['active', 'completed'].includes(sale.status) || row.status === 'waived') continue;
        const amount = Number(row.amount_minor);
        const paid = Math.min(Number(row.paid_minor), amount);
        const owed = amount - paid;
        const month = row.due_on.slice(0, 7);
        if (row.due_on <= today) {
            const slot = collection.find((c) => c.month === month);
            if (slot) { slot.dueMinor += amount; slot.collectedMinor += paid; }
        }
        if (sale.status !== 'active' || owed <= 0) continue;
        if (row.due_on > today) {
            const slot = expected.find((e) => e.month === month);
            if (slot) slot.expectedMinor += owed;
            else if (month === thisMonth) laterThisMonthMinor += owed;
            continue;
        }
        const age = daysBetween(row.due_on, today);
        if (age < 1) continue;
        const bucket = age <= 30 ? 'upTo30Minor' : age <= 60 ? 'upTo60Minor' : 'over60Minor';
        const station = sale.station_id || 'Not recorded';
        const attendant = (sale.created_by && input.staffNames.get(sale.created_by)) || 'Not recorded';
        for (const [map, key] of [[byStation, station], [byAttendant, attendant]] as const) {
            const group = map.get(key) ?? emptyBuckets();
            group[bucket] += owed;
            group.totalMinor += owed;
            if (!counted.has(`${map === byStation ? 's' : 'a'}|${sale.id}`)) { counted.add(`${map === byStation ? 's' : 'a'}|${sale.id}`); group.sales += 1; }
            map.set(key, group);
        }
        total[bucket] += owed;
        total.totalMinor += owed;
        if (!counted.has(sale.id)) { counted.add(sale.id); total.sales += 1; }
    }

    const ranked = (map: Map<string, ReturnType<typeof emptyBuckets>>) =>
        [...map.entries()].map(([name, values]) => ({ name, ...values })).sort((a, b) => b.totalMinor - a.totalMinor);
    return {
        asOf: today,
        arrears: { total, byStation: ranked(byStation), byAttendant: ranked(byAttendant) },
        collection: collection.map((c) => ({ ...c, rate: c.dueMinor ? Math.round((c.collectedMinor / c.dueMinor) * 1000) / 10 : null })),
        expected: { laterThisMonthMinor, months: expected },
    };
}

export async function managementView(today = lagosDay()) {
    const [sales, months, staff] = await Promise.all([
        readAll<PlanSale>((a, b) => adminClient.from('pue_appliance_sales').select('id, status, station_id, created_by').in('status', ['active', 'completed']).order('id').range(a, b)),
        readAll<PlanMonth>((a, b) => adminClient.from('pue_appliance_instalments').select('sale_id, due_on, amount_minor, paid_minor, status').order('id').range(a, b)),
        listStaff(),
    ]);
    const staffNames = new Map<string, string>();
    for (const member of staff) for (const id of [member.auth_user_id, member.user_id, member.id]) if (id) staffNames.set(String(id), staffName(member));
    return { ...buildManagementView({ sales: sales.rows, months: months.rows, staffNames, today }), truncated: sales.truncated || months.truncated };
}

// ── Customer risk ───────────────────────────────────────────────────────────────────────────────
export interface RiskSale { status: string; grace_days: number | null; pue_appliance_instalments: { id?: string; due_on: string; status: string; paid_at: string | null }[]; pue_appliance_payments?: { reference: string | null; pue_appliance_payment_allocations: { instalment_id: string }[] }[] }

export function assessRisk(input: { sales: RiskSale[]; purchases: { created_at: string }[]; today: string }) {
    const { today } = input;
    let repossessed = 0; let late = 0; let paid = 0; let oldestOverdue = 0;
    for (const sale of input.sales) {
        if (sale.status === 'repossessed') repossessed += 1;
        const deposits = new Set((sale.pue_appliance_payments ?? []).filter((payment) => payment.reference === 'deposit').flatMap((payment) => payment.pue_appliance_payment_allocations.map((allocation) => allocation.instalment_id)));
        for (const month of sale.pue_appliance_instalments ?? []) {
            if (month.id && deposits.has(month.id)) continue;
            if (month.status === 'paid' && month.paid_at) {
                paid += 1;
                if (daysBetween(month.due_on, lagosDay(Date.parse(month.paid_at))) > (sale.grace_days ?? 0)) late += 1;
            } else if (month.status === 'scheduled' && sale.status === 'active') {
                oldestOverdue = Math.max(oldestOverdue, daysBetween(month.due_on, today));
            }
        }
    }
    const buyingMonths = new Set(input.purchases.map((p) => p.created_at.slice(0, 7))).size;
    const lastPurchase = input.purchases.map((p) => p.created_at.slice(0, 10)).sort().at(-1) ?? null;
    const quietDays = lastPurchase ? daysBetween(lastPurchase, today) : null;

    const reasons: string[] = [];
    let level: 'low' | 'medium' | 'high' | 'unknown' = 'unknown';
    const raise = (to: 'medium' | 'high', reason: string) => { reasons.push(reason); if (level !== 'high') level = to; };
    if (repossessed) raise('high', `${repossessed} appliance${repossessed > 1 ? 's' : ''} repossessed before.`);
    if (oldestOverdue > 30) raise('high', `A repayment is ${oldestOverdue} days overdue.`);
    else if (oldestOverdue > 0) raise('medium', `A repayment is ${oldestOverdue} days overdue.`);
    if (late >= 2) raise('medium', `${late} of ${paid} paid months were late.`);
    if (quietDays !== null && quietDays > 60) raise('medium', `No electricity purchase for ${quietDays} days.`);
    if (level === 'unknown' && (paid > 0 || buyingMonths >= 3)) {
        level = 'low';
        if (paid) reasons.push(late ? `${paid} months paid, ${late} late.` : `${paid} months paid on time.`);
    }
    if (buyingMonths) reasons.push(`Bought electricity in ${buyingMonths} month${buyingMonths > 1 ? 's' : ''} of the last six.`);
    else reasons.push('No electricity purchases recorded for this meter in the last six months.');
    if (!input.sales.length) reasons.push('No earlier appliance repayments.');
    return { level: level as 'low' | 'medium' | 'high' | 'unknown', reasons };
}

export async function customerRisk(query: unknown, today = lagosDay()) {
    const { customerId, meterId } = z.object({ customerId: z.string().uuid(), meterId: z.string().trim().min(1).max(64).optional() }).parse(query);
    const sales = await adminClient.from('pue_appliance_sales')
        .select('status, grace_days, pue_appliance_instalments(id, due_on, status, paid_at), pue_appliance_payments(reference, pue_appliance_payment_allocations(instalment_id))').eq('customer_id', customerId).limit(200);
    if (sales.error) throw mapDbError(sales.error);
    let purchaseQuery = adminClient.from('purchase_orders').select('created_at').eq('status', 'delivered')
        .gte('created_at', new Date(Date.parse(today) - 183 * DAY).toISOString()).order('created_at', { ascending: false }).limit(1000);
    purchaseQuery = meterId ? purchaseQuery.eq('meter_id', meterId) : purchaseQuery.eq('customer_id', customerId);
    const purchases = await purchaseQuery;
    if (purchases.error) throw mapDbError(purchases.error);
    return assessRisk({ sales: (sales.data ?? []) as unknown as RiskSale[], purchases: (purchases.data ?? []) as { created_at: string }[], today });
}

// ── Weekly manager summary ──────────────────────────────────────────────────────────────────────
const SUMMARY_SETTING = 'appliance_weekly_summary_enabled';
const SENT_SETTING = 'appliance_weekly_summary_sent_week';
const MANAGER_ROLES = ['super-admin', 'operations-manager'];

async function readSetting(key: string) {
    const { data, error } = await adminClient.from('pue_settings').select('value').eq('key', key).maybeSingle();
    if (error) throw mapDbError(error);
    return data?.value as unknown;
}

async function writeSetting(key: string, value: boolean | string, actorId: string | null) {
    const { error } = await adminClient.from('pue_settings').upsert({ key, value, updated_by: actorId, updated_at: new Date().toISOString() }, { onConflict: 'key' });
    if (error) throw mapDbError(error);
}

export const getSummarySettings = async () => ({ weeklySummaryEnabled: (await readSetting(SUMMARY_SETTING)) === true });

export async function updateSummarySettings(body: unknown, actorId: string) {
    const settings = z.object({ weeklySummaryEnabled: z.boolean() }).strict().parse(body);
    await writeSetting(SUMMARY_SETTING, settings.weeklySummaryEnabled, actorId);
    return settings;
}

const naira = (minor: number) => `NGN ${(minor / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 })}`;

export async function weeklySummaryLines(today = lagosDay()) {
    const [view, levels, faults, inspections] = await Promise.all([
        managementView(today),
        listStockLevels(),
        adminClient.from('pue_appliance_faults').select('id', { count: 'exact', head: true }).neq('status', 'resolved').lt('due_at', new Date().toISOString()),
        adminClient.from('pue_appliances').select('id', { count: 'exact', head: true }).eq('status', 'inspection'),
    ]);
    if (faults.error) throw mapDbError(faults.error);
    if (inspections.error) throw mapDbError(inspections.error);
    const { total } = view.arrears;
    const month = view.collection.at(-1)!;
    const low = levels.filter((level) => level.low);
    return [
        `Appliance summary as of ${today}.`,
        `Arrears: ${naira(total.totalMinor)} across ${total.sales} sales (1-30 days ${naira(total.upTo30Minor)}, 31-60 days ${naira(total.upTo60Minor)}, over 60 days ${naira(total.over60Minor)}).`,
        month.rate === null ? 'Nothing has fallen due yet this month.' : `Collected this month: ${naira(month.collectedMinor)} of ${naira(month.dueMinor)} due (${month.rate}%).`,
        `Expected: ${view.expected.months.map((m) => `${m.month} ${naira(m.expectedMinor)}`).join(', ')}.`,
        low.length ? `Low stock: ${low.map((l) => `${l.stationId} ${l.typeName ?? 'appliance'} ${l.available}/${l.minQty}`).join(', ')}.` : 'No stock minimum is breached.',
        `Faults past their deadline: ${faults.count ?? 0}. Returns awaiting inspection: ${inspections.count ?? 0}.`,
    ];
}

/** Runs weekly. Sends once per day it is invoked, and only when a super admin has switched it on. */
export async function sendApplianceWeeklySummary(today = lagosDay()): Promise<void> {
    if (!(await getSummarySettings()).weeklySummaryEnabled) return;
    if (!(await isFlagEnabled('notifications.email'))) return;
    if ((await readSetting(SENT_SETTING)) === today) return;
    const recipients = (await listStaff()).filter((m) => m.email && MANAGER_ROLES.includes(String(m.role_key)));
    if (!recipients.length) return;
    const body = (await weeklySummaryLines(today)).join('\n\n');
    for (const manager of recipients) {
        const { html, text } = genericEmail({ fullName: staffName(manager), title: 'Appliance weekly summary', body });
        await sendEmail({ to: manager.email!, subject: 'Beverly appliance weekly summary', html, text, tag: 'appliance_weekly_summary' });
    }
    await writeSetting(SENT_SETTING, today, null);
}
