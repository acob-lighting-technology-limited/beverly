/**
 * The Christmas window: 1 December to 6 January inclusive, Lagos time.
 * Pure module, shared by the web apps and the wallet backend.
 *
 * `override`: "off" is the kill switch; "christmas" forces it on for previews.
 */
const lagos = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', month: 'numeric', day: 'numeric' });

export function isChristmasPeriod(date = new Date(), override = '') {
    const mode = String(override || '').trim().toLowerCase();
    if (mode === 'off') return false;
    if (mode === 'christmas') return true;
    const parts = lagos.formatToParts(date);
    const pick = (type) => Number(parts.find((p) => p.type === type)?.value);
    return pick('month') === 12 || (pick('month') === 1 && pick('day') <= 6);
}

/** Muted red, gold, green, gold: the ribbon used on emails and reports. */
export const RIBBON = [
    { color: '#A66B6B', weight: 28 },
    { color: '#A5916A', weight: 8 },
    { color: '#658776', weight: 28 },
    { color: '#A5916A', weight: 8 },
];

export const RIBBON_CSS = 'repeating-linear-gradient(90deg,#A66B6B 0 28px,#A5916A 28px 36px,#658776 36px 64px,#A5916A 64px 72px)';
