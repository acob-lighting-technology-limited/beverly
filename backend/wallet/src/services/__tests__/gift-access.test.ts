import { beforeEach, describe, expect, it, vi } from 'vitest';

const grants = vi.hoisted(() => ({ byRole: {} as Record<string, string[]>, fail: false }));
vi.mock('../rbac.js', () => ({
    permissionsForRole: async (role: string) => {
        if (grants.fail) throw new Error('db down');
        return new Set(grants.byRole[role] ?? []);
    },
}));
vi.mock('../audit.js', () => ({ logAction: async () => true }));

import { requireGiftPermission } from '../gift-access.js';

function run(method: string, url: string, role: string | null) {
    const sent: { code?: number; body?: any } = {};
    const reply: any = { code(c: number) { sent.code = c; return this; }, send(b: unknown) { sent.body = b; return this; } };
    const req: any = { method, routeOptions: { url }, actor: role ? { userId: 'u', role } : undefined, ip: '127.0.0.1', log: { error() {} } };
    return requireGiftPermission()(req, reply, () => undefined).then((result) => ({ result, sent }));
}

describe('requireGiftPermission', () => {
    beforeEach(() => { grants.byRole = {}; grants.fail = false; });

    it('refuses an unauthenticated request', async () => {
        expect((await run('GET', '/api/v1/gifts/campaigns', null)).sent.code).toBe(401);
    });
    it('refuses a route nobody mapped, even for a role with every gift permission', async () => {
        grants.byRole.ops = ['gift.campaigns.view', 'gift.campaigns.create', 'gift.campaigns.approve', 'gift.campaigns.dispatch', 'gift.reports.export'];
        const { sent } = await run('GET', '/api/v1/gifts/campaigns/:id/secret', 'ops');
        expect(sent.code).toBe(403);
        expect(sent.body.error).toBe('permission_not_mapped');
    });
    it('refuses a role without the mapped permission and names it', async () => {
        grants.byRole.viewer = ['gift.campaigns.view'];
        const { sent } = await run('POST', '/api/v1/gifts/campaigns/:id/approve', 'viewer');
        expect(sent.code).toBe(403);
        expect(sent.body.details.permission).toBe('gift.campaigns.approve');
    });
    it('lets a role through only for the permission its route needs', async () => {
        grants.byRole.viewer = ['gift.campaigns.view'];
        expect((await run('GET', '/api/v1/gifts/campaigns/:id/board', 'viewer')).sent.code).toBeUndefined();
        expect((await run('GET', '/api/v1/gifts/campaigns/:id/report', 'viewer')).sent.code).toBe(403);
        expect((await run('POST', '/api/v1/gifts/campaigns/:id/kill', 'viewer')).sent.code).toBe(403);
    });
    it('fails closed when permissions cannot be read', async () => {
        grants.fail = true;
        expect((await run('GET', '/api/v1/gifts/campaigns', 'ops')).sent.code).toBe(503);
    });
});
