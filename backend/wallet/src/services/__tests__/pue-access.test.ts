import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const grants = vi.hoisted(() => ({ byRole: {} as Record<string, string[]>, fail: false }));
vi.mock('../audit.js', () => ({ logAction: vi.fn(async () => true) }));
vi.mock('../rbac.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../rbac.js')>()),
    permissionsForRole: async (role: string) => {
        if (grants.fail) throw new Error('db down');
        return new Set(grants.byRole[role] ?? []);
    },
}));

import { PUE_ROUTE_PERMISSIONS, pueRouteKey, requirePuePermission } from '../pue-access.js';
import { DEFAULT_ROLE_PERMISSIONS, PERMISSION_CATALOG } from '../rbac.js';

async function app(role: string) {
    const instance = Fastify();
    instance.addHook('preHandler', async (req) => { req.actor = { userId: 'u-1', actorId: 'u-1', email: null, type: 'staff', role, mfaVerified: true, stationIds: ['*'], portalAccess: ['pue'] } as never; });
    instance.addHook('preHandler', requirePuePermission());
    instance.get('/api/v1/pue/appliance-sales', async () => ({ ok: true }));
    instance.post('/api/v1/pue/appliance-sales', async () => ({ ok: true }));
    instance.post('/api/v1/pue/yunhe/command', async () => ({ ok: true }));
    instance.get('/api/v1/pue/portal-access', async () => ({ ok: true }));
    instance.get('/api/v1/pue/not-mapped', async () => ({ ok: true }));
    return instance;
}

beforeEach(() => { grants.byRole = {}; grants.fail = false; });

describe('PUE route permissions', () => {
    it('allows a route when the role holds its permission', async () => {
        grants.byRole.viewer = ['pue.sales.view'];
        const instance = await app('viewer');
        expect((await instance.inject({ method: 'GET', url: '/api/v1/pue/appliance-sales' })).statusCode).toBe(200);
    });

    it('lets a read-only role read but not write', async () => {
        grants.byRole.viewer = ['pue.sales.view'];
        const instance = await app('viewer');
        const response = await instance.inject({ method: 'POST', url: '/api/v1/pue/appliance-sales', payload: {} });
        expect(response.statusCode).toBe(403);
        expect(response.json()).toMatchObject({ error: 'permission_denied', details: { permission: 'pue.sales.create' } });
    });

    it('keeps hardware commands behind their own permission', async () => {
        grants.byRole.ops = ['pue.swaps.manage', 'pue.sales.create'];
        const instance = await app('ops');
        expect((await instance.inject({ method: 'POST', url: '/api/v1/pue/yunhe/command', payload: {} })).statusCode).toBe(403);
    });

    it('refuses a route that has no policy mapped, even for a role with grants', async () => {
        grants.byRole.ops = PERMISSION_CATALOG.map((p) => p.key);
        const instance = await app('ops');
        const response = await instance.inject({ method: 'GET', url: '/api/v1/pue/not-mapped' });
        expect(response.statusCode).toBe(403);
        expect(response.json().error).toBe('permission_not_mapped');
    });

    it('leaves the signed-in person routes open to any PUE portal user', async () => {
        const instance = await app('nobody');
        expect((await instance.inject({ method: 'GET', url: '/api/v1/pue/portal-access' })).statusCode).toBe(200);
    });

    it('fails closed when permissions cannot be read', async () => {
        grants.fail = true;
        const instance = await app('viewer');
        const response = await instance.inject({ method: 'GET', url: '/api/v1/pue/appliance-sales' });
        expect(response.statusCode).toBe(503);
    });
});

describe('PUE permission catalog', () => {
    const pueKeys = PERMISSION_CATALOG.filter((p) => p.key.startsWith('pue.')).map((p) => p.key);

    it('only maps routes to permissions that exist in the catalog', () => {
        const known = new Set(pueKeys);
        for (const [route, needs] of Object.entries(PUE_ROUTE_PERMISSIONS)) {
            for (const key of typeof needs === 'string' ? [needs] : needs) expect(known.has(key), `${route} → ${key}`).toBe(true);
        }
    });

    it('uses every PUE permission on at least one route', () => {
        const used = new Set(Object.values(PUE_ROUTE_PERMISSIONS).flatMap((needs) => (typeof needs === 'string' ? [needs] : [...needs])));
        for (const key of pueKeys) expect(used.has(key), key).toBe(true);
    });

    it('tags every PUE permission as a PUE one and keeps wallet permissions out of it', () => {
        for (const entry of PERMISSION_CATALOG) {
            expect(entry.products.length, entry.key).toBeGreaterThan(0);
            expect(entry.products.includes('pue'), entry.key).toBe(entry.key.startsWith('pue.'));
        }
    });

    it('splits the matrix across CRM, Wallet Admin, Beverly Call and PUE', () => {
        const products = new Set(PERMISSION_CATALOG.flatMap((p) => p.products));
        for (const product of ['crm', 'wallet', 'call', 'pue']) expect(products.has(product as never), product).toBe(true);
    });

    it('keeps settings and finance sign-off away from the default operations roles that never had them', () => {
        expect(DEFAULT_ROLE_PERMISSIONS['operations-officer']).not.toContain('pue.settings.manage');
        expect(DEFAULT_ROLE_PERMISSIONS['finance-checker']).not.toContain('pue.stock.manage');
        expect(DEFAULT_ROLE_PERMISSIONS['account']).toContain('pue.sales.view');
    });

    it('builds the route key with or without the plugin prefix', () => {
        expect(pueRouteKey('get', '/api/v1/pue/appliance-sales/:id')).toBe('GET /appliance-sales/:id');
        expect(pueRouteKey('PATCH', '/settings')).toBe('PATCH /settings');
    });
});
