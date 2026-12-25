import { describe, expect, it, vi } from 'vitest';

vi.mock('../../db/supabase.js', () => ({ adminClient: { from: () => { throw new Error('db must not be touched by pure rules'); } } }));

import { energyMinorForKwh, GiftPricingError, unitsForEnergyMinor, unitsWithinTolerance } from '../gift-pricing.js';
import { assertTransition, canTransition, GiftStateError, retryDelayMinutes } from '../gift-state.js';
import { classifyCandidate, dryRunHash, pickPilotMeters, type GiftCandidate } from '../gift-audience.js';
import { renderGiftMessage, SMS_MAX_CHARS, TRANSLATIONS } from '../gift-notify.js';
import ExcelJS from 'exceljs';
import { PDFDocument } from 'pdf-lib';
import { buildCampaignPdf } from '../gift-pdf.js';
import { buildCampaignWorkbook, buildVendorWorkbook } from '../gift-workbook.js';

const candidate = (over: Partial<GiftCandidate> = {}): GiftCandidate => ({
    meterId: 'M1', customerId: 'C1', customerName: 'Ada Obi', stationId: 'S1', tariffId: 'T1', oemKey: null, oemInstallationId: null,
    meterType: 'single_phase', phone: null, email: null, locale: 'en', ...over,
});
const prices = (entries: Record<string, { pricePerKwh: number } | { error: 'tariff_unpriced' | 'tariff_ambiguous' }>) => new Map(Object.entries(entries));

describe('gift pricing', () => {
    it('prices energy as kWh x NGN/kWh in minor units, with no VAT', () => {
        expect(energyMinorForKwh(5, 100)).toBe(50_000);
        expect(energyMinorForKwh(2.5, 180.4)).toBe(45_100);
        expect(unitsForEnergyMinor(50_000, 100)).toBe(5);
    });
    it('refuses zero, negative and non-finite amounts instead of guessing', () => {
        for (const kwh of [0, -1, NaN, Infinity]) expect(() => energyMinorForKwh(kwh, 100)).toThrow(GiftPricingError);
        for (const price of [0, -5, NaN]) expect(() => energyMinorForKwh(5, price)).toThrow(GiftPricingError);
        expect(() => energyMinorForKwh(0.00001, 1)).toThrow(/less than one kobo/);
    });
    it('accepts a reported kWh within tolerance and holds anything else', () => {
        expect(unitsWithinTolerance(5, 5)).toBe(true);
        expect(unitsWithinTolerance(5.01, 5)).toBe(true);
        expect(unitsWithinTolerance(4.5, 5)).toBe(false);
        expect(unitsWithinTolerance(11.4, 5)).toBe(false);
        expect(unitsWithinTolerance(NaN, 5)).toBe(false);
        expect(unitsWithinTolerance(1000.4, 1000)).toBe(true);   // 0.5% of a large gift
        expect(unitsWithinTolerance(1010, 1000)).toBe(false);
    });
});

describe('gift state machine', () => {
    it('only allows the documented path, and the pilot cannot be skipped', () => {
        expect(canTransition('draft', 'dry_run_ready')).toBe(true);
        expect(canTransition('approved', 'pilot_running')).toBe(true);
        expect(canTransition('approved', 'running')).toBe(false);
        expect(canTransition('draft', 'approved')).toBe(false);
        expect(canTransition('dry_run_ready', 'approved')).toBe(false);
        expect(canTransition('pilot_review', 'running')).toBe(true);
        expect(canTransition('pilot_running', 'running')).toBe(false);
    });
    it('treats completed, cancelled and killed as final', () => {
        for (const from of ['completed', 'cancelled', 'killed'] as const) {
            for (const to of ['running', 'paused', 'draft', 'approved'] as const) expect(canTransition(from, to)).toBe(false);
        }
        expect(() => assertTransition('killed', 'running')).toThrow(GiftStateError);
    });
    it('backs off 2, 10 then 30 minutes', () => {
        expect([1, 2, 3, 9].map(retryDelayMinutes)).toEqual([2, 10, 30, 30]);
    });
});

describe('gift audience rules', () => {
    const ok = { prices: prices({ T1: { pricePerKwh: 100 } }), fraudBlockedMeters: new Set<string>() };
    it('includes a priced, located meter', () => expect(classifyCandidate(candidate(), ok)).toBeNull());
    it('excludes with a specific reason, never silently', () => {
        expect(classifyCandidate(candidate({ stationId: null }), ok)).toBe('no_station');
        expect(classifyCandidate(candidate({ tariffId: null }), ok)).toBe('no_tariff');
        expect(classifyCandidate(candidate({ tariffId: 'T9' }), ok)).toBe('tariff_unpriced');
        expect(classifyCandidate(candidate(), { ...ok, prices: prices({ T1: { error: 'tariff_ambiguous' } }) })).toBe('tariff_ambiguous');
        expect(classifyCandidate(candidate({ oemKey: 'sparkmeter' }), ok)).toBe('direct_credit_unsupported');
        expect(classifyCandidate(candidate(), { ...ok, fraudBlockedMeters: new Set(['M1']) })).toBe('open_fraud_block');
    });
    it('matches tariff ids case-insensitively', () => expect(classifyCandidate(candidate({ tariffId: 't1' }), ok)).toBeNull());

    it('fingerprints the exact list: order does not matter, any change does', () => {
        const base = { kwhPerMeter: 5, meterIds: ['A', 'B', 'C'], pilotMeterIds: ['A'] };
        const hash = dryRunHash(base);
        expect(dryRunHash({ ...base, meterIds: ['C', 'A', 'B'] })).toBe(hash);
        expect(dryRunHash({ ...base, meterIds: ['A', 'B'] })).not.toBe(hash);
        expect(dryRunHash({ ...base, kwhPerMeter: 6 })).not.toBe(hash);
        expect(dryRunHash({ ...base, pilotMeterIds: ['B'] })).not.toBe(hash);
    });
    it('picks pilot meters across stations first and is repeatable', () => {
        const meters = [
            { meterId: 'a1', stationId: 'S1' }, { meterId: 'a2', stationId: 'S1' }, { meterId: 'a3', stationId: 'S1' },
            { meterId: 'b1', stationId: 'S2' }, { meterId: 'c1', stationId: 'S3' },
        ];
        const pilot = pickPilotMeters(meters, 3);
        expect(pilot).toHaveLength(3);
        expect(new Set(pilot.map((id) => meters.find((m) => m.meterId === id)!.stationId)).size).toBe(3);
        expect(pickPilotMeters([...meters].reverse(), 3)).toEqual(pilot);
        expect(pickPilotMeters(meters.slice(0, 2), 3)).toHaveLength(2);
    });
});

describe('gift messages', () => {
    const vars = { name: 'Ada Obi', kwh: 5, meter: '0123', occasion: 'Christmas 2026' };
    it('fills the default template with first name, kWh, meter and occasion', () => {
        expect(renderGiftMessage(null, vars)).toBe('Hi Ada, Beverly has gifted 5 kWh to meter 0123 for Christmas 2026. Thank you for being with us.');
    });
    it('falls back to "there" when the name is unknown', () => expect(renderGiftMessage('Hi {name}', { ...vars, name: null })).toBe('Hi there'));
    it('drops unknown placeholders and never leaks braces', () => expect(renderGiftMessage('Hi {name} {secret} {kwh}', vars)).toBe('Hi Ada 5'));
    it('sends English to every locale until a reviewed translation exists', () => {
        expect(Object.keys(TRANSLATIONS)).toHaveLength(0);
        for (const locale of ['yo', 'ha', 'ig'] as const) expect(renderGiftMessage('Hi {name}', vars, locale)).toBe('Hi Ada');
    });
    it('keeps SMS inside the cap', () => expect(SMS_MAX_CHARS).toBe(320));
});

describe('gift Excel files', () => {
    const row = (over: Record<string, unknown>) => ({ meterId: '04700000001', customerName: 'Ada Obi', stationId: 'S1', status: 'delivered', pilot: false, dispatchedAt: '2026-12-24T18:53:00Z', deliveredAt: '2026-12-24T18:56:00Z', kwh: 5, receipt: '39026', attempts: 1, note: null, sms: 'not_sent', email: 'not_sent', ...over });
    const report: any = {
        generatedAt: '2026-12-25T06:00:00Z',
        campaign: { name: 'Christmas 2026', occasion: 'Christmas', status: 'completed', kwhPerMeter: 5, startedAt: null, finishedAt: null },
        recipients: [row({}), row({ meterId: 'M2', customerName: '=HYPERLINK("x")', status: 'review', note: 'remote_send_failed: Meter rejected the token.' }), row({ meterId: 'M3', customerName: null, stationId: 'S2' })],
    };
    const read = async (file: Buffer) => { const book = new ExcelJS.Workbook(); await book.xlsx.load(file as any); return book; };
    const text = (sheet: ExcelJS.Worksheet) => { const out: string[] = []; sheet.eachRow((r) => out.push((r.values as unknown[]).slice(1).join('|'))); return out; };

    it('lists only credited meters at the chosen station for a vendor, with meter numbers kept as text', async () => {
        const sheet = (await read(await buildVendorWorkbook(report, ['S1']))).getWorksheet('Gifted meters')!;
        const lines = text(sheet);
        expect(lines.join('\n')).toContain('Christmas 2026: meters that received a gift');
        expect(lines.some((l) => l.startsWith('S/N|Customer|Meter number|Station|kWh received|Date credited'))).toBe(true);
        expect(lines.some((l) => l.startsWith('1|Ada Obi|04700000001|S1|5|24 Dec 2026, 19:56'))).toBe(true);
        expect(lines.join('\n')).not.toMatch(/M2|M3/);
    });
    it('builds a PDF that pages long lists and survives characters the font cannot draw', async () => {
        const many = Array.from({ length: 80 }, (_v, i) => row({ meterId: `M${i}`, customerName: 'Ọlá Adébáyọ̀ ₦ 名' }));
        const file = await buildCampaignPdf({ ...report, complete: true, reconciliation: { balanced: true }, recipients: many });
        expect(file.subarray(0, 5).toString()).toBe('%PDF-');
        expect((await PDFDocument.load(file)).getPageCount()).toBeGreaterThan(2);
    });
    it('reports every meter with a readable status and reason, never as a formula', async () => {
        const book = await read(await buildCampaignWorkbook(report));
        const sheet = book.getWorksheet('All meters')!;
        const lines = text(sheet).join('\n');
        expect(lines).toContain('Needs review');
        expect(lines).toContain('Remote send failed: Meter rejected the token.');
        expect(lines).toContain('Name not on file');
        sheet.eachRow((r) => r.eachCell((c) => expect(c.type).not.toBe(ExcelJS.ValueType.Formula)));
        expect(text(book.getWorksheet('By station')!)).toEqual(['Station|Meters|Delivered|Needs review|Failed|Excluded|kWh delivered', 'S1|2|1|1|0|0|5', 'S2|1|1|0|0|0|5']);
    });
});
