import type { MeterInfo } from './token-engine.js';

export function isDirectCreditMeter(meter: Pick<MeterInfo, 'vendingStrategy' | 'oemId'>): boolean {
    if (meter.vendingStrategy) return meter.vendingStrategy === 'direct_credit';
    // Registry-resolved strategy is carried on the meter; only the manufacturer slug is a safe fallback.
    return meter.oemId === 'sparkmeter';
}
