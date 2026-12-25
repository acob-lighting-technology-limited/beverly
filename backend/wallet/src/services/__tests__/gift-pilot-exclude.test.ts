import { beforeEach, describe, expect, it, vi } from 'vitest';

interface Rec { id: string; campaign_id: string; meter_id: string; status: string; is_pilot: boolean; last_error: string | null; exclusion_reason?: string | null }
const h = vi.hoisted(() => ({
    campaign: null as any,
    recipients: [] as any[],
    events: [] as any[],
    audits: [] as any[],
    campaignUpdates: [] as any[],
    /** When set, the guarded update finds no row, as if the meter changed after we read it. */
    raceLost: false,
}));

vi.mock('../../db/supabase.js', () => {
    function chain(table: string) {
        const st = { op: 'select', payload: null as any, filters: [] as any[][], single: false };
        const run = () => Promise.resolve(respond(st, table));
        const api: any = new Proxy({}, {
            get(_t, prop: string) {
                if (prop === 'then') return (res: any, rej: any) => run().then(res, rej);
                return (...args: any[]) => {
                    if (['insert', 'update'].includes(prop)) { st.op = prop; st.payload = args[0]; }
                    else if (prop === 'maybeSingle') { st.single = true; return run(); }
                    else if (prop !== 'select') st.filters.push([prop, ...args]);
                    return api;
                };
            },
        });
        return api;
    }
    function respond(st: any, table: string) {
        const eq = (col: string) => st.filters.find((f: any[]) => f[0] === 'eq' && f[1] === col)?.[2];
        if (table === 'gift_campaigns') {
            if (st.op === 'update') { h.campaignUpdates.push(st.payload); h.campaign = { ...h.campaign, ...st.payload }; return { data: h.campaign, error: null }; }
            return { data: h.campaign, error: null };
        }
        if (table === 'gift_campaign_events') { h.events.push(st.payload); return { data: null, error: null }; }
        if (table === 'gift_campaign_recipients') {
            if (st.op === 'update') {
                const row = h.recipients.find((r: Rec) => r.id === eq('id') && r.status === eq('status'));
                if (!row || h.raceLost) return { data: [], error: null };
                Object.assign(row, st.payload);
                return { data: [{ id: row.id }], error: null };
            }
            const rows = h.recipients.filter((r: Rec) => (!eq('id') || r.id === eq('id')) && (eq('is_pilot') === undefined || r.is_pilot === eq('is_pilot')));
            const copies = rows.map((r: Rec) => ({ ...r }));   // a database hands back copies, not live rows
            return st.single ? { data: copies[0] ?? null, error: null } : { data: copies, error: null };
        }
        return { data: null, error: null };
    }
    return { adminClient: { from: (t: string) => chain(t) } };
});
vi.mock('../audit.js', () => ({ logAction: async (a: any) => { h.audits.push(a); } }));

import { excludePilotMeter, releasePilot } from '../gift-campaigns.js';

const actor = { userId: 'u-op', role: 'ops' };
const ID = 'f8575de1-c0d5-4d88-8888-a81063fe4fcb';
const pilot = (id: string, status: string, extra: Partial<Rec> = {}): Rec => ({ id, campaign_id: ID, meter_id: `M-${id}`, status, is_pilot: true, last_error: null, ...extra });

beforeEach(() => {
    h.campaign = { id: ID, status: 'pilot_review', scheduled_at: null, started_at: null };
    h.recipients = [pilot('a', 'delivered'), pilot('b', 'review', { last_error: 'remote_send_failed: Meter rejected the token.' }), { ...pilot('c', 'queued'), is_pilot: false }];
    h.events = []; h.audits = []; h.campaignUpdates = []; h.raceLost = false;
});

describe('exclude a pilot meter', () => {
    it('excludes a held pilot meter, records why, and leaves the others alone', async () => {
        const r = await excludePilotMeter(ID, actor, 'b', 'Meter key is out of sync');
        expect(r.meterId).toBe('M-b');
        const b = h.recipients.find((x: Rec) => x.id === 'b');
        expect(b.status).toBe('excluded');
        expect(b.exclusion_reason).toBe('staff_excluded');
        expect(h.recipients.find((x: Rec) => x.id === 'a').status).toBe('delivered');
        expect(h.recipients.find((x: Rec) => x.id === 'c').status).toBe('queued');
        const ev = h.events.at(-1);
        expect(ev.event_type).toBe('recipient_excluded');
        expect(ev.recipient_id).toBe('b');
        expect(ev.actor_id).toBe('u-op');
        expect(ev.detail).toMatchObject({ reason: 'Meter key is out of sync', previousStatus: 'review', meterId: 'M-b' });
        expect(ev.detail.previousError).toContain('rejected');
        expect(h.audits.at(-1).action).toBe('gift_campaign.pilot_meter_excluded');
    });

    it('refuses a delivered meter, a meter still being sent, and a non-pilot meter', async () => {
        await expect(excludePilotMeter(ID, actor, 'a', 'x y z')).rejects.toMatchObject({ code: 'not_excludable', statusCode: 409 });
        h.recipients.push(pilot('d', 'sending'));
        await expect(excludePilotMeter(ID, actor, 'd', 'x y z')).rejects.toMatchObject({ code: 'not_excludable' });
        await expect(excludePilotMeter(ID, actor, 'c', 'x y z')).rejects.toMatchObject({ code: 'not_found', statusCode: 404 });
        await expect(excludePilotMeter(ID, actor, 'zzz', 'x y z')).rejects.toMatchObject({ code: 'not_found' });
        expect(h.events).toHaveLength(0);
    });

    it('only works while the pilot waits for review', async () => {
        for (const status of ['pilot_running', 'running', 'approved', 'paused']) {
            h.campaign.status = status;
            await expect(excludePilotMeter(ID, actor, 'b', 'x y z')).rejects.toMatchObject({ code: 'invalid_state', statusCode: 409 });
        }
        expect(h.recipients.find((x: Rec) => x.id === 'b').status).toBe('review');
    });

    it('does not exclude a meter that changed after it was read', async () => {
        h.raceLost = true;
        await expect(excludePilotMeter(ID, actor, 'b', 'x y z')).rejects.toMatchObject({ code: 'conflict', statusCode: 409 });
        expect(h.events).toHaveLength(0);
        expect(h.recipients.find((x: Rec) => x.id === 'b').status).toBe('review');
    });
});

describe('release after exclusion', () => {
    it('stays blocked while a pilot meter is held and not excluded', async () => {
        await expect(releasePilot(ID, actor)).rejects.toMatchObject({ code: 'pilot_not_clean' });
        expect(h.campaignUpdates).toHaveLength(0);
    });

    it('releases once the held meter is excluded and another delivered', async () => {
        await excludePilotMeter(ID, actor, 'b', 'Meter key is out of sync');
        await releasePilot(ID, actor);
        expect(h.campaignUpdates.at(-1)).toMatchObject({ status: 'running' });
    });

    it('refuses when every pilot meter is excluded, so nothing was proven', async () => {
        h.recipients = [pilot('b', 'review'), pilot('e', 'failed')];
        await excludePilotMeter(ID, actor, 'b', 'x y z');
        await excludePilotMeter(ID, actor, 'e', 'x y z');
        await expect(releasePilot(ID, actor)).rejects.toMatchObject({ code: 'pilot_not_clean' });
    });
});
