/**
 * Beverly PUE appliances: catalogue, stock units, sales to Beverly CRM customers, payments, faults.
 *
 * Customers are the existing Beverly CRM customers (public.customers), found by name, phone, email or
 * meter number. Money is recorded by an attendant (cash, transfer, POS); nothing here moves money or
 * switches hardware. A payment is only ever added, never edited.
 *
 * Used by: routes/pue-appliances.ts. Tables: supabase/migrations/20261118120000_pue_appliances.sql.
 */
import { readExistingValues, splitDuplicates } from './pue-import-dedupe.js';
import { z } from 'zod';
import { assertVatTotal, getPueVatSettings, vatMode, type VatMode } from './pue-vat.js';
import { adminClient } from '../db/supabase.js';
import { normalizePhone } from './pue-registry.js';
import { listStationDirectory } from './token-engine.js';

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
export const emailAddress = z.string().trim().toLowerCase().max(254).pipe(z.email('Enter a valid email address.'));

const typeBase = z.object({
    name: text(2, 120), category: z.string().regex(/^[a-z][a-z0-9-]{1,39}$/).optional(),
    defaultPriceMinor: money.nullable().optional(), active: z.boolean().optional(), notes: optionalText(500),
    warrantyMonths: z.number().int().min(0).max(120).nullable().optional(),
    vatMode: vatMode.optional(),
});
const unitBase = z.object({
    typeId: uuid, serialNumber: text(3, 64), siteId: uuid.nullable().optional(),
    stationId: z.string().trim().toUpperCase().max(64).transform((v) => v || null).nullable().optional(),
    status: z.enum(['in_stock', 'faulty', 'retired']).optional(), notes: optionalText(500),
});
const update = <T extends z.ZodRawShape>(schema: z.ZodObject<T>) =>
    schema.partial().strict().refine((value) => Object.keys(value).length > 0, 'Send at least one field to change.');

export const APPLIANCE_RESOURCES = {
    categories: { table: 'pue_appliance_categories', create: z.object({ key: z.string().trim().regex(/^[a-z][a-z0-9-]{1,39}$/), name: text(2, 80), active: z.boolean().optional() }).strict(), update: update(z.object({ key: z.string().trim().regex(/^[a-z][a-z0-9-]{1,39}$/), name: text(2, 80), active: z.boolean().optional() })), search: ['name', 'key'], order: 'name', select: '*' },
    types: { table: 'pue_appliance_types', create: typeBase.strict(), update: update(typeBase), search: ['name'], order: 'name', select: '*' },
    units: {
        table: 'pue_appliances', create: unitBase.strict(), update: update(unitBase), search: ['serial_number', 'station_id'], order: 'serial_number',
        select: '*, pue_appliance_types(name, category), pue_sites(name)',
    },
} as const;
export type ApplianceResource = keyof typeof APPLIANCE_RESOURCES;
export const isApplianceResource = (value: string): value is ApplianceResource => value in APPLIANCE_RESOURCES;

const snake = (key: string) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const toRow = (input: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined).map(([k, v]) => [snake(k), v]));

/** Beverly's shared station list: the live directory every Beverly app reads. */
export async function listBeverlyStations() {
    let directory;
    try { directory = await listStationDirectory(); }
    catch { throw new PueApplianceError('stations_unavailable', 'The Beverly station list is unavailable. Try again shortly.', 503); }
    const stations = new Map<string, { id: string; stationId: string; name: string }>();
    for (const station of directory) {
        const stationId = station.stationId.trim().toUpperCase();
        if (station.status !== 'active' || /^(?:0001|STATION\s*0001)$/.test(stationId)) continue;
        stations.set(stationId, { id: stationId, stationId, name: station.name });
    }
    return [...stations.values()];
}

async function requireKnownStations(inputs: Record<string, unknown>[]) {
    const wanted = inputs.map((input) => input.stationId).filter(Boolean) as string[];
    if (!wanted.length) return;
    const known = new Set((await listBeverlyStations()).map((station) => station.id));
    if (wanted.some((id) => !known.has(id))) throw new PueApplianceError('unknown_station', 'Choose a station from the Beverly station list.', 400);
}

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
                meter_not_on_customer: ['Choose an active meter mapped to this customer in Management → Accounts.', 400],
                terms_required: ['Confirm the current sale and payment terms.', 400],
                legacy_plan_not_eligible: ['This sale already has a schedule, has an open checkout, or is no longer eligible.', 409],
                legacy_schedule_mismatch: ['Use distinct due dates and positive amounts that match the outstanding balance.', 409],
                balance_changed: ['The balance changed. Reopen the sale before recording payment.', 409],
                checkout_pending: ['Use Check payment to resolve the open Paystack checkout first.', 409],
                sale_not_found: ['That sale does not exist.', 404],
                sale_not_resumable: ['Only a cancelled sale can resume collections.', 409],
                sale_not_active: ['That sale is not active.', 409],
                overpayment: ['That is more than the balance still owed.', 409],
                idempotency_conflict: ['That request key was already used for a different payment.', 409],
                invalid_payment_plan: ['Choose 1 to 36 repayment months and a deposit date.', 400],
                stock_station_mismatch: ['This unit is not stocked at the customer’s station. Move the stock there first.', 409],
                invalid_deposit: ['Enter a deposit above zero and below the price.', 400],
                invalid_first_due: ['The month 2 repayment date must be after today.', 400],
                invalid_deposit_date: ['The deposit date cannot be in the future.', 400],
                unit_not_transferable: ['Only a unit in stock or faulty at a station can be moved.', 409],
                unit_has_open_sale: ['This unit has a sale on it, so it stays Sold. Cancel or repossess the sale to release it.', 409],
                unit_has_no_station: ['Set where this unit is stocked before moving it.', 409],
                same_station: ['The unit is already at that station.', 409],
                transfer_not_open: ['That transfer was already received or cancelled.', 409],
                unit_not_in_inspection: ['That unit is not waiting for inspection.', 409],
                open_faults: ['Resolve the open faults on this unit before passing it, or send it for repair.', 409],
                already_deployed: ['This appliance is already recorded as received.', 409],
                invalid_deployment_step: ['That step does not follow from where this delivery is now.', 409],
                invalid_deployment_date: ['Choose a delivery date from today onwards, or a received date between the sale and today.', 400],
                receiver_required: ['Enter the name of the person who received the appliance.', 400],
                serial_mismatch: ['That serial number is not the unit on this sale.', 409],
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

export async function listApplianceNoticeActivity() {
    const { data, error } = await adminClient.from('pue_appliance_sale_events')
        .select('id,sale_id,kind,created_at,notified_at,pue_appliance_sales!inner(pue_appliances(serial_number))')
        .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(10);
    if (error) throw mapDbError(error);
    return data ?? [];
}

export async function getApplianceLifecycle(id: string) {
    uuid.parse(id);
    const { data, error } = await adminClient.from('pue_appliances').select(
        '*, pue_appliance_types(*), pue_sites(name), pue_appliance_stock_events(id,from_status,to_status,from_site_id,to_site_id,from_station_id,to_station_id,created_at), pue_appliance_sales(id,sale_type,status,total_minor,meter_id,contact_phone,created_at,ended_at,customers(full_name,name,customer_name,phone,email),pue_appliance_payments(amount_minor)), pue_appliance_faults(id,summary,severity,status,resolution,created_at,updated_at)',
    ).eq('id', id).maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw new PueApplianceError('appliance_not_found', 'That appliance unit does not exist.', 404);
    const unit = data as unknown as Record<string, unknown> & { pue_appliance_sales?: { customers: CustomerNames | null }[] };
    return { ...unit, pue_appliance_sales: (unit.pue_appliance_sales ?? []).map(withCustomerName) };
}

export async function applianceStockSummary() {
    const count = async (status?: string) => {
        let query = adminClient.from('pue_appliances').select('id', { count: 'exact', head: true });
        if (status) query = query.eq('status', status);
        const { count: total, error } = await query;
        if (error) throw mapDbError(error);
        return total ?? 0;
    };
    const [total, inStock, sold, faulty, retired, inTransit, inspection] = await Promise.all([count(), count('in_stock'), count('sold'), count('faulty'), count('retired'), count('in_transit'), count('inspection')]);
    return { total, inStock, sold, faulty, retired, inTransit, inspection };
}

export async function createApplianceResource(resource: ApplianceResource, body: unknown, actorId: string) {
    const cfg = APPLIANCE_RESOURCES[resource];
    const input = cfg.create.parse(body) as Record<string, unknown>;
    if (resource === 'units') await requireKnownStations([input]);
    const { data, error } = await adminClient.from(cfg.table).insert({ ...toRow(input), created_by: actorId }).select('*').single();
    if (error) throw mapDbError(error);
    return data;
}

const unitImportRow = unitBase.pick({ typeId: true, serialNumber: true, siteId: true, stationId: true, notes: true }).extend({
    status: z.enum(['in_stock', 'faulty', 'retired']).default('in_stock'),
}).strict();
export const unitImportSchema = z.object({ rows: z.array(unitImportRow).min(1).max(500) }).strict();

/** Validated bulk insert. Duplicates are skipped and listed; an invalid row still rejects the batch. */
export async function importApplianceUnits(body: unknown, actorId: string) {
    const { rows } = unitImportSchema.parse(body);
    await requireKnownStations(rows);
    const serials = await readExistingValues(
        (from, to) => adminClient.from('pue_appliances').select('serial_number').order('id').range(from, to),
        'serial_number', mapDbError,
    );
    const { fresh, skipped } = splitDuplicates(rows, [{ label: 'Serial number', value: (row) => row.serialNumber, existing: serials }]);
    if (!fresh.length) return { imported: 0, items: [], skipped };
    const payload = fresh.map((row) => ({ ...toRow(row), created_by: actorId }));
    const { data, error } = await adminClient.from('pue_appliances').insert(payload).select('id, serial_number');
    if (error) throw mapDbError(error);
    return { imported: data?.length ?? 0, items: data ?? [], skipped };
}

/** Stock moves and inspections have their own recorded steps; a plain edit cannot skip them. */
export function assertUnitEdit(unit: { status: string; station_id: string | null }, input: Record<string, unknown>) {
    if ('stationId' in input && unit.station_id && input.stationId !== unit.station_id) {
        throw new PueApplianceError('use_transfer', 'Move stock with a station transfer, so dispatch and receipt are recorded.', 409);
    }
    if ('status' in input && input.status !== unit.status && ['sold', 'in_transit', 'inspection'].includes(unit.status)) {
        throw new PueApplianceError('status_locked', 'This unit’s status changes through its sale, transfer or inspection.', 409);
    }
}

export async function updateApplianceResource(resource: ApplianceResource, id: string, body: unknown) {
    const cfg = APPLIANCE_RESOURCES[resource];
    if (resource === 'categories') z.string().regex(/^[a-z][a-z0-9-]{1,39}$/).parse(id);
    else uuid.parse(id);
    const input = cfg.update.parse(body) as Record<string, unknown>;
    if (resource === 'units') await requireKnownStations([input]);
    let write = adminClient.from(cfg.table).update(toRow(input)).eq(resource === 'categories' ? 'key' : 'id', id);
    if (resource === 'units' && ('status' in input || 'stationId' in input)) {
        const { data: unit, error: unitError } = await adminClient.from('pue_appliances').select('status, station_id').eq('id', id).maybeSingle();
        if (unitError) throw mapDbError(unitError);
        if (!unit) throw new PueApplianceError('not_found', 'Record not found.', 404);
        assertUnitEdit(unit, input);
        write = write.eq('status', unit.status);
    }
    const { data, error } = await write.select('*').maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw new PueApplianceError('not_found', 'Record not found.', 404);
    return resource === 'categories' ? { ...data, id: data.key } : data;
}

// ── Beverly CRM customer lookup (read-only) ──────────────────────────────────────────────────────
export async function searchCustomers(q: string) {
    const safe = q.trim().replace(/[%_\\]/g, '');
    if (safe.length < 2) throw new PueApplianceError('query_too_short', 'Type at least 2 characters to search customers.', 400);
    const { data, error } = await adminClient.rpc('pue_search_metered_customers', { p_query: safe });
    if (error?.code === 'PGRST202') throw new PueApplianceError('account_meter_search_unavailable', 'Account meter search requires the pending PUE sale completion and agreement update.', 503);
    if (error) throw mapDbError(error);
    return data ?? [];
}

// ── Sales ───────────────────────────────────────────────────────────────────────────────────────
const methodEnum = z.enum(['cash', 'transfer', 'pos']);

export const sellSchema = z.object({
    priceBeforeVatMinor: money.optional(),
    contactPhone: z.string().trim().max(40).transform(normalizePhone).pipe(z.string().regex(/^\+[1-9][0-9]{7,14}$/, 'Enter a Nigerian phone number or include the country code.')).nullable().optional(),
    applianceId: uuid, customerId: uuid, meterId: text(1, 64), termsVersion: z.literal('pue-sale-v2'), saleType: z.enum(['full', 'instalment']),
    totalMinor: money.refine((v) => v > 0, 'The price must be more than zero.'), depositMinor: money.default(0), depositMethod: methodEnum.default('cash'),
    depositReference: optionalText(80), depositReceiptPath: optionalText(200), depositReceived: z.boolean().optional(),
    termMonths: z.number().int().min(2).max(37).nullable().optional(),
    depositOn: z.iso.date().nullable().optional(), overdueAction: z.enum(['manual', 'notify', 'disconnect']).default('manual'),
    graceDays: z.number().int().min(0).max(60).default(5),
}).strict()
    .refine((v) => v.depositMinor <= v.totalMinor, { message: 'The deposit cannot be more than the price.', path: ['depositMinor'] })
    // A full sale is paid in one go: the whole price, or nothing taken yet.
    .refine((v) => v.saleType === 'instalment' || v.depositMinor === 0 || v.depositMinor === v.totalMinor, { message: 'A full sale takes the whole price, or no deposit.', path: ['depositMinor'] })
    .refine((v) => v.saleType !== 'instalment' || (v.termMonths && v.depositOn), { message: 'Choose a term and deposit date.', path: ['termMonths'] })
    // The deposit is month 1 of the plan, so something must be left for the later months.
    .refine((v) => v.saleType !== 'instalment' || (v.depositMinor > 0 && v.depositMinor < v.totalMinor), { message: 'Enter a deposit above zero and below the price.', path: ['depositMinor'] });

export const paymentSchema = z.object({ amountMinor: money.refine((v) => v > 0, 'The amount must be more than zero.'), method: methodEnum, reference: optionalText(80), receiptPath: optionalText(200), note: optionalText(300), received: z.boolean().optional() }).strict();
export const scheduledPaymentSchema = z.object({
    instalmentIds: z.array(uuid).min(1).max(36), method: methodEnum, reference: optionalText(80),
    receiptPath: optionalText(500), note: optionalText(300), received: z.boolean().optional(),
}).strict();
export const endSaleSchema = z.object({ outcome: z.enum(['repossessed', 'cancelled']), reason: text(3, 200) }).strict();
export const recoveryCaseSchema = z.object({
    caseType: z.enum(['overdue', 'cancellation', 'repossession']), reason: text(3, 500),
    promisedOn: z.iso.date().nullable().optional(), visitOn: z.iso.date().nullable().optional(),
}).strict();
export const recoveryStatusSchema = z.enum(['open', 'contacted', 'promised', 'scheduled', 'resolved', 'cancelled']);
export const recoveryUpdateSchema = z.object({
    status: recoveryStatusSchema,
    promisedOn: z.iso.date().nullable().optional(), visitOn: z.iso.date().nullable().optional(), resolution: optionalText(500),
}).strict()
    .refine((v) => v.status !== 'resolved' || Boolean(v.resolution), { message: 'Record the resolution.', path: ['resolution'] })
    .refine((v) => v.status !== 'promised' || Boolean(v.promisedOn), { message: 'Choose the promised payment date.', path: ['promisedOn'] })
    .refine((v) => v.status !== 'scheduled' || Boolean(v.visitOn), { message: 'Choose the visit date.', path: ['visitOn'] });
export const meterActionSchema = z.object({ action: z.enum(['disconnect', 'reconnect']), reason: text(3, 500), source: z.enum(['manual', 'automation']).default('manual') }).strict();

export function requireIdempotencyKey(value: unknown): string {
    if (typeof value === 'string' && value.length >= 8 && value.length <= 120) return value;
    throw new PueApplianceError('idempotency_key_required', 'Send an Idempotency-Key header (8 to 120 characters).', 400);
}

export async function sellAppliance(body: unknown, actorId: string) {
    const input = sellSchema.parse(body);
    if (input.depositMinor > 0) {
        await requireManualPaymentEvidence(input.applianceId, {
            method: input.depositMethod, received: input.depositReceived,
            reference: input.depositReference, receiptPath: input.depositReceiptPath,
        });
    }
    await requireVatTotal(input.applianceId, input.totalMinor, input.priceBeforeVatMinor);
    const { data, error } = await adminClient.rpc('pue_register_flexible_appliance_sale', {
        p_appliance_id: input.applianceId, p_customer_id: input.customerId, p_meter_id: input.meterId, p_sale_type: input.saleType,
        p_total_minor: input.totalMinor, p_deposit_minor: input.depositMinor, p_deposit_method: input.depositMethod, p_actor: actorId,
        p_term_months: input.saleType === 'instalment' ? input.termMonths : null,
        p_deposit_on: input.saleType === 'instalment' ? input.depositOn : null,
        p_overdue_action: input.overdueAction, p_grace_days: input.graceDays,
        p_contact_phone: input.contactPhone ?? null, p_terms_version: input.termsVersion,
        p_deposit_reference: input.depositReference ?? null, p_deposit_receipt_path: input.depositReceiptPath ?? null,
    });
    if (error) throw mapDbError(error);
    return data;
}

/** Only an item with VAT added on top needs checking, so nothing else is read while VAT is off. */
async function requireVatTotal(applianceId: string, totalMinor: number, priceBeforeVatMinor: number | undefined) {
    const settings = await getPueVatSettings();
    if (!settings.enabled) return;
    const { data, error } = await adminClient.from('pue_appliances').select('pue_appliance_types(vat_mode)').eq('id', applianceId).maybeSingle();
    if (error) throw mapDbError(error);
    const type = (data as { pue_appliance_types?: { vat_mode?: VatMode } | null } | null)?.pue_appliance_types;
    assertVatTotal(type?.vat_mode ?? 'none', settings, totalMinor, priceBeforeVatMinor);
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
    await requireManualPaymentEvidence(saleId, input);
    const { data, error } = await adminClient.rpc('pue_record_scheduled_appliance_payment', {
        p_sale_id: saleId, p_instalment_ids: input.instalmentIds, p_method: input.method,
        p_reference: input.reference ?? null, p_receipt_path: input.receiptPath ?? null,
        p_note: input.note ?? null, p_key: key, p_actor: actorId,
    });
    if (error) throw mapDbError(error);
    return data;
}

const RECEIPT_BUCKET = 'pue-payment-receipts';

async function requireManualPaymentEvidence(recordId: string, input: Pick<z.infer<typeof paymentSchema>, 'method' | 'received' | 'reference' | 'receiptPath'>) {
    if (input.method !== 'cash') {
        if (!input.received) throw new PueApplianceError('payment_confirmation_required', 'Confirm that the payment was received.', 400);
        if (!input.reference && !input.receiptPath) throw new PueApplianceError('payment_evidence_required', 'Enter a payment reference or upload a receipt.', 400);
    }
    if (!input.receiptPath) return;
    const [folder, filename, ...extra] = input.receiptPath.split('/');
    if (folder !== recordId || !filename || extra.length) {
        throw new PueApplianceError('invalid_receipt', 'Choose a receipt for this payment.', 400);
    }
    const { error } = await adminClient.storage.from(RECEIPT_BUCKET).info(input.receiptPath);
    if (error) {
        if ('statusCode' in error && ['404', '400'].includes(String(error.statusCode))) {
            throw new PueApplianceError('invalid_receipt', 'Upload a receipt for this sale before recording payment.', 400);
        }
        throw mapDbError(error);
    }
}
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
    await requireManualPaymentEvidence(saleId, input);
    const { data, error } = await adminClient.rpc('pue_record_appliance_balance', {
        p_sale_id: saleId, p_amount_minor: input.amountMinor, p_method: input.method,
        p_reference: input.reference ?? null, p_receipt_path: input.receiptPath ?? null,
        p_note: input.note ?? null, p_key: key, p_actor: actorId,
    });
    if (error) throw mapDbError(error);
    return data;
}

export async function resumeApplianceSale(id: string, body: unknown, actorId: string) {
    uuid.parse(id);
    const { reason } = z.object({ reason: text(3, 200) }).strict().parse(body);
    const { data, error } = await adminClient.rpc('pue_resume_appliance_sale', { p_sale_id: id, p_reason: reason, p_actor: actorId });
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

/** CRM records may carry the name in any of three columns. */
type CustomerNames = { full_name?: string | null; name?: string | null; customer_name?: string | null };
export function namedCustomer<T extends CustomerNames>(customer: T | null | undefined) {
    return customer ? { ...customer, full_name: customer.full_name || customer.name || customer.customer_name || null } : null;
}

const withCustomerName = <T extends { customers?: CustomerNames | null }>(sale: T) => ({ ...sale, customers: namedCustomer(sale.customers) });

export async function updateSaleContact(saleId: string, body: unknown) {
    uuid.parse(saleId);
    const { contactEmail } = z.object({ contactEmail: emailAddress.nullable() }).strict().parse(body);
    const { data, error } = await adminClient.from('pue_appliance_sales').update({ contact_email: contactEmail }).eq('id', saleId).select('id').maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw new PueApplianceError('sale_not_found', 'That sale does not exist.', 404);
}

const SALE_SELECT = '*, customers(full_name, name, customer_name, phone, email, status), pue_appliances(serial_number, type_id, pue_appliance_types(name, category)), pue_appliance_payments(amount_minor), pue_appliance_instalments(id, instalment_number, due_on, amount_minor, paid_minor, status)';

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
        .or(`full_name.ilike.%${search}%,name.ilike.%${search}%,customer_name.ilike.%${search}%,phone.ilike.%${search}%`, { referencedTable: 'customer_match' })
        .ilike('unit_match.serial_number', `%${search}%`)
        .or(`customer_match.not.is.null,unit_match.not.is.null,meter_id.ilike.%${search}%,station_id.ilike.%${search}%`);
    if (opts.typeId) query = query.eq('type_match.type_id', uuid.parse(opts.typeId));
    if (overdue) query = query.eq('status', 'active').eq('overdue_match.status', 'scheduled')
        .lt('overdue_match.due_on', new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Lagos' }).format(new Date()));
    const { data, error, count } = await query;
    if (error) throw mapDbError(error);
    const items = ((data ?? []) as unknown as (SaleRow & { customers: CustomerNames | null })[])
        .map((row) => withBalance({ ...row, customers: namedCustomer(row.customers) }));
    return { items, total: count ?? 0 };
}

export async function getApplianceSale(id: string) {
    uuid.parse(id);
    const { data, error } = await adminClient.from('pue_appliance_sales')
        .select('*, customers(id, full_name, name, customer_name, phone, email, status), pue_appliances(serial_number, pue_appliance_types(name, category)), pue_appliance_payments(id, amount_minor, method, reference, receipt_path, note, created_at, paid_on, idempotency_key, pue_appliance_payment_allocations(instalment_id, amount_minor)), pue_appliance_instalments(id, instalment_number, due_on, amount_minor, paid_minor, status, paid_at), pue_appliance_recovery_cases(*), pue_appliance_meter_actions(*), pue_appliance_sale_events(id,kind,reason,created_at,notified_at)')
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
        paid_on: string | null;
        idempotency_key: string;
        pue_appliance_payment_allocations: { instalment_id: string; amount_minor: number }[];
    }
    const row = data as unknown as SaleRow;
    const payments = [...((row.pue_appliance_payments ?? []) as PaymentDetail[])].sort((a, b) => a.created_at.localeCompare(b.created_at));
    const paymentsWithUrls = await Promise.all(payments.map(async ({ idempotency_key, ...payment }) => {
        const path = payment.receipt_path as string | null;
        const [folder, filename, ...extra] = path?.split('/') ?? [];
        const isDeposit = idempotency_key === `deposit:${id}`;
        if (!path || !filename || extra.length || (folder !== id && !(isDeposit && folder === data.appliance_id))) {
            return { ...payment, receiptUrl: null };
        }
        const { data: signed } = await adminClient.storage.from(RECEIPT_BUCKET).createSignedUrl(path, 300);
        return { ...payment, receiptUrl: signed?.signedUrl ?? null };
    }));
    const { data: accountMeters, error: accountError } = await adminClient.rpc('pue_management_account_meters').eq('customer_id', data.customer_id).order('meter_id');
    if (accountError) throw mapDbError(accountError);
    return { ...withBalance(row), customers: namedCustomer(row.customers as CustomerNames | null), accountMeters: (accountMeters ?? []).map((link: { meter_id: string }) => link.meter_id), payments: paymentsWithUrls };
}

export async function createRecoveryCase(saleId: string, body: unknown, actorId: string) {
    uuid.parse(saleId); const input = recoveryCaseSchema.parse(body);
    const { data, error } = await adminClient.from('pue_appliance_recovery_cases').insert({ sale_id: saleId, case_type: input.caseType, reason: input.reason, promised_on: input.promisedOn ?? null, visit_on: input.visitOn ?? null, created_by: actorId }).select('*').single();
    if (error) throw mapDbError(error); return data;
}
export async function listApplianceRecoveryCases(opts: { limit: number; offset: number; status?: string }) {
    const query = adminClient.from('pue_appliance_recovery_cases')
        .select('id,sale_id,case_type,status,reason,promised_on,visit_on,pue_appliance_sales(customers(full_name,name,customer_name),pue_appliances(serial_number))', { count: 'exact' })
        .order('created_at', { ascending: false }).order('id').range(opts.offset, opts.offset + opts.limit - 1);
    if (opts.status) query.eq('status', recoveryStatusSchema.parse(opts.status));
    else query.in('status', ['open', 'contacted', 'promised', 'scheduled']);
    const { data, count, error } = await query;
    if (error) throw mapDbError(error);
    const rows = (data ?? []) as unknown as { pue_appliance_sales: { customers: CustomerNames | null } | null }[];
    return { items: rows.map((row) => ({ ...row, pue_appliance_sales: row.pue_appliance_sales && withCustomerName(row.pue_appliance_sales) })), total: count ?? 0 };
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
export const faultUpdateSchema = z.object({ status: z.enum(['open', 'in_progress', 'resolved']), resolution: optionalText(500), assignedTo: z.string().max(64).nullable().optional() }).strict()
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

export async function updateFault(id: string, body: unknown, technicians: { id: string; name: string }[] = []) {
    uuid.parse(id);
    const input = faultUpdateSchema.parse(body);
    const technician = input.assignedTo ? technicians.find((t) => t.id === input.assignedTo) : null;
    if (input.assignedTo && !technician) throw new PueApplianceError('unknown_technician', 'Choose a staff member to assign.', 400);
    const assignment = input.assignedTo === undefined ? {} : { assigned_to: input.assignedTo, assigned_name: technician?.name ?? null };
    const { data, error } = await adminClient.from('pue_appliance_faults')
        .update({ ...assignment, status: input.status, resolution: input.status === 'resolved' ? input.resolution : null, resolved_at: input.status === 'resolved' ? new Date().toISOString() : null })
        .eq('id', id).select('*').maybeSingle();
    if (error) throw mapDbError(error);
    if (!data) throw new PueApplianceError('not_found', 'Record not found.', 404);
    return data;
}
