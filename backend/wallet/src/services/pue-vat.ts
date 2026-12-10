/**
 * PUE VAT: the on/off switch, the rate, and the arithmetic for appliance and bike sales.
 * Separate from the vending VAT policy (services/vat-policy.ts).
 *
 * A sale total is always what the customer pays. The VAT inside it is frozen onto the sale by the
 * database (migration 20261213110000); this module only checks what is about to be sold.
 * Used by: routes/pue-appliances.ts, services/pue-appliances.ts, services/pue-registry.ts.
 */
import { z } from 'zod';
import { adminClient } from '../db/supabase.js';

export type VatMode = 'none' | 'inclusive' | 'exclusive';
export interface PueVatSettings { enabled: boolean; rateBasisPoints: number }
export const vatMode = z.enum(['none', 'inclusive', 'exclusive']);
export const vatSettingsSchema = z.object({ enabled: z.boolean(), rateBasisPoints: z.number().int().min(0).max(10_000) }).strict()
    .refine((v) => !v.enabled || v.rateBasisPoints > 0, { message: 'Enter a VAT rate above zero before turning VAT on.', path: ['rateBasisPoints'] });

export class PueVatError extends Error {
    constructor(public code: string, message: string, public statusCode: number) { super(message); }
}

/** A price before VAT, with VAT added on top. Whole kobo, half rounds up. */
export function addVat(priceMinor: number, rateBasisPoints: number): number {
    return priceMinor + Math.round((priceMinor * rateBasisPoints) / 10_000);
}

/** The VAT inside an amount that already includes it. Matches the database trigger. */
export function vatInside(totalMinor: number, rateBasisPoints: number): number {
    return rateBasisPoints > 0 ? Math.round((totalMinor * rateBasisPoints) / (10_000 + rateBasisPoints)) : 0;
}

export async function getPueVatSettings(): Promise<PueVatSettings> {
    const { data, error } = await adminClient.from('pue_settings').select('key, value').in('key', ['vat_enabled', 'vat_rate_basis_points']);
    if (error) throw new PueVatError('vat_settings_unavailable', 'VAT settings are unavailable. Try again shortly.', 503);
    const values = new Map((Array.isArray(data) ? data : []).map((row: { key: string; value: unknown }) => [row.key, row.value]));
    const rate = Number(values.get('vat_rate_basis_points') ?? 0);
    return { enabled: values.get('vat_enabled') === true, rateBasisPoints: Number.isInteger(rate) ? rate : 0 };
}

export async function updatePueVatSettings(body: unknown, actorId: string): Promise<PueVatSettings> {
    const settings = vatSettingsSchema.parse(body);
    const stamp = { updated_by: actorId, updated_at: new Date().toISOString() };
    // One statement, so the switch and the rate change together or not at all.
    const { error } = await adminClient.from('pue_settings').upsert([
        { key: 'vat_enabled', value: settings.enabled, ...stamp },
        { key: 'vat_rate_basis_points', value: settings.rateBasisPoints, ...stamp },
    ], { onConflict: 'key' });
    if (error) throw new PueVatError('vat_settings_unavailable', 'VAT settings could not be saved. Try again shortly.', 503);
    return settings;
}

/**
 * For an item with VAT added on top, the total must be the entered price plus VAT at today's rate.
 * Refuses a sale made from a screen that did not add it, or that was open while the rate changed.
 */
export function assertVatTotal(mode: VatMode, settings: PueVatSettings, totalMinor: number, priceBeforeVatMinor: number | undefined): void {
    if (!settings.enabled || mode !== 'exclusive') return;
    if (priceBeforeVatMinor === undefined || addVat(priceBeforeVatMinor, settings.rateBasisPoints) !== totalMinor) {
        throw new PueVatError('vat_total_mismatch', 'VAT has changed for this item. Reload the page and check the total.', 409);
    }
}
