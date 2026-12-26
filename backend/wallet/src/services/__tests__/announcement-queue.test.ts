import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, any>;

const mocks = vi.hoisted(() => {
    const db: Record<string, Row[]> = {};
    const fail = { write: null as null | ((table: string, patch: Row) => boolean) };
    function from(table: string) {
        const filters: Array<(row: Row) => boolean> = [];
        let patch: Row | null = null;
        let range: [number, number] | null = null;
        let single = false;
        const run = () => {
            if (patch && fail.write?.(table, patch)) return { data: null, error: new Error('database unavailable') };
            let rows = (db[table] ?? []).filter((row) => filters.every((keep) => keep(row)));
            if (patch) rows.forEach((row) => Object.assign(row, patch));
            if (range) rows = rows.slice(range[0], range[1] + 1);
            const copy = rows.map((row) => ({ ...row }));
            return { data: single ? copy[0] ?? null : copy, error: null };
        };
        const builder: any = {
            select: () => builder,
            update: (value: Row) => { patch = value; return builder; },
            eq: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return builder; },
            not: (column: string) => { filters.push((row) => row[column] != null); return builder; },
            // Only the lease filter uses or().
            or: (expression: string) => {
                const now = /lt\."(.+)"/.exec(expression)![1];
                filters.push((row) => row.email_lease_until == null || row.email_lease_until < now);
                return builder;
            },
            order: () => builder,
            limit: () => builder,
            range: (start: number, end: number) => { range = [start, end]; return builder; },
            maybeSingle: () => { single = true; return builder; },
            single: () => { single = true; return builder; },
            then: (resolve: any, reject: any) => Promise.resolve().then(run).then(resolve, reject),
        };
        return builder;
    }
    return { db, fail, from, send: vi.fn(), blocker: vi.fn() };
});

vi.mock('../../db/supabase.js', () => ({ adminClient: { from: mocks.from } }));
vi.mock('../../adapters/resend.js', () => ({ sendQueuedEmail: mocks.send }));
vi.mock('../admin-notifications.js', () => ({
    announcementEmailBlocker: mocks.blocker,
    announcementEmailBuilder: () => (recipient: { email: string; name: string }) => ({ to: recipient.email, subject: 'News', html: recipient.name }),
}));

import { runAnnouncementDelivery, runAnnouncementDeliveryCron } from '../announcement-queue.js';

/** What Resend has actually accepted: one email per idempotency key. */
const accepted = new Map<string, string>();
const deliver = async (message: { to: string }, key: string) => {
    if (!accepted.has(key)) accepted.set(key, message.to);
    return { kind: 'sent' as const, messageId: `id-${message.to}` };
};

const START = Date.parse('2026-12-26T10:00:00Z');
const announcement = () => mocks.db.admin_announcements[0];
const deliveries = () => mocks.db.admin_announcement_deliveries;
const later = () => Date.now() + 60_000;

function seed(count: number, channel = 'email') {
    mocks.db.admin_announcements = [{
        id: 'a1', title: 'News', body: 'Hello', channel, email_queue: true, delivery_status: 'sending',
        email_lease_until: null, email_lease_holder: null, created_at: '2026-12-26T09:00:00Z',
    }];
    mocks.db.admin_announcement_deliveries = Array.from({ length: count }, (_, i) => ({
        announcement_id: 'a1', email: `p${i}@example.com`, email_name: `Person ${i}`, email_status: 'queued',
        email_message_id: null, email_first_attempt_at: null, email_attempts: 0,
    }));
}

describe('resumable announcement delivery', () => {
    beforeEach(() => {
        vi.useFakeTimers({ now: START });
        vi.clearAllMocks();
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        accepted.clear();
        mocks.fail.write = null;
        mocks.blocker.mockResolvedValue(null);
        mocks.send.mockImplementation(deliver);
    });
    afterEach(() => vi.useRealTimers());

    it('finishes a large audience across several runs with accurate counts', async () => {
        seed(2500);
        mocks.send.mockImplementation(async (message, key) => {
            vi.advanceTimersByTime(150);
            return deliver(message, key);
        });

        const first = await runAnnouncementDelivery('a1', Date.now() + 35_000);
        expect(first.status).toBe('sending');
        expect(first.sent).toBeGreaterThan(0);
        expect(first.pending).toBe(2500 - first.sent);
        expect(announcement()).toMatchObject({ delivery_status: 'sending', email_sent_count: first.sent });

        let runs = 0;
        while (announcement().delivery_status === 'sending' && runs < 10) {
            await runAnnouncementDeliveryCron();
            runs++;
        }

        expect(runs).toBeGreaterThan(1);
        expect(announcement()).toMatchObject({ delivery_status: 'sent', email_sent_count: 2500, email_failed_count: 0 });
        expect(accepted.size).toBe(2500);
        expect(mocks.send).toHaveBeenCalledTimes(2500);
    });

    it('resumes without a duplicate when a run dies between sending and saving', async () => {
        seed(5);
        mocks.fail.write = (_table, patch) => patch.email_message_id === 'id-p2@example.com';

        await expect(runAnnouncementDelivery('a1', later())).rejects.toThrow('database unavailable');
        expect(deliveries()[2].email_status).toBe('sending');

        mocks.fail.write = null;
        const result = await runAnnouncementDelivery('a1', later());

        expect(result).toMatchObject({ status: 'sent', sent: 5, pending: 0 });
        // p2 was requested twice with one key, so Resend delivered it once.
        expect(mocks.send).toHaveBeenCalledTimes(6);
        expect(accepted.size).toBe(5);
    });

    it('waits out the lease left by a killed run, then continues', async () => {
        seed(2);
        announcement().email_lease_holder = 'dead-run';
        announcement().email_lease_until = new Date(START + 90_000).toISOString();

        expect(await runAnnouncementDelivery('a1', later())).toMatchObject({ status: 'sending', pending: 2 });
        expect(mocks.send).not.toHaveBeenCalled();

        vi.advanceTimersByTime(91_000);
        expect(await runAnnouncementDelivery('a1', later())).toMatchObject({ status: 'sent', sent: 2 });
    });

    it('does not let two runs work on one announcement', async () => {
        seed(20);
        await Promise.all([runAnnouncementDelivery('a1', later()), runAnnouncementDelivery('a1', later())]);
        expect(mocks.send).toHaveBeenCalledTimes(20);
    });

    it('never resends an unanswered attempt once the idempotency window has passed', async () => {
        seed(2);
        Object.assign(deliveries()[0], { email_status: 'sending', email_attempts: 1, email_first_attempt_at: new Date(START - 24 * 3_600_000).toISOString() });

        const result = await runAnnouncementDelivery('a1', later());

        expect(deliveries()[0].email_status).toBe('unconfirmed');
        expect(mocks.send).toHaveBeenCalledTimes(1);
        expect(result).toMatchObject({ status: 'partial', sent: 1, failed: 1 });
    });

    it('keeps the queue intact when the provider quota is reached', async () => {
        seed(3);
        mocks.send.mockImplementationOnce(deliver).mockResolvedValueOnce({ kind: 'halt', message: 'daily quota exceeded' });

        expect(await runAnnouncementDelivery('a1', later())).toMatchObject({ status: 'sending', sent: 1, pending: 2 });
        expect(deliveries()[1]).toMatchObject({ email_status: 'queued', email_attempts: 0, email_first_attempt_at: null });

        expect(await runAnnouncementDelivery('a1', later())).toMatchObject({ status: 'sent', sent: 3 });
    });

    it('records rejected addresses and retries unanswered ones a limited number of times', async () => {
        seed(3);
        mocks.send.mockImplementation(async (message, key) => {
            if (message.to === 'p0@example.com') return { kind: 'rejected', message: 'bad address' };
            if (message.to === 'p1@example.com') return { kind: 'unknown', message: 'timeout' };
            return deliver(message, key);
        });

        for (let i = 0; i < 6; i++) await runAnnouncementDelivery('a1', later());

        expect(deliveries().map((row) => row.email_status)).toEqual(['failed', 'unconfirmed', 'sent']);
        expect(mocks.send).toHaveBeenCalledTimes(1 + 5 + 1);
        expect(announcement()).toMatchObject({ delivery_status: 'partial', email_sent_count: 1, email_failed_count: 2 });
    });

    it('leaves everything queued while email delivery is switched off', async () => {
        seed(2);
        mocks.blocker.mockResolvedValue('Announcement email delivery is disabled.');
        expect(await runAnnouncementDelivery('a1', later())).toMatchObject({ status: 'sending', pending: 2 });
        expect(mocks.send).not.toHaveBeenCalled();
    });

    it('does not pick up older announcements that never recorded who was emailed', async () => {
        seed(2);
        announcement().email_queue = false;
        await expect(runAnnouncementDeliveryCron()).resolves.toEqual({ announcements: 0 });
        expect(mocks.send).not.toHaveBeenCalled();
    });
});
