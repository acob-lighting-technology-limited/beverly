/**
 * VAT arithmetic for the PUE sale forms. The server checks the total and the database records the VAT
 * (backend services/pue-vat.ts, which this mirrors); this only shows the customer's figure beforehand.
 */
export const VAT_MODE_OPTIONS = [["none", "No VAT"], ["inclusive", "Price includes VAT"], ["exclusive", "VAT added on top"]];

export const formatVatRate = (basisPoints) => `${Number((basisPoints / 100).toFixed(2))}%`;

/**
 * @param {number | null} priceMinor the price as typed, in kobo
 * @param {string | undefined} mode the item's VAT mode
 * @param {{ enabled: boolean, rateBasisPoints: number } | null} settings
 */
export function quoteVat(priceMinor, mode, settings) {
  const rate = settings?.enabled ? settings.rateBasisPoints : 0;
  const applied = rate > 0 && (mode === "inclusive" || mode === "exclusive") ? mode : "none";
  if (priceMinor === null || applied === "none") return { mode: "none", rate: 0, totalMinor: priceMinor, vatMinor: 0 };
  const totalMinor = applied === "exclusive" ? priceMinor + Math.round((priceMinor * rate) / 10000) : priceMinor;
  return { mode: applied, rate, totalMinor, vatMinor: Math.round((totalMinor * rate) / (10000 + rate)) };
}
