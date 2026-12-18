/**
 * Beverly PUE access control. Every PUE route is mapped to the permission(s) that unlock it, and one
 * preHandler enforces the map for all six PUE route plugins. A route with no entry is refused, so a new
 * route cannot ship open by accident. A list means "any one of these".
 *
 * Grants come from the same `permissions` table as the rest of Beverly (services/rbac.ts), so the Roles
 * page is the only place access is changed. Super Admins hold every permission.
 * Used by: routes/pue-appliances.ts, pue-collections.ts, pue-registry.ts, pue-swaps.ts,
 * pue-analytics.ts, pue-yunhe.ts.
 */
import type { FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { logAction } from './audit.js';
import { PERMISSION_CATALOG, permissionsForRole } from './rbac.js';

type Needs = string | readonly string[];

/** Routes any PUE portal user may call; they only describe the signed-in person. */
const OPEN_PUE_ROUTES: ReadonlySet<string> = new Set(['GET /staff-profile', 'GET /portal-access', 'GET /my-permissions']);

const STOCK_OR_SALES = ['pue.stock.view', 'pue.sales.view', 'pue.sales.create'] as const;

export const PUE_ROUTE_PERMISSIONS: Readonly<Record<string, Needs>> = {
    // Dashboards
    'GET /analytics/swaps': 'pue.dashboard.view',
    'GET /analytics/appliances': 'pue.dashboard.view',
    'GET /appliance-management': 'pue.dashboard.view',
    'GET /appliance-customer-risk': 'pue.dashboard.view',
    'GET /appliance-summary-settings': 'pue.dashboard.view',
    'GET /revenue': 'pue.dashboard.view',
    'GET /appliance-impact': 'pue.dashboard.view',
    'GET /appliance-impact/:saleId': 'pue.dashboard.view',
    // Stock
    'GET /beverly-stations': [...STOCK_OR_SALES, 'pue.registry.view'],
    'GET /appliances/:resource': STOCK_OR_SALES,
    'GET /appliance-units/:id/lifecycle': 'pue.stock.view',
    'GET /appliance-stock-summary': 'pue.stock.view',
    'GET /appliance-transfers': 'pue.stock.view',
    'GET /appliance-stock-levels': 'pue.stock.view',
    'GET /appliance-stock-counts': 'pue.stock.view',
    'GET /appliance-inspections': 'pue.stock.view',
    'POST /appliances/:resource': 'pue.stock.manage',
    'POST /appliances/units/import': 'pue.stock.manage',
    'PATCH /appliances/:resource/:id': 'pue.stock.manage',
    'POST /appliance-transfers': 'pue.stock.manage',
    'POST /appliance-transfers/:id/close': 'pue.stock.manage',
    'POST /appliance-stock-levels': 'pue.stock.manage',
    'POST /appliance-stock-counts': 'pue.stock.manage',
    'POST /appliance-units/:id/inspection': 'pue.stock.manage',
    // Sales and payments
    'GET /appliance-payment-settings': ['pue.sales.view', 'pue.sales.create'],
    'GET /appliance-customers': ['pue.sales.view', 'pue.sales.create'],
    'GET /appliance-notice-activity': 'pue.sales.view',
    'GET /appliance-sales': 'pue.sales.view',
    'GET /appliance-sales/:id': 'pue.sales.view',
    'POST /appliance-sales': 'pue.sales.create',
    'POST /appliances/units/:id/deposit-receipt-upload': 'pue.sales.create',
    'PATCH /appliance-sales/:id/contact': 'pue.sales.create',
    'POST /appliance-sales/:id/crm-phone-sync': 'pue.sales.create',
    'POST /appliance-sales/:id/payment': 'pue.payments.record',
    'POST /appliance-sales/:id/scheduled-payment': 'pue.payments.record',
    'POST /appliance-sales/:id/paystack': 'pue.payments.record',
    'POST /appliance-sales/:id/paystack/verify': 'pue.payments.record',
    'POST /appliance-sales/:id/receipt-upload': 'pue.payments.record',
    'GET /appliance-finance-exceptions': 'pue.finance.review',
    'POST /appliance-sales/:id/reconcile-legacy': 'pue.finance.review',
    // Deployment
    'GET /deployments': 'pue.deployments.view',
    'POST /deployments/:id': 'pue.deployments.manage',
    // After-sales
    'GET /appliance-faults': 'pue.faults.view',
    'POST /appliance-faults': 'pue.faults.manage',
    'PATCH /appliance-faults/:id': 'pue.faults.manage',
    'GET /appliance-technicians': ['pue.faults.view', 'pue.deployments.view'],
    // Collections
    'GET /appliance-recovery-cases': 'pue.recovery.view',
    'GET /escalations': 'pue.recovery.view',
    'POST /appliance-sales/:id/recovery-cases': 'pue.recovery.manage',
    'PATCH /appliance-recovery-cases/:id': 'pue.recovery.manage',
    'POST /appliance-sales/:id/meter-actions': 'pue.recovery.manage',
    'POST /appliance-sales/:id/resume': 'pue.recovery.manage',
    'POST /appliance-sales/:id/end': 'pue.recovery.manage',
    'PATCH /escalations/:id': 'pue.recovery.manage',
    'POST /escalations/:id/disconnect': 'pue.recovery.manage',
    // Registry
    'GET /registry/:resource': 'pue.registry.view',
    'GET /assignments': 'pue.registry.view',
    'POST /registry/:resource': 'pue.registry.manage',
    'POST /registry/riders/import': 'pue.registry.manage',
    'PATCH /registry/:resource/:id': 'pue.registry.manage',
    'POST /assignments': 'pue.registry.manage',
    'POST /assignments/:id/end': 'pue.registry.manage',
    // Battery swap and hardware
    'GET /settings': 'pue.swaps.view',
    'GET /swaps': 'pue.swaps.view',
    'GET /swaps/:id': 'pue.swaps.view',
    'GET /batteries/:id/custody': 'pue.swaps.view',
    'POST /yunhe/query': 'pue.swaps.view',
    'POST /swaps': 'pue.swaps.manage',
    'POST /swaps/:id/payment': 'pue.swaps.manage',
    'POST /swaps/:id/paystack': 'pue.swaps.manage',
    'POST /swaps/:id/paystack/verify': 'pue.swaps.manage',
    'POST /swaps/:id/complete': 'pue.swaps.manage',
    'POST /swaps/:id/cancel': 'pue.swaps.manage',
    'POST /yunhe/command': 'pue.battery.operate',
    // Settings
    'GET /vat-settings': ['pue.sales.view', 'pue.sales.create', 'pue.stock.view', 'pue.registry.view', 'pue.settings.manage'],
    'PATCH /vat-settings': 'pue.settings.manage',
    'PATCH /appliance-payment-settings': 'pue.settings.manage',
    'PATCH /appliance-summary-settings': 'pue.settings.manage',
    'PATCH /escalation-settings': 'pue.settings.manage',
    'PATCH /settings': 'pue.settings.manage',
};

const PUE_PREFIX = '/api/v1/pue';

/** `GET /appliance-sales/:id` for a request, with or without the plugin prefix. */
export function pueRouteKey(method: string, routeUrl: string | null | undefined): string {
    const path = String(routeUrl ?? '').split('?')[0] ?? '';
    const relative = path.startsWith(`${PUE_PREFIX}/`) ? path.slice(PUE_PREFIX.length) : path;
    return `${method.toUpperCase()} ${relative || '/'}`;
}

const asList = (needs: Needs): readonly string[] => (typeof needs === 'string' ? [needs] : needs);

/** Add after `requireStaff()` in every PUE route plugin. */
export function requirePuePermission(): preHandlerHookHandler {
    return async (req: FastifyRequest, reply: FastifyReply) => {
        const actor = req.actor;
        if (!actor) return reply.code(401).send({ error: 'unauthorized', message: 'Bearer token required.' });
        const key = pueRouteKey(req.method, req.routeOptions?.url);
        if (OPEN_PUE_ROUTES.has(key)) return undefined;
        const needs = PUE_ROUTE_PERMISSIONS[key];
        if (!needs) return reply.code(403).send({ error: 'permission_not_mapped', message: `No access policy is mapped for ${key}.` });
        let grants: Set<string>;
        try { grants = await permissionsForRole(actor.role); }
        catch (error) {
            req.log.error({ err: error, role: actor.role }, 'PUE permission resolution failed');
            return reply.code(503).send({ error: 'permission_service_unavailable', message: 'Permissions could not be verified. Try again shortly.' });
        }
        const wanted = asList(needs);
        if (wanted.some((permission) => grants.has(permission))) return undefined;
        await logAction({
            actorUserId: actor.userId, actorType: 'staff', actorRole: actor.role, ip: req.ip,
            action: 'access.permission_denied', targetType: 'pue_route', targetId: key, metadata: { permission: wanted.join(' | ') },
        }).catch(() => undefined);
        return reply.code(403).send({ error: 'permission_denied', message: `Missing permission: ${wanted.join(' or ')}.`, details: { permission: wanted[0] } });
    };
}

/** The PUE permissions a role holds, so the PUE app can hide controls the server would refuse. */
export async function pueGrantsForRole(role: string): Promise<string[]> {
    if (role === 'super-admin') return PERMISSION_CATALOG.map((p) => p.key).filter((key) => key.startsWith('pue.'));
    return [...(await permissionsForRole(role))].filter((key) => key.startsWith('pue.')).sort();
}
