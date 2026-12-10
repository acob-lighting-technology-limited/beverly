import { describe, expect, it } from 'vitest';
import { readExistingValues, splitDuplicates } from '../pue-import-dedupe.js';

const serial = (existing: string[]) => ({ label: 'Serial number', value: (r: { s: string }) => r.s, existing: new Set(existing) });

describe('PUE import duplicates', () => {
    it('skips registered values whatever their capitals', () => {
        const { fresh, skipped } = splitDuplicates([{ s: 'ABC123' }, { s: 'NEW001' }], [serial(['abc123'])]);
        expect(fresh).toEqual([{ s: 'NEW001' }]);
        expect(skipped).toEqual([{ row: 2, value: 'ABC123', reason: 'Serial number is already registered' }]);
    });
    it('keeps the first of two rows in the same file', () => {
        const { fresh, skipped } = splitDuplicates([{ s: 'A100' }, { s: 'a100' }], [serial([])]);
        expect(fresh).toEqual([{ s: 'A100' }]);
        expect(skipped).toEqual([{ row: 3, value: 'a100', reason: 'Serial number repeats row 2' }]);
    });
    it('reads past the first page of existing records', async () => {
        const all = Array.from({ length: 1001 }, (_, i) => ({ s: `S${i}` }));
        const found = await readExistingValues(async (from, to) => ({ data: all.slice(from, to + 1), error: null }), 's', () => new Error('x'));
        expect(found.size).toBe(1001);
    });
});
