import { describe, expect, it } from 'vitest';
import { staffInviteStatus } from './staff-invite-status.js';

const sentAt = '2026-12-10T10:00:00.000Z';
const at = (iso: string) => Date.parse(iso);
const pending = { passwordResetRequired: true, sentAt, ttlMinutes: 60 };

describe('staffInviteStatus', () => {
    it('is invited while the link is still valid', () => {
        expect(staffInviteStatus({ ...pending, now: at('2026-12-10T10:59:00Z') }).state).toBe('invited');
    });
    it('expires once the link lifetime has passed', () => {
        expect(staffInviteStatus({ ...pending, now: at('2026-12-10T11:01:00Z') }))
            .toEqual({ state: 'invite_expired', sentAt, expiresAt: '2026-12-10T11:00:00.000Z' });
    });
    it('knows the link was opened without a password being set', () => {
        expect(staffInviteStatus({ ...pending, lastSignInAt: '2026-12-10T10:05:00Z', now: at('2026-12-12T00:00:00Z') }).state).toBe('link_opened');
    });
    it('ignores a sign-in from before the latest link', () => {
        expect(staffInviteStatus({ ...pending, lastSignInAt: '2026-12-01T00:00:00Z', now: at('2026-12-11T00:00:00Z') }).state).toBe('invite_expired');
    });
    it('is active once a password is set and they have signed in', () => {
        expect(staffInviteStatus({ passwordResetRequired: false, lastSignInAt: sentAt, ttlMinutes: 60 }).state).toBe('active');
        expect(staffInviteStatus({ passwordResetRequired: false, ttlMinutes: 60 }).state).toBe('never_signed_in');
    });
});
