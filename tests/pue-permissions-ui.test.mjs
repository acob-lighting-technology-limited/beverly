import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { REGISTRY_MANAGE, SCREEN_NEEDS, allows } from '../apps/battery-swap/src/lib/pue-permissions.js';

const catalog = new Set([...readFileSync('backend/wallet/src/services/rbac.ts', 'utf8').matchAll(/key: '(pue\.[a-z_.]+)'/g)].map((m) => m[1]));
const routes = readFileSync('apps/battery-swap/src/router/index.ts', 'utf8');

test('every permission the PUE app checks exists in the backend catalog', () => {
  assert.ok(catalog.size >= 19);
  for (const [path, needs] of Object.entries(SCREEN_NEEDS)) for (const key of needs) assert.ok(catalog.has(key), `${path} → ${key}`);
  for (const [list, key] of Object.entries(REGISTRY_MANAGE)) assert.ok(catalog.has(key), `${list} → ${key}`);
});

test('every guarded screen is a real route', () => {
  for (const path of Object.keys(SCREEN_NEEDS)) assert.ok(routes.includes(`path: '${path}'`), path);
});

test('a viewer sees read screens and no write control', () => {
  const viewer = ['pue.sales.view', 'pue.stock.view'];
  assert.equal(allows(viewer, SCREEN_NEEDS['/appliance-sales']), true);
  assert.equal(allows(viewer, SCREEN_NEEDS['/appliance-faults']), false);
  assert.equal(allows(viewer, 'pue.sales.create'), false);
  assert.equal(allows(viewer, REGISTRY_MANAGE['appliance-units']), false);
});

test('any one listed permission is enough, and an empty or missing list grants nothing', () => {
  assert.equal(allows(['pue.swaps.view'], SCREEN_NEEDS['/dashboard']), true);
  assert.equal(allows([], 'pue.stock.manage'), false);
  assert.equal(allows(undefined, 'pue.stock.manage'), false);
  assert.equal(allows(undefined, undefined), true);
});
