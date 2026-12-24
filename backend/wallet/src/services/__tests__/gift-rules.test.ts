import { describe, expect, it, vi } from 'vitest';

vi.mock('../../db/supabase.js', () => ({ adminClient: { from: () => { throw new Error('db must not be touched by pure rules'); } } }));

import { energyMinorForKwh, GiftPricingError, unitsForEnergyMinor, unitsWithinTolerance } from '../gift-pricing.js';
import { assertTransition, canTransition, GiftStateError, retryDelayMinutes } from '../gift-state.js';
import { classifyCandidate, dryRunHash, pickPilotMeters, type GiftCandidate } from '../gift-audience.js';
import { renderGiftMessage, SMS_MAX_CHARS, TRANSLATIONS } from '../gift-notify.js';
import { csvCell, toCsv } from '../gift-report.js';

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

describe('gift report CSV', () => {
    it('neutralises spreadsheet formulas and escapes quotes, commas and newlines', () => {
        expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
        expect(csvCell('+1')).toBe("'+1");
        expect(csvCell('-2')).toBe("'-2");
        expect(csvCell('@x')).toBe("'@x");
        expect(csvCell('a,b')).toBe('"a,b"');
        expect(csvCell('say "hi"')).toBe('"say ""hi"""');
        expect(csvCell(null)).toBe('');
        expect(csvCell(0)).toBe('0');
    });
    it('writes a header and one line per recipient, naming unknown customers honestly', () => {
        const csv = toCsv([{ meterId: 'M1', customerName: null, stationId: 'S1', status: 'delivered', pilot: true, dispatchedAt: null, deliveredAt: null, kwh: 5, receipt: 'task:9', attempts: 1, note: null, sms: 'sent', email: 'not_sent' }]);
        const [header, line] = csv.trim().split('\r\n');
        expect(header).toContain('Meter,Customer,Station,Status');
        expect(line).toContain('M1,Name unknown,S1,delivered,yes');
    });
});
