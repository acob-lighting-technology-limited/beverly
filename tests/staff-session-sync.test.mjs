import assert from 'node:assert/strict';
import test from 'node:test';
import { sessionChange, tokenSubject } from '../src/services/session-sync.mjs';

const jwt = (sub) => `x.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.y`;

test('another account signing in elsewhere reloads this tab', () => {
  assert.equal(sessionChange('super-admin-id', jwt('invited-staff-id')), 'reload');
});

test('signing out elsewhere reloads this tab', () => {
  assert.equal(sessionChange('super-admin-id', null), 'reload');
});

test('a renewed token for the same account is just adopted', () => {
  assert.equal(sessionChange('super-admin-id', jwt('super-admin-id')), 'adopt');
});

test('an unreadable token is never assumed to be the same account', () => {
  assert.equal(tokenSubject('not-a-token'), null);
  assert.equal(sessionChange('super-admin-id', 'not-a-token'), 'reload');
});
