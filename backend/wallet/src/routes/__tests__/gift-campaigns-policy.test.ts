import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../db/supabase.js', () => ({ adminClient: { from: () => { throw new Error('db not available in policy test'); }, rpc: async () => ({ data: null, error: null }) } }));
vi.mock('../../services/gift-campaigns.js', async () => {
    class GiftCampaignError extends Error { constructor(m: string, public code: string, public statusCode = 400) { super(m); } }
    const nope = async () => { throw new GiftCampaignError('stub', 'stub'); };
    return {
        GiftCampaignError, approveCampaign: nope, buildDryRun: nope, cancelCampaign: nope, createCampaign: nope, getBoard: nope, getCampaign: nope,
        killCampaign: nope, listCampaigns: nope, listEvents: nope, pauseCampaign: nope, rejectCampaign: nope, releasePilot: nope, resumeCampaign: nope,
        retryPilot: nope, startPilot: nope, submitForApproval: nope, giftEvent: nope, systemTransition: nope,
    };
});

import giftRoutes from '../gift-campaigns.js';
import { GIFT_PREFIX, GIFT_ROUTE_PERMISSIONS, giftRouteKey } from '../../services/gift-access.js';
import { PERMISSION_CATALOG, DEFAULT_ROLE_PERMISSIONS } from '../../services/rbac.js';
import { resolveMutationRoutePolicy } from '../../contracts/route-policy.js';

async function appWith(role: string) {
    const app = Fastify();
    app.decorate('requireStaff', () => async (req: any) => { req.actor = { userId: 'u-1', actorId: 'u-1', email: null, type: 'staff', role, mfaVerified: true, stationIds: ['*'] }; });
    const routes: Array<{ method: string; url: string }> = [];
    app.addHook('onRoute', (r) => { for (const method of [r.method].flat()) if (method !== 'HEAD') routes.push({ method: String(method), url: r.url }); });
    await app.register(giftRoutes, { prefix: GIFT_PREFIX });
    await app.ready();
    return { app, routes };
}

describe('gift campaign route policy', () => {
    it('maps every registered route to a permission, and every mapping to a real route', async () => {
        const { app, routes } = await appWith('super-admin');
        const registered = new Set(routes.map((r) => giftRouteKey(r.method, r.url)));
        expect([...registered].filter((key) => !GIFT_ROUTE_PERMISSIONS[key])).toEqual([]);
        expect(Object.keys(GIFT_ROUTE_PERMISSIONS).filter((key) => !registered.has(key))).toEqual([]);
        await app.close();
    });
    it('declares a mutation policy for every POST route (otherwise the server answers 404)', async () => {
        const { app, routes } = await appWith('super-admin');
        for (const r of routes.filter((x) => x.method === 'POST')) {
            const concrete = r.url.replace(/:id/g, '00000000-0000-0000-0000-000000000001');
            expect(resolveMutationRoutePolicy('POST', concrete), r.url).not.toBeNull();
        }
        await app.close();
    });
    it('treats everything that starts or restarts dispatch as a money route', () => {
        const id = '00000000-0000-0000-0000-000000000001';
        for (const path of ['pilot/start', 'pilot/retry', 'pilot/release', 'resume']) {
            expect(resolveMutationRoutePolicy('POST', `${GIFT_PREFIX}/campaigns/${id}/${path}`)?.money, path).toBe(true);
        }
        for (const path of ['pause', 'kill', 'approve', 'reject', 'dry-run', 'pilot/exclude']) {
            expect(resolveMutationRoutePolicy('POST', `${GIFT_PREFIX}/campaigns/${id}/${path}`)?.money, path).toBeFalsy();
        }
    });
    it('puts every gift permission in the catalog, and grants only Super Admin by default', () => {
        const keys = [...new Set(Object.values(GIFT_ROUTE_PERMISSIONS))];
        const catalog = new Set(PERMISSION_CATALOG.map((p) => p.key));
        for (const key of keys) expect(catalog.has(key), key).toBe(true);
        for (const [role, grants] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
            if (role === 'super-admin') continue;
            expect(grants.filter((g) => g.startsWith('gift.')), role).toEqual([]);
        }
    });
});
