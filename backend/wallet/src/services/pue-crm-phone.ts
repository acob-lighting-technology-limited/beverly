import { env } from '../config/env.js';
import { adminClient } from '../db/supabase.js';
import { buildCalinmeterBearerHeader } from '../adapters/calinmeter-v1.js';

export async function syncPueCrmPhone(saleId: string) {
    const { data: sale, error } = await adminClient.from('pue_appliance_sales')
        .select('customer_id,meter_id,contact_phone').eq('id', saleId).single();
    if (error || !sale?.contact_phone) return 'not_synced';
    const { data: customer } = await adminClient.from('customers')
        .select('upstream_id,oem_id,site_code,phone').eq('id', sale.customer_id).single();
    const auth = buildCalinmeterBearerHeader(env.UPSTREAM_BEARER_TOKEN);
    if (!auth || !env.UPSTREAM_API_URL || !customer?.upstream_id || !customer.oem_id || !customer.site_code) return 'not_synced';
    if (customer.phone && customer.phone !== sale.contact_phone) return 'not_synced';
    const { data: bindings } = await adminClient.from('account_bindings').select('customer_id')
        .eq('meter_id', sale.meter_id).eq('customer_id', customer.upstream_id)
        .eq('oem_id', customer.oem_id).eq('station_id', customer.site_code).eq('status', 'active').limit(2);
    if (bindings?.length !== 1) return 'not_synced';

    const post = async (path: string, body: unknown) => {
        const response = await fetch(new URL(path, env.UPSTREAM_API_URL), {
            method: 'POST', signal: AbortSignal.timeout(8000),
            headers: { [auth.name]: auth.value, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error('CRM request failed');
        return response.json() as Promise<{ code?: number; reason?: string; result?: { data?: Record<string, unknown>[] } }>;
    };
    const read = async () => {
        const result = await post('/api/customer/read', { customerId: customer.upstream_id, stationId: customer.site_code, pageNumber: 1, pageSize: 2 });
        const rows = result.result?.data?.filter((row) => String(row.customerId) === String(customer.upstream_id) && row.stationId === customer.site_code);
        return rows?.length === 1 ? rows[0] : undefined;
    };
    try {
        const existing = await read();
        if (!existing) return 'not_synced';
        if (existing.phone && existing.phone !== sale.contact_phone) return 'not_synced';
        if (existing.phone !== sale.contact_phone) {
            const result = await post('/api/customer/update', [{
                customerId: existing.customerId, customerName: existing.customerName, type: existing.type,
                phone: sale.contact_phone, address: existing.address, certifiName: existing.certifiName,
                certifiNo: existing.certifiNo, stationId: existing.stationId, remark: existing.remark,
            }]);
            if (![0, 200].includes(result.code ?? -1) && result.reason !== 'success') return 'not_synced';
            if ((await read())?.phone !== sale.contact_phone) return 'not_synced';
        }
        const update = adminClient.from('customers').update({ phone: sale.contact_phone }).eq('id', sale.customer_id);
        const { data, error: updateError } = await (customer.phone === null ? update.is('phone', null) : update.eq('phone', customer.phone)).select('id');
        return !updateError && data?.length === 1 ? 'synced' : 'not_synced';
    } catch {
        return 'not_synced';
    }
}
