/**
 * Beverly PUE registry API (own CRM for battery swap).
 *
 *   GET   /api/v1/pue/registry/:resource           sites | swap-stations | bikes | batteries | riders
 *   POST  /api/v1/pue/registry/:resource           create (operators)
 *   PATCH /api/v1/pue/registry/:resource/:id       update (operators)
 *   GET   /api/v1/pue/assignments                  bike sales
 *   POST  /api/v1/pue/assignments                  sell a bike to a rider (operators)
 *   POST  /api/v1/pue/assignments/:id/end          complete, repossess or cancel (operators)
 *
 * Staff only; the shared gate requires the pue portal for X-Beverly-Portal: pue.
 * Every write is audited. Errors are safe messages, never raw database text.
 */
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { z } from 'zod';
import { adminClient } from '../db/supabase.js';
import { logAction } from '../services/audit.js';
import { pueGrantsForRole, requirePuePermission } from '../services/pue-access.js';
import { PueVatError } from '../services/pue-vat.js';
import {
    assignBike, createRegistry, endAssignment, importRiders, isRegistryResource, listAssignments, listRegistry,
    PueRegistryError, updateRegistry,
} from '../services/pue-registry.js';

const paging = z.object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
    q: z.string().max(80).optional(),
    status: z.string().max(30).optional(),
});

const route: FastifyPluginAsync = async (fastify) => {
    fastify.addHook('preHandler', fastify.requireStaff());
    fastify.addHook('preHandler', requirePuePermission());

    const fail = (reply: FastifyReply, error: unknown) => {
        if (error instanceof PueRegistryError || error instanceof PueVatError) return reply.code(error.statusCode).send({ error: error.code, message: error.message });
        throw error;
    };

    fastify.get('/staff-profile', async (req, reply) => {
        reply.header('Cache-Control', 'no-store');
        const actor = req.actor;
        if (!actor?.portalAccess?.includes('pue')) return reply.code(403).send({ error: 'portal_access_denied' });
        const { data, error } = await adminClient.from('users')
            .select('profile_picture_url')
            .or(`auth_user_id.eq.${actor.userId},user_id.eq.${actor.userId}`)
            .maybeSingle();
        if (error) {
            req.log.error({ err: error }, 'Unable to read PUE staff profile');
            return reply.code(503).send({ error: 'profile_unavailable', message: 'Staff profile is temporarily unavailable.' });
        }
        return { ok: true, profile_picture_url: data?.profile_picture_url ?? null };
    });

    fastify.get('/portal-access', async (req, reply) => {
        reply.header('Cache-Control', 'no-store');
        const access = req.actor?.portalAccess ?? [];
        if (!access.includes('pue')) return reply.code(403).send({ error: 'portal_access_denied' });
        return { ok: true, portal_access: access };
    });

    /** What this signed-in role may do in PUE. The PUE app hides what is not listed; the server still enforces every route. */
    fastify.get('/my-permissions', async (req, reply) => {
        reply.header('Cache-Control', 'no-store');
        const actor = req.actor;
        if (!actor?.portalAccess?.includes('pue')) return reply.code(403).send({ error: 'portal_access_denied' });
        try { return { ok: true, permissions: await pueGrantsForRole(actor.role) }; }
        catch (error) {
            req.log.error({ err: error, role: actor.role }, 'PUE permission lookup failed');
            return reply.code(503).send({ error: 'permission_service_unavailable', message: 'Permissions could not be verified. Try again shortly.' });
        }
    });

    fastify.get('/registry/:resource', async (req, reply) => {
        const { resource } = req.params as { resource: string };
        if (!isRegistryResource(resource)) return reply.code(404).send({ error: 'not_found', message: 'Unknown registry.' });
        try { return { ok: true, ...(await listRegistry(resource, paging.parse(req.query))) }; } catch (error) { return fail(reply, error); }
    });

    fastify.post('/registry/:resource', async (req, reply) => {
        const actor = req.actor!;
        const { resource } = req.params as { resource: string };
        if (!isRegistryResource(resource)) return reply.code(404).send({ error: 'not_found', message: 'Unknown registry.' });
        try {
            const created = await createRegistry(resource, req.body, actor.userId) as { id: string };
            await logAction({ actorUserId: actor.userId, actorType: 'staff', actorRole: actor.role, ip: req.ip, action: `pue.${resource}.created`, targetType: `pue_${resource}`, targetId: created.id });
            return reply.code(201).send({ ok: true, item: created });
        } catch (error) { return fail(reply, error); }
    });

    fastify.post('/registry/riders/import', async (req, reply) => {
        const actor = req.actor!;
        try {
            const result = await importRiders(req.body, actor.userId);
            await logAction({ actorUserId: actor.userId, actorType: 'staff', actorRole: actor.role, ip: req.ip, action: 'pue.riders.imported', targetType: 'pue_riders', targetId: 'bulk', after: { imported: result.imported } });
            return reply.code(201).send({ ok: true, ...result });
        } catch (error) { return fail(reply, error); }
    });

    fastify.patch('/registry/:resource/:id', async (req, reply) => {
        const actor = req.actor!;
        const { resource, id } = req.params as { resource: string; id: string };
        if (!isRegistryResource(resource)) return reply.code(404).send({ error: 'not_found', message: 'Unknown registry.' });
        try {
            const updated = await updateRegistry(resource, id, req.body);
            await logAction({ actorUserId: actor.userId, actorType: 'staff', actorRole: actor.role, ip: req.ip, action: `pue.${resource}.updated`, targetType: `pue_${resource}`, targetId: id, after: { fields: Object.keys(req.body as object) } });
            return { ok: true, item: updated };
        } catch (error) { return fail(reply, error); }
    });

    fastify.get('/assignments', async (req, reply) => {
        try { return { ok: true, ...(await listAssignments(paging.parse(req.query))) }; } catch (error) { return fail(reply, error); }
    });

    fastify.post('/assignments', async (req, reply) => {
        const actor = req.actor!;
        try {
            const assignment = await assignBike(req.body, actor.userId) as { id: string };
            await logAction({ actorUserId: actor.userId, actorType: 'staff', actorRole: actor.role, ip: req.ip, action: 'pue.bike_assignment.created', targetType: 'pue_bike_assignment', targetId: assignment.id, after: assignment as unknown as Record<string, unknown> });
            return reply.code(201).send({ ok: true, assignment });
        } catch (error) { return fail(reply, error); }
    });

    fastify.post('/assignments/:id/end', async (req, reply) => {
        const actor = req.actor!;
        const { id } = req.params as { id: string };
        try {
            const result = await endAssignment(id, req.body);
            await logAction({ actorUserId: actor.userId, actorType: 'staff', actorRole: actor.role, ip: req.ip, action: 'pue.bike_assignment.ended', targetType: 'pue_bike_assignment', targetId: id, metadata: { reason: result.reason }, after: result.assignment as unknown as Record<string, unknown> });
            return { ok: true, assignment: result.assignment };
        } catch (error) { return fail(reply, error); }
    });
};

export default route;
