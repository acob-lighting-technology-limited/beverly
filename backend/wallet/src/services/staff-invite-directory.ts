import { env } from '../config/env.js';
import { adminClient } from '../db/supabase.js';
import { staffInviteStatus } from './staff-invite-status.js';

type AuthTimes = { id: string; recovery_sent_at?: string | null; created_at?: string | null; last_sign_in_at?: string | null };

/** Invite status per staff login. Returns null for anyone whose password state cannot be read. */
export async function readStaffInviteStatuses() {
    const { data, error } = await adminClient.from('users').select('auth_user_id, user_id, password_reset_required').limit(1000);
    const pending = new Map<string, boolean>();
    for (const row of error ? [] : (data ?? []) as any[]) {
        for (const id of [row.auth_user_id, row.user_id]) if (id) pending.set(id, Boolean(row.password_reset_required));
    }
    return (user: AuthTimes) => (pending.has(user.id)
        ? staffInviteStatus({
            passwordResetRequired: pending.get(user.id)!,
            sentAt: user.recovery_sent_at ?? user.created_at,
            lastSignInAt: user.last_sign_in_at,
            ttlMinutes: env.STAFF_INVITE_LINK_TTL_MINUTES,
        })
        : null);
}
