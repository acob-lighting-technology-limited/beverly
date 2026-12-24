/**
 * Gift campaign audience: which meters would receive a gift, and why each excluded meter was left out.
 *
 * Sources (all read-only, all verified against the live schema in Phase 0):
 *   purchased_recently  purchase_orders (status delivered) within N days
 *   reporting_recently  daily_meter_readings with a reading within N days  (presence of a reading only;
 *                       the inverted DailyDataMeter flags are never read)
 *   all_known_meters    every distinct meter in daily_meter_readings
 *   manual_list         meter ids supplied by staff, resolved against the same two tables
 * Customer details join on customers.upstream_id = purchase_orders.customer_id = daily_meter_readings.customer_id.
 * Tariffs come from account_bindings (active) or the latest delivered purchase.
 *
 * Nothing here talks to an OEM or writes anything.
 */
import crypto from 'node:crypto';
import { adminClient } from '../db/supabase.js';
import { isDirectCreditMeter } from './vending-strategy.js';
import { loadTariffPrices, type TariffPriceLookup } from './gift-pricing.js';

export type GiftAudienceSource = 'purchased_recently' | 'reporting_recently' | 'all_known_meters' | 'manual_list';

export interface GiftAudienceConfig {
    source: GiftAudienceSource;
    purchasedWithinDays?: number | null;
    reportingWithinDays?: number | null;
    stationScope: 'all' | 'selected';
    stationIds: string[];
    manualMeterIds?: string[];
}

export interface GiftCandidate {
    meterId: string;
    customerId: string | null;
    customerName: string | null;
    stationId: string | null;
    tariffId: string | null;
    oemKey: string | null;
    oemInstallationId: string | null;
    meterType: 'single_phase' | 'three_phase' | null;
    phone: string | null;
    email: string | null;
    locale: 'en' | 'yo' | 'ha' | 'ig';
}

export type GiftExclusionReason =
    | 'no_station' | 'no_tariff' | 'tariff_unpriced' | 'tariff_ambiguous'
    | 'direct_credit_unsupported' | 'open_fraud_block' | 'manual_meter_not_found';

export interface ClassifyContext {
    prices: TariffPriceLookup;
    fraudBlockedMeters: ReadonlySet<string>;
}

export function classifyCandidate(candidate: GiftCandidate, ctx: ClassifyContext): GiftExclusionReason | null {
    if (!candidate.stationId) return 'no_station';
    if (isDirectCreditMeter({ oemId: candidate.oemKey })) return 'direct_credit_unsupported';
    if (ctx.fraudBlockedMeters.has(candidate.meterId)) return 'open_fraud_block';
    if (!candidate.tariffId) return 'no_tariff';
    const price = ctx.prices.get(candidate.tariffId.toUpperCase().trim());
    if (!price) return 'tariff_unpriced';
    if ('error' in price) return price.error;
    return null;
}

/** Deterministic fingerprint of the exact list an approver reviews. Any change to meters or amount changes it. */
export function dryRunHash(input: { kwhPerMeter: number; meterIds: string[]; pilotMeterIds: string[] }): string {
    const body = JSON.stringify({
        kwh: Number(input.kwhPerMeter.toFixed(3)),
        meters: [...input.meterIds].sort(),
        pilot: [...input.pilotMeterIds].sort(),
    });
    return crypto.createHash('sha256').update(body).digest('hex');
}

/**
 * Pick the pilot meters: spread across stations first (one per station before a second from any),
 * then by a stable hash so the same list always yields the same pilot.
 */
export function pickPilotMeters(included: Array<{ meterId: string; stationId: string | null }>, size: number): string[] {
    const ranked = [...included].sort((a, b) => stableRank(a.meterId).localeCompare(stableRank(b.meterId)));
    const picked: string[] = [];
    const seenStations = new Set<string>();
    for (const row of ranked) {
        if (picked.length >= size) break;
        const station = row.stationId ?? '';
        if (seenStations.has(station)) continue;
        seenStations.add(station);
        picked.push(row.meterId);
    }
    for (const row of ranked) {
        if (picked.length >= size) break;
        if (!picked.includes(row.meterId)) picked.push(row.meterId);
    }
    return picked;
}

const stableRank = (meterId: string) => crypto.createHash('sha256').update(`gift-pilot:${meterId}`).digest('hex');

const hasContact = (value: string | null, min = 8) => Boolean(value && value.replace(/\D/g, '').length >= min);

async function pages<T>(table: string, columns: string, build: (q: any) => any): Promise<T[]> {
    const rows: T[] = [];
    for (let from = 0; ; from += 1000) {
        const { data, error } = await build(adminClient.from(table).select(columns)).range(from, from + 999);
        if (error) throw new Error(`${table} read failed: ${error.message}`);
        rows.push(...((data ?? []) as T[]));
        if (!data || data.length < 1000) break;
        if (from > 200_000) throw new Error(`${table} read exceeded the safety limit.`);
    }
    return rows;
}

const sinceIso = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const sinceDate = (days: number) => sinceIso(days).slice(0, 10);

interface RawMeter {
    meterId: string;
    customerId: string | null;
    customerName: string | null;
    stationId: string | null;
    tariffId: string | null;
    oemKey: string | null;
    oemInstallationId: string | null;
    meterType: 'single_phase' | 'three_phase' | null;
}

async function loadFromPurchases(withinDays: number): Promise<RawMeter[]> {
    const rows = await pages<any>('purchase_orders', 'meter_id, customer_id, customer_name, station_id, tariff_id, oem_id, meter_type, created_at',
        (q) => q.eq('status', 'delivered').gte('created_at', sinceIso(withinDays)).order('created_at', { ascending: false }));
    const byMeter = new Map<string, RawMeter>();
    for (const r of rows) {
        if (byMeter.has(r.meter_id)) continue; // newest first
        byMeter.set(r.meter_id, {
            meterId: String(r.meter_id), customerId: r.customer_id ?? null, customerName: r.customer_name ?? null,
            stationId: r.station_id ?? null, tariffId: r.tariff_id ?? null, oemKey: r.oem_id ?? null,
            oemInstallationId: null, meterType: r.meter_type ?? null,
        });
    }
    return [...byMeter.values()];
}

async function loadFromReadings(withinDays: number | null, onlyMeters?: string[]): Promise<RawMeter[]> {
    const rows = await pages<any>('daily_meter_readings', 'meter_id, customer_id, customer_name, station_id, oem_installation_id, reading_date',
        (q) => {
            let query = q.order('reading_date', { ascending: false });
            if (withinDays) query = query.gte('reading_date', sinceDate(withinDays));
            if (onlyMeters) query = query.in('meter_id', onlyMeters);
            return query;
        });
    const byMeter = new Map<string, RawMeter>();
    for (const r of rows) {
        if (byMeter.has(r.meter_id)) continue;
        byMeter.set(r.meter_id, {
            meterId: String(r.meter_id), customerId: r.customer_id ?? null, customerName: r.customer_name ?? null,
            stationId: r.station_id ?? null, tariffId: null, oemKey: null,
            oemInstallationId: r.oem_installation_id ?? null, meterType: null,
        });
    }
    return [...byMeter.values()];
}

async function loadTariffBindings(meterIds: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (let i = 0; i < meterIds.length; i += 200) {
        const { data, error } = await adminClient.from('account_bindings').select('meter_id, tariff_id, updated_at')
            .in('meter_id', meterIds.slice(i, i + 200)).eq('status', 'active').not('tariff_id', 'is', null)
            .order('updated_at', { ascending: false });
        if (error) throw new Error(`account_bindings read failed: ${error.message}`);
        for (const r of (data ?? []) as Array<{ meter_id: string; tariff_id: string }>) if (!out.has(r.meter_id)) out.set(r.meter_id, r.tariff_id);
    }
    return out;
}

async function loadContacts(customerIds: string[]) {
    const contacts = new Map<string, { phone: string | null; email: string | null; name: string | null; userId: string | null }>();
    for (let i = 0; i < customerIds.length; i += 200) {
        const { data, error } = await adminClient.from('customers').select('upstream_id, name, phone, email, user_id, auth_user_id')
            .in('upstream_id', customerIds.slice(i, i + 200));
        if (error) throw new Error(`customers read failed: ${error.message}`);
        for (const r of (data ?? []) as any[]) {
            contacts.set(String(r.upstream_id), {
                phone: hasContact(r.phone) ? String(r.phone) : null,
                email: r.email ? String(r.email) : null,
                name: r.name ?? null,
                userId: r.user_id ?? r.auth_user_id ?? null,
            });
        }
    }
    return contacts;
}

async function loadLocales(userIds: string[]): Promise<Map<string, 'en' | 'yo' | 'ha' | 'ig'>> {
    const out = new Map<string, 'en' | 'yo' | 'ha' | 'ig'>();
    for (let i = 0; i < userIds.length; i += 200) {
        const { data, error } = await adminClient.from('user_locale_preferences').select('user_id, locale').in('user_id', userIds.slice(i, i + 200));
        if (error) throw new Error(`user_locale_preferences read failed: ${error.message}`);
        for (const r of (data ?? []) as Array<{ user_id: string; locale: string }>) {
            if (['en', 'yo', 'ha', 'ig'].includes(r.locale)) out.set(String(r.user_id), r.locale as 'en' | 'yo' | 'ha' | 'ig');
        }
    }
    return out;
}

async function loadFraudBlockedMeters(meterIds: string[]): Promise<Set<string>> {
    const out = new Set<string>();
    for (let i = 0; i < meterIds.length; i += 200) {
        const { data, error } = await adminClient.from('fraud_assessments').select('meter_id')
            .in('meter_id', meterIds.slice(i, i + 200)).eq('action', 'block').eq('resolved', false);
        if (error) throw new Error(`fraud_assessments read failed: ${error.message}`);
        for (const r of (data ?? []) as Array<{ meter_id: string }>) out.add(String(r.meter_id));
    }
    return out;
}

export interface GiftAudienceResult {
    included: GiftCandidate[];
    excluded: Array<{ candidate: GiftCandidate; reason: GiftExclusionReason }>;
    notInScope: number;
    pricePerKwhByTariff: Map<string, number>;
}

export async function resolveGiftAudience(config: GiftAudienceConfig): Promise<GiftAudienceResult> {
    let raw: RawMeter[];
    switch (config.source) {
        case 'purchased_recently':
            if (!config.purchasedWithinDays) throw new Error('purchasedWithinDays is required.');
            raw = await loadFromPurchases(config.purchasedWithinDays);
            break;
        case 'reporting_recently':
            if (!config.reportingWithinDays) throw new Error('reportingWithinDays is required.');
            raw = await loadFromReadings(config.reportingWithinDays);
            break;
        case 'all_known_meters':
            raw = await loadFromReadings(null);
            break;
        case 'manual_list': {
            const wanted = [...new Set((config.manualMeterIds ?? []).map((m) => m.trim()).filter(Boolean))];
            if (wanted.length === 0) throw new Error('manualMeterIds is required.');
            const found = new Map((await loadFromReadings(null, wanted)).map((m) => [m.meterId, m]));
            for (const m of await loadFromPurchases(3650)) if (wanted.includes(m.meterId)) found.set(m.meterId, { ...found.get(m.meterId), ...m });
            raw = wanted.map((id) => found.get(id) ?? { meterId: id, customerId: null, customerName: null, stationId: null, tariffId: null, oemKey: null, oemInstallationId: null, meterType: null });
            break;
        }
    }

    const stationFilter = config.stationScope === 'selected' ? new Set(config.stationIds) : null;
    const inScope = raw.filter((m) => !stationFilter || (m.stationId && stationFilter.has(m.stationId)));
    const notInScope = raw.length - inScope.length;

    const meterIds = inScope.map((m) => m.meterId);
    const [bindings, fraudBlocked] = await Promise.all([loadTariffBindings(meterIds), loadFraudBlockedMeters(meterIds)]);
    const customerIds = [...new Set(inScope.map((m) => m.customerId).filter((id): id is string => Boolean(id)))];
    const contacts = await loadContacts(customerIds);
    const locales = await loadLocales([...new Set([...contacts.values()].map((c) => c.userId).filter((id): id is string => Boolean(id)))]);

    const candidates: GiftCandidate[] = inScope.map((m) => {
        const contact = m.customerId ? contacts.get(m.customerId) : undefined;
        return {
            meterId: m.meterId, customerId: m.customerId,
            customerName: m.customerName ?? contact?.name ?? null,
            stationId: m.stationId, tariffId: bindings.get(m.meterId) ?? m.tariffId,
            oemKey: m.oemKey, oemInstallationId: m.oemInstallationId, meterType: m.meterType,
            phone: contact?.phone ?? null, email: contact?.email ?? null,
            locale: (contact?.userId && locales.get(contact.userId)) || 'en',
        };
    });

    const prices = await loadTariffPrices(candidates.map((c) => c.tariffId).filter((t): t is string => Boolean(t)));
    const included: GiftCandidate[] = [];
    const excluded: GiftAudienceResult['excluded'] = [];
    for (const candidate of candidates) {
        const reason = classifyCandidate(candidate, { prices, fraudBlockedMeters: fraudBlocked });
        if (reason) excluded.push({ candidate, reason }); else included.push(candidate);
    }
    const pricePerKwhByTariff = new Map<string, number>();
    for (const [id, p] of prices) if ('pricePerKwh' in p) pricePerKwhByTariff.set(id, p.pricePerKwh);
    return { included, excluded, notInScope, pricePerKwhByTariff };
}
