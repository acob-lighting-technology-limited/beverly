/**
 * Gift campaign access control. Same pattern as pue-access.ts: every route is mapped to the permission that
 * unlocks it, one preHandler enforces the map, and a route with no entry is refused so a new route cannot ship open.
 * Grants come from the shared `permissions` table (services/rbac.ts); Super Admin holds all of them.
 */
import type { FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { logAction } from './audit.js';
import { permissionsForRole } from './rbac.js';

export const GIFT_ROUTE_PERMISSIONS: Readonly<Record<string, string>> = {
    'GET /stations': 'gift.campaigns.view',
    'GET /campaigns': 'gift.campaigns.view',
    'GET /campaigns/:id': 'gift.campaigns.view',
    'GET /campaigns/:id/board': 'gift.campaigns.view',
    'GET /campaigns/:id/events': 'gift.campaigns.view',
    'GET /campaigns/:id/report': 'gift.reports.export',
    'GET /campaigns/:id/report.xlsx': 'gift.reports.export',
    'GET /campaigns/:id/report.pdf': 'gift.reports.export',
    'GET /campaigns/:id/vendor-list.xlsx': 'gift.reports.export',
    'GET /campaigns/:id/vendor-email': 'gift.campaigns.dispatch',
    'POST /campaigns/:id/vendor-email': 'gift.campaigns.dispatch',
    'POST /campaigns': 'gift.campaigns.create',
    'POST /campaigns/:id/dry-run': 'gift.campaigns.create',
    'POST /campaigns/:id/submit': 'gift.campaigns.create',
    'POST /campaigns/:id/cancel': 'gift.campaigns.create',
    'POST /campaigns/:id/approve': 'gift.campaigns.approve',
    'POST /campaigns/:id/reject': 'gift.campaigns.approve',
    'POST /campaigns/:id/pilot/start': 'gift.campaigns.dispatch',
    'POST /campaigns/:id/pilot/retry': 'gift.campaigns.dispatch',
    'POST /campaigns/:id/pilot/release': 'gift.campaigns.dispatch',
    'POST /campaigns/:id/pilot/exclude': 'gift.campaigns.dispatch',
    'POST /campaigns/:id/pause': 'gift.campaigns.dispatch',
    'POST /campaigns/:id/resume': 'gift.campaigns.dispatch',
    'POST /campaigns/:id/kill': 'gift.campaigns.dispatch',
};

export const GIFT_PREFIX = '/api/v1/gifts';

export function giftRouteKey(method: string, routeUrl: string | null | undefined): string {
    const path = String(routeUrl ?? '').split('?')[0] ?? '';
    const relative = path.startsWith(`${GIFT_PREFIX}/`) ? path.slice(GIFT_PREFIX.length) : path;
    return `${method.toUpperCase()} ${relative || '/'}`;
}

/** Add after `requireStaff()`. */
export function requireGiftPermission(): preHandlerHookHandler {
    return async (req: FastifyRequest, reply: FastifyReply) => {
        const actor = req.actor;
        if (!actor) return reply.code(401).send({ error: 'unauthorized', message: 'Bearer token required.' });
        const key = giftRouteKey(req.method, req.routeOptions?.url);
        const needs = GIFT_ROUTE_PERMISSIONS[key];
        if (!needs) return reply.code(403).send({ error: 'permission_not_mapped', message: `No access policy is mapped for ${key}.` });
        let grants: Set<string>;
        try { grants = await permissionsForRole(actor.role); }
        catch (error) {
            req.log.error({ err: error, role: actor.role }, 'gift permission resolution failed');
            return reply.code(503).send({ error: 'permission_service_unavailable', message: 'Permissions could not be verified. Try again shortly.' });
        }
        if (grants.has(needs)) return undefined;
        await logAction({
            actorUserId: actor.userId, actorType: 'staff', actorRole: actor.role, ip: req.ip,
            action: 'access.permission_denied', targetType: 'gift_route', targetId: key, metadata: { permission: needs },
        }).catch(() => undefined);
        return reply.code(403).send({ error: 'permission_denied', message: `Missing permission: ${needs}.`, details: { permission: needs } });
    };
}
