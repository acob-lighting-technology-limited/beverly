import { adminClient } from '../db/supabase.js';
import { sendNotification } from './notifications.js';

/** Daily, idempotent arrears sweep. It creates workflow records, never claims a relay changed. */
export async function processApplianceOverdues(today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Lagos' }).format(new Date())) {
    // Read every overdue month, a page at a time, so none is skipped once there are more than one page.
    const page = (from: number) => adminClient.from('pue_appliance_instalments')
        .select('id,sale_id,instalment_number,due_on,amount_minor,pue_appliance_sales!inner(customer_id,meter_id,overdue_action,grace_days,status)')
        .eq('status', 'scheduled').lt('due_on', today).eq('pue_appliance_sales.status', 'active')
        .order('due_on').order('id').range(from, from + 499);
    const data: NonNullable<Awaited<ReturnType<typeof page>>['data']> = [];
    for (let from = 0; ; from += 500) {
        const { data: rows, error } = await page(from);
        if (error) throw error;
        data.push(...(rows ?? []));
        if ((rows?.length ?? 0) < 500) break;
    }
    let cases = 0; let meterRequests = 0;
    for (const row of data) {
        const sale = row.pue_appliance_sales as unknown as { customer_id: string; meter_id: string | null; overdue_action: string; grace_days: number };
        const key = `instalment:${row.id}`;
        const { data: existing } = await adminClient.from('pue_appliance_recovery_cases').select('id').eq('sale_id', row.sale_id).eq('reason', key).maybeSingle();
        if (!existing) {
            await adminClient.from('pue_appliance_recovery_cases').insert({ sale_id: row.sale_id, case_type: 'overdue', reason: key, status: 'open' });
            cases += 1;
        }
        await sendNotification(sale.customer_id, {
            type: 'appliance_payment_due', title: 'Appliance repayment overdue',
            body: `Month ${row.instalment_number} was due on ${row.due_on}.`,
            metadata: { saleId: row.sale_id, instalmentId: row.id, path: `/appliance-payments?sale=${row.sale_id}` },
            dedupeKey: `appliance-overdue:${row.id}`,
        });
        const graceExpired = Date.parse(`${row.due_on}T00:00:00Z`) + sale.grace_days * 86_400_000 < Date.parse(`${today}T00:00:00Z`);
        if (sale.overdue_action === 'disconnect' && sale.meter_id && graceExpired) {
            const { data: action } = await adminClient.from('pue_appliance_meter_actions').select('id').eq('sale_id', row.sale_id).eq('action', 'disconnect').eq('source', 'automation').in('status', ['pending_provider','confirmed']).maybeSingle();
            if (!action) { await adminClient.from('pue_appliance_meter_actions').insert({ sale_id: row.sale_id, meter_id: sale.meter_id, action: 'disconnect', source: 'automation', status: 'pending_provider', reason: `Overdue instalment ${row.instalment_number} after ${sale.grace_days}-day grace period` }); meterRequests += 1; }
        }
    }
    const reminderDate = new Date(Date.parse(today + 'T00:00:00Z') + 3 * 86_400_000).toISOString().slice(0, 10);
    const { data: reminders, error: reminderError } = await adminClient.from('pue_appliance_instalments')
        .select('id,sale_id,instalment_number,due_on,pue_appliance_sales!inner(customer_id,status)')
        .eq('status', 'scheduled').gte('due_on', today).lte('due_on', reminderDate).eq('pue_appliance_sales.status', 'active');
    if (reminderError) throw reminderError;
    for (const row of reminders ?? []) {
        const sale = row.pue_appliance_sales as unknown as { customer_id: string };
        await sendNotification(sale.customer_id, {
            type: 'appliance_payment_due', title: 'Appliance repayment coming up',
            body: `Month ${row.instalment_number} is due on ${row.due_on}.`,
            metadata: { saleId: row.sale_id, instalmentId: row.id, path: `/appliance-payments?sale=${row.sale_id}` },
            dedupeKey: `appliance-due-soon:${row.id}`,
        });
    }
    return { checked: data.length, cases, meterRequests };
}
