/**
 * Where a staff member is in account setup, derived from the password flag on
 * their profile and the timestamps Supabase Auth keeps. `email_confirmed_at` is
 * no use here: invited accounts are created already confirmed.
 */
export type StaffInviteState = 'invited' | 'link_opened' | 'invite_expired' | 'never_signed_in' | 'active';

export interface StaffInviteStatus {
    state: StaffInviteState;
    sentAt: string | null;
    expiresAt: string | null;
}

export function staffInviteStatus(input: {
    passwordResetRequired: boolean;
    /** When the latest setup link was issued. */
    sentAt?: string | null;
    lastSignInAt?: string | null;
    ttlMinutes: number;
    now?: number;
}): StaffInviteStatus {
    if (!input.passwordResetRequired) {
        return { state: input.lastSignInAt ? 'active' : 'never_signed_in', sentAt: null, expiresAt: null };
    }
    const sent = input.sentAt ? Date.parse(input.sentAt) : NaN;
    if (Number.isNaN(sent)) return { state: 'invited', sentAt: null, expiresAt: null };
    const expires = sent + input.ttlMinutes * 60_000;
    const times = { sentAt: new Date(sent).toISOString(), expiresAt: new Date(expires).toISOString() };
    // Following the link signs them in, so a sign-in after it was sent means it was opened.
    if (input.lastSignInAt && Date.parse(input.lastSignInAt) >= sent) return { state: 'link_opened', ...times };
    return { state: (input.now ?? Date.now()) > expires ? 'invite_expired' : 'invited', ...times };
}
