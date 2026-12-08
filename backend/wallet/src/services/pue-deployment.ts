/**
 * Appliance deployment: from a sale (deposit or full payment) to the customer actually receiving and
 * using the appliance. Every step is recorded; nothing is assumed to have been delivered.
 *
 * Used by: routes/pue-appliances.ts.
 * Table and RPC: supabase/migrations/20261210100000_pue_appliance_deployment.sql.
 */
import { z } from 'zod';
import { adminClient } from '../db/supabase.js';
import { mapDbError, namedCustomer, PueApplianceError, withBalance } from './pue-appliances.js';
import { listTechnicians } from './pue-stock.js';

export const DEPLOYMENT_STATUSES = ['pending', 'scheduled', 'dispatched', 'deployed', 'unrecorded'] as const;
const text = z.string().trim().max(300);
const base = { assignedTo: z.string().max(64).nullable().optional() };

export const deploymentSchema = z.discriminatedUnion('action', [
    z.object({ action: z.literal('schedule'), date: z.iso.date(), ...base }).strict(),
    z.object({ action: z.literal('dispatch'), ...base }).strict(),
    z.object({ action: z.literal('fail'), note: text.min(3) }).strict(),
    z.object({ action: z.literal('deploy'), date: z.iso.date(), receivedBy: text.min(2).max(120), serialNumber: text.min(3).max(64), note: text.nullable().optional(), ...base }).strict(),
]);

export async function moveDeployment(saleId: string, body: unknown, actorId: string) {
    z.string().uuid().parse(saleId);
    const input = deploymentSchema.parse(body);
    const assignedTo = 'assignedTo' in input ? input.assignedTo : null;
    const person = assignedTo ? (await listTechnicians()).find((t) => t.id === assignedTo) : null;
    if (assignedTo && !person) throw new PueApplianceError('unknown_staff', 'Choose a staff member to assign.', 400);
    const { data, error } = await adminClient.rpc('pue_move_appliance_deployment', {
        p_sale_id: saleId, p_action: input.action,
        p_date: 'date' in input ? input.date : null,
        p_assigned_to: person?.id ?? null, p_assigned_name: person?.name ?? null,
        p_received_by: input.action === 'deploy' ? input.receivedBy : null,
        p_serial: input.action === 'deploy' ? input.serialNumber : null,
        p_note: 'note' in input ? input.note ?? null : null,
        p_actor: actorId,
    });
    if (error) throw mapDbError(error);
    return data as { id: string; deployment_status: string };
}

export async function listDeployments(status: string | undefined) {
    const wanted = z.enum(DEPLOYMENT_STATUSES).default('pending').parse(status || undefined);
    const [rows, counts] = await Promise.all([
        adminClient.from('pue_appliance_sales')
            .select('id, status, total_minor, station_id, meter_id, contact_phone, created_at, deployment_status, scheduled_for, deployed_on, deployment_assigned_to, deployment_assigned_name, received_by, customers(full_name, name, customer_name, phone), pue_appliances(serial_number, pue_appliance_types(name)), pue_appliance_payments(amount_minor), pue_appliance_deployment_events(action, event_date, note, created_at)')
            .eq('deployment_status', wanted).in('status', ['active', 'completed'])
            // The longest wait comes first.
            .order('created_at', { ascending: wanted !== 'deployed' }).limit(300),
        Promise.all(DEPLOYMENT_STATUSES.map(async (key) => {
            const { count, error } = await adminClient.from('pue_appliance_sales').select('id', { count: 'exact', head: true }).eq('deployment_status', key).in('status', ['active', 'completed']);
            if (error) throw mapDbError(error);
            return [key, count ?? 0] as const;
        })),
    ]);
    if (rows.error) throw mapDbError(rows.error);
    type Row = Parameters<typeof withBalance>[0] & { customers: Parameters<typeof namedCustomer>[0] };
    return {
        items: ((rows.data ?? []) as unknown as Row[]).map((row) => withBalance({ ...row, customers: namedCustomer(row.customers) })),
        counts: Object.fromEntries(counts),
    };
}
