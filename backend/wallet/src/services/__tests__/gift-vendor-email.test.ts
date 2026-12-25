import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
    orgs: [] as any[], users: [] as any[], events: [] as any[], sent: [] as any[], flag: true, complete: true, sendError: '' as string, recipients: [] as any[],
}));

vi.mock('../../db/supabase.js', () => ({
    adminClient: {
        from: (table: string) => {
            const data = () => (table === 'vendor_organizations' ? h.orgs : table === 'vendor_users' ? h.users : h.events);
            const api: any = new Proxy({}, { get: (_t, prop: string) => (prop === 'then' ? (ok: any, no: any) => Promise.resolve({ data: data(), error: null }).then(ok, no) : () => api) });
            return api;
        },
    },
}));
vi.mock('../../adapters/resend.js', () => ({ sendEmail: async (m: any) => { if (h.sendError) throw new Error(h.sendError); h.sent.push(m); return { messageId: 'm' }; } }));
vi.mock('../../emails/templates.js', () => ({ genericEmail: (o: any) => ({ subject: o.title, html: o.body, text: o.body }) }));
vi.mock('../audit.js', () => ({ logAction: async () => undefined }));
vi.mock('../feature-flags.js', () => ({ isFlagEnabled: async () => h.flag }));
vi.mock('../gift-campaigns.js', () => ({
    GiftCampaignError: class extends Error { constructor(m: string, public code: string, public statusCode: number) { super(m); } },
    giftEvent: async (_c: string, _t: string, _a: unknown, detail: any) => { h.events.push({ detail }); },
}));
vi.mock('../gift-report.js', () => ({ buildGiftReport: async () => ({ complete: h.complete, campaign: { occasion: 'Christmas' }, recipients: h.recipients }) }));
vi.mock('../gift-workbook.js', () => ({ buildVendorWorkbook: async (_r: unknown, stations: string[]) => Buffer.from(stations.join(',')) }));

import { previewVendorEmails, sendVendorEmails } from '../gift-vendor-email.js';

const actor = { userId: 'u', role: 'ops' };
const meter = (meterId: string, stationId: string, status = 'delivered') => ({ meterId, stationId, status });

beforeEach(() => {
    Object.assign(h, { events: [], sent: [], flag: true, complete: true, sendError: '', users: [{ vendor_organization_id: 'v2', email: 'staff@v2.test' }] });
    h.orgs = [
        { id: 'v1', trading_name: 'Alpha', contact_email: 'alpha@v.test', operating_stations: ['S1'] },
        { id: 'v2', trading_name: 'Bravo', contact_email: '', operating_stations: ['S2', 'S9'] },
    ];
    h.recipients = [meter('M1', 'S1'), meter('M2', 'S2'), meter('M3', 'S3'), meter('M4', 'S1', 'review')];
});

describe('vendor gift lists by email', () => {
    it('previews each vendor with only their own stations, and names stations nobody serves', async () => {
        const plan = await previewVendorEmails('c');
        expect(plan.vendors).toEqual([
            { vendorId: 'v1', vendorName: 'Alpha', email: 'alpha@v.test', stations: ['S1'], meters: 1, alreadySent: false },
            { vendorId: 'v2', vendorName: 'Bravo', email: 'staff@v2.test', stations: ['S2'], meters: 1, alreadySent: false },
        ]);
        expect(plan.stationsWithoutVendor).toEqual([{ stationId: 'S3', meters: 1 }]);
        expect(h.sent).toHaveLength(0);
    });
    it('sends each vendor one attachment and does not send the same list twice', async () => {
        expect(await sendVendorEmails('c', actor)).toMatchObject({ sent: 2, skipped: 0, failed: [] });
        expect(h.sent.map((m) => [m.to, m.attachments[0].content.toString()])).toEqual([['alpha@v.test', 'S1'], ['staff@v2.test', 'S2']]);
        expect(await sendVendorEmails('c', actor)).toMatchObject({ sent: 0, skipped: 2 });
        expect(h.sent).toHaveLength(2);
    });
    it('records a failed send and allows it to be tried again', async () => {
        h.sendError = 'mail down';
        expect((await sendVendorEmails('c', actor)).failed).toHaveLength(2);
        h.sendError = '';
        expect(await sendVendorEmails('c', actor)).toMatchObject({ sent: 2 });
    });
    it('refuses while the campaign is running or email is switched off', async () => {
        h.complete = false;
        await expect(previewVendorEmails('c')).rejects.toMatchObject({ code: 'invalid_state' });
        h.complete = true; h.flag = false;
        await expect(sendVendorEmails('c', actor)).rejects.toMatchObject({ code: 'channel_disabled' });
        expect(h.sent).toHaveLength(0);
    });
});
