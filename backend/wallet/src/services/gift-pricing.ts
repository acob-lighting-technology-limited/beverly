/**
 * Gift campaign pricing: turns a kWh gift into the energy amount the OEM token call needs.
 *
 * A gift is not a purchase, so no VAT is charged. Existing vends pass the ENERGY amount (VAT excluded) to
 * generateCreditToken, so a gift passes energy minor units too: round(kWh x NGN/kWh x 100).
 *
 * Unlike token-engine's resolveTariffPricing, there is NO silent default price. A tariff with no price row
 * (or an ambiguous one) is refused, so a gift is never sized from a guessed rate.
 */
import { adminClient } from '../db/supabase.js';

export class GiftPricingError extends Error {
    constructor(message: string, public code: string) {
        super(message);
        this.name = 'GiftPricingError';
    }
}

/** Largest gap between the kWh we asked for and the kWh the OEM reports before a gift is held for review. */
export const GIFT_UNITS_ABS_TOLERANCE_KWH = 0.02;
export const GIFT_UNITS_REL_TOLERANCE = 0.005;

export function energyMinorForKwh(kwh: number, pricePerKwh: number): number {
    if (!Number.isFinite(kwh) || kwh <= 0) throw new GiftPricingError('kWh must be a positive number.', 'invalid_kwh');
    if (!Number.isFinite(pricePerKwh) || pricePerKwh <= 0) throw new GiftPricingError('Tariff price must be positive.', 'invalid_price');
    const minor = Math.round(kwh * pricePerKwh * 100);
    if (minor <= 0) throw new GiftPricingError('Gift is worth less than one kobo.', 'amount_too_small');
    return minor;
}

export function unitsForEnergyMinor(energyMinor: number, pricePerKwh: number): number {
    return Number((energyMinor / 100 / pricePerKwh).toFixed(4));
}

export function unitsWithinTolerance(reportedKwh: number, targetKwh: number): boolean {
    if (!Number.isFinite(reportedKwh) || !Number.isFinite(targetKwh)) return false;
    const allowed = Math.max(GIFT_UNITS_ABS_TOLERANCE_KWH, targetKwh * GIFT_UNITS_REL_TOLERANCE);
    return Math.abs(reportedKwh - targetKwh) <= allowed;
}

export type TariffPriceLookup = Map<string, { pricePerKwh: number } | { error: 'tariff_unpriced' | 'tariff_ambiguous' }>;

/** Read tariff prices from tariff_rate_history (same table and columns token-engine uses). */
export async function loadTariffPrices(tariffIds: string[]): Promise<TariffPriceLookup> {
    const ids = [...new Set(tariffIds.map((id) => String(id || '').toUpperCase().trim()).filter(Boolean))];
    const out: TariffPriceLookup = new Map();
    for (let from = 0; from < ids.length; from += 200) {
        const chunk = ids.slice(from, from + 200);
        const { data, error } = await adminClient
            .from('tariff_rate_history')
            .select('tariff_id, unit_price_ngn, effective_price_ngn')
            .in('tariff_id', chunk);
        if (error) throw new GiftPricingError(`Tariff prices could not be read: ${error.message}`, 'tariff_lookup_failed');
        const byId = new Map<string, Array<{ unit_price_ngn: unknown; effective_price_ngn: unknown }>>();
        for (const row of (data ?? []) as Array<{ tariff_id: string; unit_price_ngn: unknown; effective_price_ngn: unknown }>) {
            const key = String(row.tariff_id).toUpperCase().trim();
            byId.set(key, [...(byId.get(key) ?? []), row]);
        }
        for (const id of chunk) {
            const rows = byId.get(id) ?? [];
            if (rows.length === 0) { out.set(id, { error: 'tariff_unpriced' }); continue; }
            if (rows.length > 1) { out.set(id, { error: 'tariff_ambiguous' }); continue; }
            const row = rows[0]!;
            const unit = Number(row.unit_price_ngn);
            const price = Number(row.effective_price_ngn || row.unit_price_ngn);
            out.set(id, Number.isFinite(unit) && unit > 0 && Number.isFinite(price) && price > 0
                ? { pricePerKwh: price }
                : { error: 'tariff_unpriced' });
        }
    }
    return out;
}
