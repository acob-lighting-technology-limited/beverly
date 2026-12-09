/**
 * Appliance collections escalation: reminder, call task, field visit, disconnect approval, with a set
 * number of days at each step, and reopening a case when a promised payment date passes unpaid.
 *
 * One live case per sale, driven by its oldest overdue month. A stage only moves forward. Nothing here
 * switches a meter: approving a disconnect only raises a request for the meter provider.
 *
 * Used by: services/pue-appliance-overdue.ts (daily), routes/pue-collections.ts.
 */
import { z } from 'zod';
import { adminClient } from '../db/supabase.js';
import { mapDbError, namedCustomer, PueApplianceError } from './pue-appliances.js';
import { readAll } from './pue-analytics.js';
import { listTechnicians } from './pue-stock.js';

export const STAGES = ['reminder', 'call', 'visit', 'disconnect_approval'] as const;
export type Stage = (typeof STAGES)[number];
export type StageDays = { reminderDays: number; callDays: number; visitDays: number };

const DAY = 86_400_000;
const SETTING = 'appliance_escalation_days';
const DEFAULTS: StageDays = { reminderDays: 3, callDays: 7, visitDays: 7 };
const OPEN = ['open', 'contacted', 'promised', 'scheduled'];
const days = z.number().int().min(1).max(90);
export const stageDaysSchema = z.object({ reminderDays: days, callDays: days, visitDays: days }).strict();

const addDays = (date: string, count: number) => new Date(Date.parse(`${date}T00:00:00Z`) + count * DAY).toISOString().slice(0, 10);

/** Stage for a plan whose oldest unpaid month fell due on `oldestDue`; null while still within grace. */
export function planStage(oldestDue: string, graceDays: number, today: string, settings: StageDays) {
    const start = addDays(oldestDue, graceDays + 1);
    if (today < start) return null;
    const ends = [settings.reminderDays, settings.reminderDays + settings.callDays, settings.reminderDays + settings.callDays + settings.visitDays];
    const index = ends.findIndex((end) => today < addDays(start, end));
    const stage = STAGES[index === -1 ? 3 : index];
    return { stage, dueOn: index === -1 ? null : addDays(start, ends[index]) };
}

export const laterStage = (a: Stage | null, b: Stage): Stage => (a && STAGES.indexOf(a) > STAGES.indexOf(b) ? a : b);

/** A promise is broken once its date has passed and a month due by that date is still unpaid. */
export const promiseBroken = (promisedOn: string | null, oldestUnpaidDue: string | null, today: string) =>
    Boolean(promisedOn && oldestUnpaidDue && promisedOn < today && oldestUnpaidDue <= promisedOn);

export async function getStageDays(): Promise<StageDays> {
    const { data, error } = await adminClient.from('pue_settings').select('value').eq('key', SETTING).maybeSingle();
    if (error) throw mapDbError(error);
    const parsed = stageDaysSchema.safeParse(data?.value);
    return parsed.success ? parsed.data : DEFAULTS;
}

export async function updateStageDays(body: unknown, actorId: string) {
    const value = stageDaysSchema.parse(body);
    const { error } = await adminClient.from('pue_settings').upsert({ key: SETTING, value, updated_by: actorId, updated_at: new Date().toISOString() }, { onConflict: 'key' });
    if (error) throw mapDbError(error);
    return value;
}

type UnpaidRow = { sale_id: string; due_on: string; amount_minor: number; paid_minor: number; pue_appliance_sales: { grace_days: number | null; status: string } };
type CaseRow = { id: string; sale_id: string; status: string; stage: Stage | null; reason: string; promised_on: string | null; broken_promises: number };

const unpaidMonths = (today: string) => readAll<UnpaidRow>((a, b) => adminClient.from('pue_appliance_instalments')
    .select('sale_id, due_on, amount_minor, paid_minor, pue_appliance_sales!inner(grace_days, status)')
    .eq('status', 'scheduled').lt('due_on', today).eq('pue_appliance_sales.status', 'active')
    .order('due_on').order('id').range(a, b));

/** Daily and safe to repeat: opens, advances, reopens and closes escalation cases. */
export async function runEscalation(today: string) {
    const settings = await getStageDays();
    const [unpaid, cases] = await Promise.all([
        unpaidMonths(today),
        readAll<CaseRow>((a, b) => adminClient.from('pue_appliance_recovery_cases')
            .select('id, sale_id, status, stage, reason, promised_on, broken_promises')
            .eq('case_type', 'overdue').in('status', OPEN).order('id').range(a, b)),
    ]);
    // Closing cases on a partial read would treat unread debts as paid.
    if (unpaid.truncated || cases.truncated) throw new Error('Too many records to escalate safely in one run.');

    const oldest = new Map<string, UnpaidRow>();
    for (const row of unpaid.rows) if (!oldest.has(row.sale_id)) oldest.set(row.sale_id, row);
    const result = { opened: 0, advanced: 0, broken: 0, closed: 0 };
    const change = async (id: string, patch: Record<string, unknown>) => {
        const { error } = await adminClient.from('pue_appliance_recovery_cases').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id);
        if (error) throw mapDbError(error);
    };
    const close = async (id: string, resolution: string) => {
        await change(id, { status: 'resolved', resolution, resolved_at: new Date().toISOString() });
        result.closed += 1;
    };

    const live = new Map<string, CaseRow>();
    for (const item of cases.rows) {
        const due = oldest.get(item.sale_id)?.due_on ?? null;
        if (!due) { await close(item.id, 'No overdue repayment remains on this sale.'); continue; }
        if (item.status === 'promised' && promiseBroken(item.promised_on, due, today)) {
            await change(item.id, { status: 'open', broken_promises: item.broken_promises + 1, last_broken_on: today });
            result.broken += 1;
        }
        if (item.stage) live.set(item.sale_id, item);
    }

    for (const [saleId, row] of oldest) {
        const planned = planStage(row.due_on, row.pue_appliance_sales.grace_days ?? 0, today, settings);
        if (!planned) continue;
        const current = live.get(saleId);
        if (!current) {
            const { error } = await adminClient.from('pue_appliance_recovery_cases').insert({
                sale_id: saleId, case_type: 'overdue', status: 'open', reason: `Repayment due ${row.due_on} is unpaid.`,
                stage: planned.stage, stage_entered_on: today, stage_due_on: planned.dueOn,
            });
            if (error && error.code !== '23505') throw mapDbError(error);
            if (!error) result.opened += 1;
        } else if (laterStage(current.stage, planned.stage) !== current.stage) {
            await change(current.id, { stage: planned.stage, stage_entered_on: today, stage_due_on: planned.dueOn });
            result.advanced += 1;
        }
        // Older one-case-per-month records are folded into the single escalation case.
        for (const item of cases.rows) {
            if (item.sale_id === saleId && !item.stage && item.status === 'open' && item.reason.startsWith('instalment:')) {
                await close(item.id, 'Merged into the escalation case for this sale.');
            }
        }
    }
    return result;
}

export async function listEscalations(today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Lagos' }).format(new Date())) {
    const [cases, unpaid] = await Promise.all([
        adminClient.from('pue_appliance_recovery_cases')
            .select('*, pue_appliance_sales(station_id, meter_id, contact_phone, customers(full_name, name, customer_name, phone), pue_appliances(serial_number))')
            .not('stage', 'is', null).in('status', OPEN).order('stage_entered_on').limit(500),
        unpaidMonths(today),
    ]);
    if (cases.error) throw mapDbError(cases.error);
    const owed = new Map<string, number>();
    for (const row of unpaid.rows) owed.set(row.sale_id, (owed.get(row.sale_id) ?? 0) + Number(row.amount_minor) - Number(row.paid_minor));
    return (cases.data ?? []).map((item) => ({
        ...item,
        pue_appliance_sales: item.pue_appliance_sales && { ...item.pue_appliance_sales, customers: namedCustomer(item.pue_appliance_sales.customers) },
        overdueMinor: owed.get(item.sale_id) ?? 0,
    }));
}

export const escalationUpdateSchema = z.object({
    status: z.enum(['open', 'contacted', 'promised', 'scheduled']),
    assignedTo: z.string().max(64).nullable().optional(),
    promisedOn: z.iso.date().nullable().optional(),
    visitOn: z.iso.date().nullable().optional(),
}).strict()
    .refine((v) => v.status !== 'promised' || Boolean(v.promisedOn), { message: 'Choose the promised payment date.', path: ['promisedOn'] })
    .refine((v) => v.status !== 'scheduled' || Boolean(v.visitOn), { message: 'Choose the visit date.', path: ['visitOn'] });

async function liveCase(id: string) {
    z.string().uuid().parse(id);
    const { data, error } = await adminClient.from('pue_appliance_recovery_cases')
        .select('id, sale_id, stage, status, disconnect_decision, pue_appliance_sales(meter_id, deployment_status)').eq('id', id).in('status', OPEN).maybeSingle();
    if (error) throw mapDbError(error);
    if (!data?.stage) throw new PueApplianceError('not_found', 'That escalation case is no longer open.', 404);
    return data;
}

export async function updateEscalation(id: string, body: unknown) {
    const input = escalationUpdateSchema.parse(body);
    await liveCase(id);
    const patch: Record<string, unknown> = { status: input.status, promised_on: input.promisedOn ?? null, visit_on: input.visitOn ?? null, updated_at: new Date().toISOString() };
    if (input.assignedTo !== undefined) {
        const person = input.assignedTo ? (await listTechnicians()).find((t) => t.id === input.assignedTo) : null;
        if (input.assignedTo && !person) throw new PueApplianceError('unknown_staff', 'Choose a staff member to assign.', 400);
        patch.assigned_to = input.assignedTo;
        patch.assigned_name = person?.name ?? null;
    }
    const { data, error } = await adminClient.from('pue_appliance_recovery_cases').update(patch).eq('id', id).select('*').single();
    if (error) throw mapDbError(error);
    return data;
}

export async function decideDisconnect(id: string, body: unknown, actorId: string) {
    const { decision, reason } = z.object({ decision: z.enum(['approved', 'rejected']), reason: z.string().trim().min(3).max(300) }).strict().parse(body);
    const item = await liveCase(id);
    if (item.stage !== 'disconnect_approval' || item.disconnect_decision) {
        throw new PueApplianceError('not_awaiting_approval', 'This case is not waiting for a disconnect decision.', 409);
    }
    const sale = item.pue_appliance_sales as unknown as { meter_id: string | null; deployment_status: string } | null;
    const meterId = sale?.meter_id;
    if (decision === 'approved' && ['pending', 'scheduled', 'dispatched'].includes(sale?.deployment_status ?? '')) {
        throw new PueApplianceError('not_deployed', 'This customer has not received the appliance, so their meter cannot be disconnected for it.', 409);
    }
    if (decision === 'approved' && !meterId) throw new PueApplianceError('meter_required', 'This sale has no linked meter.', 409);
    // Claim the decision first, so two approvers cannot raise two requests.
    const claimed = await adminClient.from('pue_appliance_recovery_cases')
        .update({ disconnect_decision: decision, updated_at: new Date().toISOString() }).eq('id', id).is('disconnect_decision', null).select('id').maybeSingle();
    if (claimed.error) throw mapDbError(claimed.error);
    if (!claimed.data) throw new PueApplianceError('not_awaiting_approval', 'Someone already decided this case.', 409);
    if (decision === 'approved') {
        const { error } = await adminClient.from('pue_appliance_meter_actions').insert({
            sale_id: item.sale_id, meter_id: meterId, action: 'disconnect', source: 'manual', status: 'pending_provider', reason, requested_by: actorId,
        });
        if (error) {
            await adminClient.from('pue_appliance_recovery_cases').update({ disconnect_decision: null }).eq('id', id);
            throw mapDbError(error);
        }
    }
    return { id, decision };
}
