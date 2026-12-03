import { adminClient } from '../db/supabase.js';
import { sendNotification } from './notifications.js';

const messages = {
    created: ['Appliance sale recorded', 'Your Beverly appliance sale has been recorded.'],
    payment: ['Appliance payment received', 'Beverly recorded a payment against your appliance sale.'],
    completed: ['Appliance paid in full', 'Beverly has received the full amount for your appliance.'],
    cancelled: ['Appliance sale cancelled', 'Collections have stopped on this appliance sale. Contact Beverly to ask about resuming.'],
    repossessed: ['Appliance repossession recorded', 'Beverly recorded the return of the appliance. Contact support for your payment history.'],
    resumed: ['Appliance payments resumed', 'Your appliance sale is active again. Your existing payments and due dates are unchanged.'],
} as const;

export async function deliverApplianceSaleNotices(): Promise<void> {
    const { data, error } = await adminClient.from('pue_appliance_sale_events')
        .select('id,sale_id,kind,pue_appliance_sales!inner(customer_id)')
        .is('notified_at', null).order('created_at').order('id').limit(100);
    if (error) throw error;
    for (const event of data ?? []) {
        const message = messages[event.kind as keyof typeof messages];
        const sale = event.pue_appliance_sales as unknown as { customer_id: string };
        try {
            await sendNotification(sale.customer_id, {
                type: 'appliance_sale_update', title: message[0], body: message[1],
                metadata: { saleId: event.sale_id, path: `/appliance-payments?sale=${event.sale_id}` },
                dedupeKey: `appliance-event:${event.id}`,
            });
            const { error: updateError } = await adminClient.from('pue_appliance_sale_events')
                .update({ notified_at: new Date().toISOString() }).eq('id', event.id).is('notified_at', null);
            if (updateError) throw updateError;
        } catch (failure) {
            console.error('[appliance-notices] delivery pending', event.id, failure);
        }
    }
}
