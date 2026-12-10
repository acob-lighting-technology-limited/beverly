/**
 * Splits CSV rows into new ones and duplicates, so re-uploading a file adds only
 * what is missing. Existing records are never changed.
 */
export interface SkippedRow { row: number; value: string; reason: string }

export interface DedupeKey<T> {
    /** What the value is called in the message, e.g. "Serial number". */
    label: string;
    value: (row: T) => string | null | undefined;
    /** Normalised values already in the database. */
    existing: Set<string>;
}

export const dedupeValue = (value: string) => value.trim().toLowerCase();

export function splitDuplicates<T>(rows: T[], keys: DedupeKey<T>[]): { fresh: T[]; skipped: SkippedRow[] } {
    const fresh: T[] = [];
    const skipped: SkippedRow[] = [];
    const seen = keys.map(() => new Map<string, number>());
    rows.forEach((row, index) => {
        const line = index + 2; // Line 1 of the file is the header.
        for (const [k, key] of keys.entries()) {
            const raw = key.value(row);
            if (!raw) continue;
            const value = dedupeValue(raw);
            const earlier = seen[k].get(value);
            if (key.existing.has(value)) { skipped.push({ row: line, value: raw, reason: `${key.label} is already registered` }); return; }
            if (earlier) { skipped.push({ row: line, value: raw, reason: `${key.label} repeats row ${earlier}` }); return; }
        }
        keys.forEach((key, k) => { const raw = key.value(row); if (raw) seen[k].set(dedupeValue(raw), line); });
        fresh.push(row);
    });
    return { fresh, skipped };
}

type Page = { data: unknown[] | null; error: { code?: string; message?: string } | null };

/** Every non-empty value of one column, normalised. Read in pages so large tables are not cut off. */
export async function readExistingValues(
    page: (from: number, to: number) => PromiseLike<Page>,
    column: string,
    fail: (error: NonNullable<Page['error']>) => Error,
): Promise<Set<string>> {
    const values = new Set<string>();
    const size = 1000;
    for (let from = 0; ; from += size) {
        const { data, error } = await page(from, from + size - 1);
        if (error) throw fail(error);
        for (const row of (data ?? []) as Record<string, unknown>[]) {
            if (typeof row[column] === 'string') values.add(dedupeValue(row[column] as string));
        }
        if ((data?.length ?? 0) < size) return values;
    }
}
