import assert from 'node:assert/strict';
import test from 'node:test';
import { formatVatRate, quoteVat } from '../apps/battery-swap/src/lib/pue-vat.js';

const on = { enabled: true, rateBasisPoints: 750 };

test('an inclusive price is what the customer pays, with VAT taken from inside it', () => {
  assert.deepEqual(quoteVat(10_750_000, 'inclusive', on), { mode: 'inclusive', rate: 750, totalMinor: 10_750_000, vatMinor: 750_000 });
});

test('VAT on top raises what the customer pays', () => {
  assert.deepEqual(quoteVat(10_000_000, 'exclusive', on), { mode: 'exclusive', rate: 750, totalMinor: 10_750_000, vatMinor: 750_000 });
});

test('no VAT when switched off, when the item charges none, or when settings are unknown', () => {
  for (const [mode, settings] of [['exclusive', { enabled: false, rateBasisPoints: 750 }], ['none', on], [undefined, on], ['inclusive', null]]) {
    assert.deepEqual(quoteVat(5000, mode, settings), { mode: 'none', rate: 0, totalMinor: 5000, vatMinor: 0 });
  }
  assert.equal(quoteVat(null, 'exclusive', on).totalMinor, null);
});

test('rates read naturally', () => {
  assert.equal(formatVatRate(750), '7.5%');
  assert.equal(formatVatRate(1000), '10%');
});
