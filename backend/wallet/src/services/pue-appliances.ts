/**
 * Beverly PUE appliances: catalogue, stock units, sales to Beverly CRM customers, payments, faults.
 *
 * Customers are the existing Beverly CRM customers (public.customers), found by name, phone, email or
 * meter number. Money is recorded by an attendant (cash, transfer, POS); nothing here moves money or
 * switches hardware. A payment is only ever added, never edited.
 *
 * Used by: routes/pue-appliances.ts. Tables: supabase/migrations/20261118120000_pue_appliances.sql.
 */
import { z } from 'zod';
import { adminClient } from '../db/supabase.js';
import { normalizePhone } from './pue-registry.js';

export class PueApplianceError extends Error {
    constructor(public code: string, message: string, public statusCode: number) {
        super(message);
        this.name = 'PueApplianceError';
    }
}

const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const optionalText = (max: number) => z.string().trim().max(max).transform((v) => v || null).nullable().optional();
const uuid = z.string().uuid();
const money = z.number().int().min(0).max(10_000_000_000);

const typeBase = z.object({
    name: text(2, 120), category: z.string().regex(/^[a-z][a-z0-9-]{1,39}$/).optional(),
    defaultPriceMinor: money.nullable().optional(), active: z.boolean().optional(), notes: optionalText(500),
});
const unitBase = z.object({
    typeId: uuid, serialNumber: text(3, 64), siteId: uuid.nullable().optional(),
    status: z.enum(['in_stock', 'faulty', 'retired']).optional(), notes: optionalText(500),
});
const update = <T extends z.ZodRawShape>(schema: z.ZodObject<T>) =>
    schema.partial().strict().refine((value) => Object.keys(value).length > 0, 'Send at least one field to change.');

export const APPLIANCE_RESOURCES = {
    categories: { table: 'pue_appliance_categories', create: z.object({ key: z.string().trim().regex(/^[a-z][a-z0-9-]{1,39}$/), name: text(2, 80), active: z.boolean().optional() }).strict(), update: update(z.object({ key: z.string().trim().regex(/^[a-z][a-z0-9-]{1,39}$/), name: text(2, 80), active: z.boolean().optional() })), search: ['name', 'key'], order: 'name', select: '*' },
    types: { table: 'pue_appliance_types', create: typeBase.strict(), update: update(typeBase), search: ['name'], order: 'name', select: '*' },
    units: {
        table: 'pue_appliances', create: unitBase.strict(), update: update(unitBase), search: ['serial_number'], order: 'serial_number',
        select: '*, pue_appliance_types(name, category), pue_sites(name)',
    },
} as const;
export type ApplianceResource = keyof typeof APPLIANCE_RESOURCES;
export const isApplianceResource = (value: string): value is ApplianceResource => value in APPLIANCE_RESOURCES;

const snake = (key: string) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const toRow = (input: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined).map(([k, v]) => [snake(k), v]));

/** Database errors become safe messages. Raw errors never reach the client. */
export function mapDbError(error: { code?: string; message?: string } | null | undefined): PueApplianceError {
    switch (error?.code) {
        case '23505': return new PueApplianceError('duplicate', 'A record with that unique value already exists.', 409);
        case '23503': return new PueApplianceError('reference_not_found', 'A linked record does not exist.', 400);
        case '23514': case '22023': return new PueApplianceError('invalid_value', 'A value is outside what is allowed.', 400);
        case 'P0002': {
            const known: Record<string, [string, number]> = {
                appliance_not_found: ['That appliance does not exist.', 404],
                appliance_not_available: ['That appliance is not in stock.', 409],
                customer_not_found: ['That customer does not exist.', 404],
                customer_not_active: ['That customer is not active.', 409],
                meter_not_on_customer: ['That meter does not belong to this customer.', 400],
                sale_not_found: ['That sale does not exist.', 404],
                sale_not_active: ['That sale is not active.', 409],
                overpayment: ['That is more than the balance still owed.', 409],
                idempotency_conflict: ['That request key was already used for a different payment.', 409],
                invalid_payment_plan: ['Choose a 13, 18 or 24-month plan and a first due date.', 400],
                deposit_must_be_ten_percent: ['The initial deposit must be exactly 10% of the price.', 400],
                instalments_required: ['Select at least one repayment month.', 400],
                invalid_instalments: ['One or more selected months are already paid or do not belong to this sale.', 409],
            };
            const hit = known[String(error?.message ?? '')];
            return hit ? new PueApplianceError(String(error?.message), hit[0], hit[1]) : new PueApplianceError('not_found', 'Record not found.', 404);
        }
        default:
            if (/relation .* does not exist|schema cache/i.test(String(error?.message ?? ''))) {
                return new PueApplianceError('appliances_unavailable', 'Appliances are not set up in this database yet. An administrator needs to apply the 20261118120000_pue_appliances database update.', 503);
            }
            return new PueApplianceError('appliances_failed', 'The appliance request could not be completed.', 503);
    }
}

type ListOpts = { limit: number; offset: number; q?: string; status?: string; typeId?: string; category?: string };

export async function listApplianceResource(resource: ApplianceResource, opts: ListOpts) {
    const cfg = APPLIANCE_RESOURCES[resource];
    let query = adminClient.from(cfg.table).select(cfg.select, { count: 'exact' }).order(cfg.order, { ascending: true }).range(opts.offset, opts.offset + opts.limit - 1);
    const q = opts.q?.trim().replace(/[%,()]/g, '');
    if (q) query = query.or(cfg.search.map((column) => `${column}.ilike.%${q}%`).join(','));
    if (opts.status) query = query.eq('status', opts.status);
    if (resource === 'units' && opts.typeId) query = query.eq('type_id', uuid.parse(opts.typeId));
    if (resource === 'types' && opts.category) query = query.eq('category', opts.category);
    const { data, error, count } = await query;
    if (error) throw mapDbError(error);
    const rows = (data ?? []) as unknown as Record<string, unknown>[];
    return { items: rows.map((row) => resource === 'categories' ? { ...row, id: row.key } : row), total: count ?? 0 };
}

export async function applianceStockSummary() {
    const count = async (status?: string) => {
        let query = adminClient.from('pue_appliances').select('id', { count: 'exact', head: true });
        if (status) query = query.eq('status', status);
        const { count: total, error } = await query;
        if (error) throw mapDbError(error);
        return total ?? 0;
    };
    const [total, inStock, sold, faulty, retired] = await Promise.all([count(), count('in_stock'), count('sold'), count('faulty'), count('retired')]);
    return { total, inStock, sold, faulty, retired };
}

export async function createApplianceResource(resource: ApplianceResource, body: unknown, actorId: string) {
    const cfg = APPLIANCE_RESOURCES[resource];
    const input = cfg.create.parse(body) as Record<string, unknown>;
    const { data, error } = await adminClient.from(cfg.table).insert({ ...toRow(input), created_by: actorId }).select('*').single();
    if (error) throw mapDbError(error);
    return data;
}

const unitImportRow = unitBase.pick({ typeId: true, serialNumber: true, siteId: true, notes: true }).extend({
    status: z.enum(['in_stock', 'faulty', 'retired']).default('in_stock'),
}).strict();
export const unitImportSchema = z.object({ rows: z.array(unitImportRow).min(1).max(500) }).strict();

/** Validated bulk insert. A duplicate or invalid row rejects the batch; no partial success is reported. */
export async function importApplianceUnits(body: unknown, actorId: string) {
    const { rows } = unitImportSchema.parse(body);
    const payload = rows.map((row) => ({ ...toRow(row), created_by: actorId }));
    const { data, error } = await adminClient.from('pue_appliances').insert(payload).select('id, serial_number');
    if (error) throw mapDbError(error);
    return { imported: data?.length ?? 0, items: data ?? [] };
}

export async function updateApplianceResource(resource: ApplianceResource, id: string, body: unknown) {
    const cfg = APPLIANCE_RESOURCES[resource];
    if (resource === 'categories') z.string().regex(/^[a-z][a-z0-9-]{1,39}$/).parse(id);
    else uuid.parse(id);
    const input = cfg.update.parse(body) as Record<string, unknown>;
    const { data, error } = await adminClient.from(cfg.table).update(toRow(input)).eq(resource === 'categories' ? 'key' : 'id', id).select('*').maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw new PueApplianceError('not_found', 'Record not found.', 404);
    return resource === 'categories' ? { ...data, id: data.key } : data;
}

// ── Beverly CRM customer lookup (read-only) ──────────────────────────────────────────────────────
async function customerAccountMeters(customerIds: string[] | null, meterQuery: string | null) {
    if (customerIds?.length === 0) return [];
    const query = adminClient.rpc('pue_customer_account_meters', { p_customer_ids: customerIds, p_meter_query: meterQuery });
    const { data, error } = await (meterQuery ? query.order('meter_id').order('customer_id').limit(10) : query);
    if (error) throw mapDbError(error);
    return (data ?? []) as { customer_id: string; meter_id: string }[];
}

export async function searchCustomers(q: string) {
    const safe = q.trim().replace(/[%,()\\_]/g, '');
    if (safe.length < 2) throw new PueApplianceError('query_too_short', 'Type at least 2 characters to search customers.', 400);
    const selectCols = 'id, full_name, name, customer_name, phone, email, status';
    const found = new Map<string, Record<string, unknown>>();
    const byText = await adminClient.from('customers').select(selectCols)
        .or(`full_name.ilike.%${safe}%,name.ilike.%${safe}%,customer_name.ilike.%${safe}%,phone.ilike.%${safe}%,email.ilike.%${safe}%`).limit(30);
    if (byText.error) throw mapDbError(byText.error);
    for (const row of byText.data ?? []) found.set((row as { id: string }).id, row as Record<string, unknown>);

    const byMeter = await customerAccountMeters(null, safe);
    const extra = [...new Set(byMeter.map((row) => row.customer_id))].filter((id) => !found.has(id));
    if (extra.length) {
        const more = await adminClient.from('customers').select(selectCols).in('id', extra);
        if (more.error) throw mapDbError(more.error);
        for (const row of more.data ?? []) found.set((row as { id: string }).id, row as Record<string, unknown>);
    }
    const ids = [...found.keys()];
    const meters = await customerAccountMeters(ids, null);
    const meterMatches = new Set<unknown>(byMeter.map((row) => row.customer_id));
    return [...found.values()]
        .map((c) => ({
            id: c.id,
            full_name: c.full_name || c.name || c.customer_name || null,
            phone: c.phone || null,
            email: c.email || null,
            status: c.status,
            meters: meters.filter((meter) => meter.customer_id === c.id).map((meter) => meter.meter_id).sort(),
        }))
        .sort((a, b) => (Number(meterMatches.has(b.id)) - Number(meterMatches.has(a.id))) || (Number(b.meters.length > 0) - Number(a.meters.length > 0)))
        .slice(0, 10);
}

// ── Sales ───────────────────────────────────────────────────────────────────────────────────────
const methodEnum = z.enum(['cash', 'transfer', 'pos']);

export const sellSchema = z.object({
    contactPhone: z.string().trim().max(40).transform(normalizePhone).pipe(z.string().regex(/^\+[1-9][0-9]{7,14}$/, 'Enter a Nigerian phone number or include the country code.')).nullable().optional(),
    applianceId: uuid, customerId: uuid, meterId: optionalText(64), saleType: z.enum(['full', 'instalment']),
    totalMinor: money.refine((v) => v > 0, 'The price must be more than zero.'), depositMinor: money.default(0), depositMethod: methodEnum.default('cash'),
    termMonths: z.union([z.literal(13), z.literal(18), z.literal(24)]).nullable().optional(),
    firstDueOn: z.iso.date().nullable().optional(), overdueAction: z.enum(['manual', 'notify', 'disconnect']).default('manual'),
    graceDays: z.number().int().min(0).max(60).default(5),
}).strict()
    .refine((v) => v.depositMinor <= v.totalMinor, { message: 'The deposit cannot be more than the price.', path: ['depositMinor'] })
    // A full sale is paid in one go: the whole price, or nothing taken yet.
    .refine((v) => v.saleType === 'instalment' || v.depositMinor === 0 || v.depositMinor === v.totalMinor, { message: 'A full sale takes the whole price, or no deposit.', path: ['depositMinor'] })
    .refine((v) => v.saleType !== 'instalment' || (v.termMonths && v.firstDueOn), { message: 'Choose a term and first due date.', path: ['termMonths'] })
    .refine((v) => v.saleType !== 'instalment' || v.depositMinor === Math.round(v.totalMinor * 0.1), { message: 'The initial deposit must be exactly 10% of the price.', path: ['depositMinor'] });

export const paymentSchema = z.object({ amountMinor: money.refine((v) => v > 0, 'The amount must be more than zero.'), method: methodEnum, reference: optionalText(80) }).strict();
export const scheduledPaymentSchema = z.object({
    instalmentIds: z.array(uuid).min(1).max(24), method: methodEnum, reference: optionalText(80),
    receiptPath: optionalText(500), note: optionalText(300),
}).strict();
export const endSaleSchema = z.object({ outcome: z.enum(['repossessed', 'cancelled']), reason: text(3, 200) }).strict();
export const recoveryCaseSchema = z.object({
    caseType: z.enum(['overdue', 'cancellation', 'repossession']), reason: text(3, 500),
    promisedOn: z.iso.date().nullable().optional(), visitOn: z.iso.date().nullable().optional(),
}).strict();
export const recoveryUpdateSchema = z.object({
    status: z.enum(['open', 'contacted', 'promised', 'scheduled', 'resolved', 'cancelled']),
    promisedOn: z.iso.date().nullable().optional(), visitOn: z.iso.date().nullable().optional(), resolution: optionalText(500),
}).strict().refine((v) => v.status !== 'resolved' || Boolean(v.resolution), { message: 'Record the resolution.', path: ['resolution'] });
export const meterActionSchema = z.object({ action: z.enum(['disconnect', 'reconnect']), reason: text(3, 500), source: z.enum(['manual', 'automation']).default('manual') }).strict();

export function requireIdempotencyKey(value: unknown): string {
    if (typeof value === 'string' && value.length >= 8 && value.length <= 120) return value;
    throw new PueApplianceError('idempotency_key_required', 'Send an Idempotency-Key header (8 to 120 characters).', 400);
}

export async function sellAppliance(body: unknown, actorId: string) {
    const input = sellSchema.parse(body);
    const { data, error } = await adminClient.rpc(input.contactPhone ? 'pue_sell_appliance_with_contact' : 'pue_sell_appliance', {
        p_appliance_id: input.applianceId, p_customer_id: input.customerId, p_meter_id: input.meterId ?? null, p_sale_type: input.saleType,
        p_total_minor: input.totalMinor, p_deposit_minor: input.depositMinor, p_deposit_method: input.depositMethod, p_actor: actorId,
        p_term_months: input.saleType === 'instalment' ? input.termMonths : null,
        p_first_due_on: input.saleType === 'instalment' ? input.firstDueOn : null,
        p_overdue_action: input.overdueAction, p_grace_days: input.graceDays,
        ...(input.contactPhone ? { p_contact_phone: input.contactPhone } : {}),
    });
    if (error) throw mapDbError(error);
    return data;
}

const MANUAL_PAYMENT_SETTING = 'appliance_manual_repayments_enabled';

export async function getAppliancePaymentSettings() {
    const { data, error } = await adminClient.from('pue_settings').select('value').eq('key', MANUAL_PAYMENT_SETTING).maybeSingle();
    if (error) throw mapDbError(error);
    if (data && typeof data.value !== 'boolean') {
        throw new PueApplianceError('payment_settings_invalid', 'Appliance payment settings are unavailable.', 503);
    }
    return { manualPaymentsEnabled: data?.value ?? true };
}

export async function updateAppliancePaymentSettings(body: unknown, actorId: string) {
    const settings = z.object({ manualPaymentsEnabled: z.boolean() }).strict().parse(body);
    const { error } = await adminClient.from('pue_settings').upsert({
        key: MANUAL_PAYMENT_SETTING, value: settings.manualPaymentsEnabled, updated_by: actorId, updated_at: new Date().toISOString(),
    }, { onConflict: 'key' });
    if (error) throw mapDbError(error);
    return settings;
}

async function requireManualPaymentsEnabled() {
    if (!(await getAppliancePaymentSettings()).manualPaymentsEnabled) {
        throw new PueApplianceError('manual_payment_disabled', 'Manual appliance repayments are turned off. Use Paystack for scheduled repayments.', 403);
    }
}

export async function recordScheduledPayment(saleId: string, body: unknown, key: string, actorId: string) {
    uuid.parse(saleId);
    const input = scheduledPaymentSchema.parse(body);
    await requireManualPaymentsEnabled();
    if (input.receiptPath && (input.receiptPath.split('/').length !== 2 || !input.receiptPath.startsWith(saleId + '/'))) {
        throw new PueApplianceError('invalid_receipt', 'Choose a receipt for this sale.', 400);
    }
    const { data, error } = await adminClient.rpc('pue_record_scheduled_appliance_payment', {
        p_sale_id: saleId, p_instalment_ids: input.instalmentIds, p_method: input.method,
        p_reference: input.reference ?? null, p_receipt_path: input.receiptPath ?? null,
        p_note: input.note ?? null, p_key: key, p_actor: actorId,
    });
    if (error) throw mapDbError(error);
    return data;
}

const RECEIPT_BUCKET = 'pue-payment-receipts';
export async function createReceiptUpload(saleId: string, fileName: string, contentType: string) {
    uuid.parse(saleId);
    if (!['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(contentType)) throw new PueApplianceError('invalid_receipt_type', 'Use a JPG, PNG, WebP or PDF receipt.', 400);
    const ext = fileName.toLowerCase().split('.').pop()?.replace(/[^a-z0-9]/g, '') || 'bin';
    const path = `${saleId}/${crypto.randomUUID()}.${ext}`;
    const { data, error } = await adminClient.storage.from(RECEIPT_BUCKET).createSignedUploadUrl(path);
    if (error) throw mapDbError(error);
    return { path, token: data.token, signedUrl: data.signedUrl };
}

export async function recordAppliancePayment(saleId: string, body: unknown, key: string, actorId: string) {
    uuid.parse(saleId);
    const input = paymentSchema.parse(body);
    await requireManualPaymentsEnabled();
    const { data: sale, error: lookupError } = await adminClient.from('pue_appliance_sales').select('term_months,total_minor,pue_appliance_payments(amount_minor,idempotency_key)').eq('id', saleId).maybeSingle();
    if (lookupError) throw mapDbError(lookupError);
    if (!sale) throw new PueApplianceError('sale_not_found', 'That sale does not exist.', 404);
    if (sale.term_months !== null) throw new PueApplianceError('instalments_required', 'Select the repayment months for this plan.', 400);
    const payments = sale.pue_appliance_payments ?? [];
    const previous = payments.find((payment) => payment.idempotency_key === key);
    const amount = previous ? Number(previous.amount_minor) : Number(sale.total_minor) - payments.reduce((sum, payment) => sum + Number(payment.amount_minor), 0);
    if (input.amountMinor !== amount || amount <= 0) {
        throw new PueApplianceError('balance_changed', 'The outstanding balance changed. Reopen the sale to review it before recording payment.', 409);
    }
    const { data, error } = await adminClient.rpc('pue_record_appliance_payment', {
        p_sale_id: saleId, p_amount_minor: input.amountMinor, p_method: input.method, p_reference: input.reference ?? null, p_key: key, p_actor: actorId,
    });
    if (error) throw mapDbError(error);
    return data;
}

export async function endApplianceSale(id: string, body: unknown, actorId?: string) {
    uuid.parse(id);
    const input = endSaleSchema.parse(body);
    const { data, error } = await adminClient.rpc('pue_end_appliance_sale', { p_id: id, p_outcome: input.outcome, p_reason: input.reason, p_actor: actorId ?? null });
    if (error) throw mapDbError(error);
    return { sale: data, reason: input.reason };
}

type SaleRow = { total_minor: number; pue_appliance_payments?: { amount_minor: number }[] } & Record<string, unknown>;

/** Adds paidMinor and balanceMinor, worked out from the recorded payments only. */
export function withBalance(row: SaleRow) {
    const { pue_appliance_payments: payments, ...rest } = row;
    const paidMinor = (payments ?? []).reduce((sum, p) => sum + Number(p.amount_minor), 0);
    return { ...rest, paidMinor, balanceMinor: Number(row.total_minor) - paidMinor };
}

const SALE_SELECT = '*, customers(full_name, phone, email, status), pue_appliances(serial_number, type_id, pue_appliance_types(name, category)), pue_appliance_payments(amount_minor), pue_appliance_instalments(id, instalment_number, due_on, amount_minor, paid_minor, status)';

export async function listApplianceSales(opts: { limit: number; offset: number; status?: string; typeId?: string; overdue?: string; scheduled?: string; q?: string }) {
    const overdue = opts.overdue === 'true';
    const search = opts.q?.trim().replace(/[^\p{L}\p{N} +@.'-]/gu, '');
    const select = SALE_SELECT +
        (opts.typeId ? ', type_match:pue_appliances!inner()' : '') +
        (overdue ? ', overdue_match:pue_appliance_instalments!inner()' : '') +
        (search ? ', customer_match:customers(), unit_match:pue_appliances()' : '');
    let query = adminClient.from('pue_appliance_sales').select(select, { count: 'exact' })
        .order('created_at', { ascending: false }).range(opts.offset, opts.offset + opts.limit - 1);
    if (opts.status) query = query.eq('status', opts.status);
    if (opts.scheduled === 'true') query = query.not('term_months', 'is', null);
    if (search) query = query
        .or(`full_name.ilike.%${search}%,phone.ilike.%${search}%`, { referencedTable: 'customer_match' })
        .ilike('unit_match.serial_number', `%${search}%`)
        .or(`customer_match.not.is.null,unit_match.not.is.null,meter_id.ilike.%${search}%`);
    if (opts.typeId) query = query.eq('type_match.type_id', uuid.parse(opts.typeId));
    if (overdue) query = query.eq('status', 'active').eq('overdue_match.status', 'scheduled')
        .lt('overdue_match.due_on', new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Lagos' }).format(new Date()));
    const { data, error, count } = await query;
    if (error) throw mapDbError(error);
    return { items: (data ?? []).map((r) => withBalance(r as unknown as SaleRow)), total: count ?? 0 };
}

export async function getApplianceSale(id: string) {
    uuid.parse(id);
    const { data, error } = await adminClient.from('pue_appliance_sales')
        .select('*, customers(id, full_name, phone, email, status, customer_meters(meter_id)), pue_appliances(serial_number, pue_appliance_types(name, category)), pue_appliance_payments(id, amount_minor, method, reference, receipt_path, note, created_at, pue_appliance_payment_allocations(instalment_id, amount_minor)), pue_appliance_instalments(id, instalment_number, due_on, amount_minor, paid_minor, status, paid_at), pue_appliance_recovery_cases(*), pue_appliance_meter_actions(*)')
        .eq('id', id).maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw new PueApplianceError('not_found', 'Record not found.', 404);
    interface PaymentDetail {
        id: string;
        amount_minor: number;
        method: string;
        reference: string | null;
        receipt_path: string | null;
        note: string | null;
        created_at: string;
        pue_appliance_payment_allocations: { instalment_id: string; amount_minor: number }[];
    }
    const row = data as unknown as SaleRow;
    const payments = [...((row.pue_appliance_payments ?? []) as PaymentDetail[])].sort((a, b) => a.created_at.localeCompare(b.created_at));
    const paymentsWithUrls = await Promise.all(payments.map(async (payment) => {
        const path = payment.receipt_path as string | null;
        if (!path || path.split('/').length !== 2 || !path.startsWith(id + '/')) return { ...payment, receiptUrl: null };
        const { data: signed } = await adminClient.storage.from(RECEIPT_BUCKET).createSignedUrl(path, 300);
        return { ...payment, receiptUrl: signed?.signedUrl ?? null };
    }));
    return { ...withBalance(row), payments: paymentsWithUrls };
}

export async function createRecoveryCase(saleId: string, body: unknown, actorId: string) {
    uuid.parse(saleId); const input = recoveryCaseSchema.parse(body);
    const { data, error } = await adminClient.from('pue_appliance_recovery_cases').insert({ sale_id: saleId, case_type: input.caseType, reason: input.reason, promised_on: input.promisedOn ?? null, visit_on: input.visitOn ?? null, created_by: actorId }).select('*').single();
    if (error) throw mapDbError(error); return data;
}
export async function updateRecoveryCase(id: string, body: unknown) {
    uuid.parse(id); const input = recoveryUpdateSchema.parse(body);
    const { data, error } = await adminClient.from('pue_appliance_recovery_cases').update({ status: input.status, promised_on: input.promisedOn ?? null, visit_on: input.visitOn ?? null, resolution: input.resolution ?? null, resolved_at: input.status === 'resolved' ? new Date().toISOString() : null }).eq('id', id).select('*').maybeSingle();
    if (error) throw mapDbError(error); if (!data) throw new PueApplianceError('not_found', 'Recovery case not found.', 404); return data;
}
export async function requestMeterAction(saleId: string, body: unknown, actorId: string) {
    uuid.parse(saleId); const input = meterActionSchema.parse(body);
    const { data: sale, error: saleError } = await adminClient.from('pue_appliance_sales').select('meter_id').eq('id', saleId).maybeSingle();
    if (saleError) throw mapDbError(saleError); if (!sale?.meter_id) throw new PueApplianceError('meter_required', 'This sale has no linked meter.', 409);
    const { data, error } = await adminClient.from('pue_appliance_meter_actions').insert({ sale_id: saleId, meter_id: sale.meter_id, action: input.action, source: input.source, reason: input.reason, requested_by: actorId }).select('*').single();
    if (error) throw mapDbError(error); return data;
}

// ── Faults ──────────────────────────────────────────────────────────────────────────────────────
export const faultCreateSchema = z.object({ applianceId: uuid, summary: text(3, 300), severity: z.enum(['low', 'medium', 'high']).default('medium') }).strict();
export const faultUpdateSchema = z.object({ status: z.enum(['open', 'in_progress', 'resolved']), resolution: optionalText(500) }).strict()
    .refine((v) => v.status !== 'resolved' || Boolean(v.resolution), { message: 'Say how the fault was resolved.', path: ['resolution'] });

export async function listFaults(opts: { limit: number; offset: number; status?: string }) {
    let query = adminClient.from('pue_appliance_faults').select('*, pue_appliances(serial_number, pue_appliance_types(name))', { count: 'exact' })
        .order('created_at', { ascending: false }).range(opts.offset, opts.offset + opts.limit - 1);
    if (opts.status) query = query.eq('status', opts.status);
    const { data, error, count } = await query;
    if (error) throw mapDbError(error);
    return { items: data ?? [], total: count ?? 0 };
}

export async function createFault(body: unknown, actorId: string) {
    const input = faultCreateSchema.parse(body);
    const { data, error } = await adminClient.from('pue_appliance_faults')
        .insert({ appliance_id: input.applianceId, summary: input.summary, severity: input.severity, reported_by: actorId }).select('*').single();
    if (error) throw mapDbError(error);
    return data;
}

export async function updateFault(id: string, body: unknown) {
    uuid.parse(id);
    const input = faultUpdateSchema.parse(body);
    const { data, error } = await adminClient.from('pue_appliance_faults')
        .update({ status: input.status, resolution: input.status === 'resolved' ? input.resolution : null, resolved_at: input.status === 'resolved' ? new Date().toISOString() : null })
        .eq('id', id).select('*').maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw new PueApplianceError('not_found', 'Record not found.', 404);
    return data;
}
