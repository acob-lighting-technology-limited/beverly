import { adminClient } from '../db/supabase.js';
import { sendNotification } from './notifications.js';
import { runEscalation } from './pue-escalation.js';

/** Daily, idempotent arrears sweep. It creates workflow records, never claims a relay changed. */
export async function processApplianceOverdues(today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Lagos' }).format(new Date())) {
    // Read every overdue month, a page at a time, so none is skipped once there are more than one page.
    const page = (from: number) => adminClient.from('pue_appliance_instalments')
        .select('id,sale_id,instalment_number,due_on,pue_appliance_sales!inner(customer_id,status)')
        .eq('status', 'scheduled').lt('due_on', today).eq('pue_appliance_sales.status', 'active')
        .order('due_on').order('id').range(from, from + 499);
    const data: NonNullable<Awaited<ReturnType<typeof page>>['data']> = [];
    for (let from = 0; ; from += 500) {
        const { data: rows, error } = await page(from);
        if (error) throw error;
        data.push(...(rows ?? []));
        if ((rows?.length ?? 0) < 500) break;
    }
    for (const row of data) {
        const sale = row.pue_appliance_sales as unknown as { customer_id: string };
        await sendNotification(sale.customer_id, {
            type: 'appliance_payment_due', title: 'Appliance repayment overdue',
            body: `Month ${row.instalment_number} was due on ${row.due_on}.`,
            metadata: { saleId: row.sale_id, instalmentId: row.id, path: `/appliance-payments?sale=${row.sale_id}` },
            dedupeKey: `appliance-overdue:${row.id}`,
        });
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
    // Cases and stages are per sale. A disconnect is only requested after a super admin approves it.
    const escalation = await runEscalation(today);
    return { checked: data.length, ...escalation };
}
