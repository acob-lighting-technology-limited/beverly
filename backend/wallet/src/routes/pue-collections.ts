/**
 * Beverly PUE collections, revenue and appliance impact API (staff only).
 *
 *   GET   /api/v1/pue/escalations                    open escalation cases and stage days
 *   PATCH /api/v1/pue/escalations/:id                record the call or visit, promise, assignee (operators)
 *   POST  /api/v1/pue/escalations/:id/disconnect     approve or reject a disconnect request (super admin)
 *   PATCH /api/v1/pue/escalation-settings            days at each stage (super admin)
 *   GET   /api/v1/pue/revenue?from=&to=              appliance revenue position and ledger
 *   GET   /api/v1/pue/appliance-impact[/:saleId]     use before and after the appliance
 */
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { logAction } from '../services/audit.js';
import { PUE_OPERATOR_ROLES } from '../services/pue-access.js';
import { PueApplianceError } from '../services/pue-appliances.js';
import { decideDisconnect, getStageDays, listEscalations, updateEscalation, updateStageDays } from '../services/pue-escalation.js';
import { impactReport, impactSeries } from '../services/pue-impact.js';
import { revenueReport } from '../services/pue-revenue.js';

const route: FastifyPluginAsync = async (fastify) => {
    fastify.addHook('preHandler', fastify.requireStaff());

    const fail = (reply: FastifyReply, error: unknown) => {
        if (error instanceof PueApplianceError) return reply.code(error.statusCode).send({ error: error.code, message: error.message });
        throw error;
    };
    const audit = (req: FastifyRequest, action: string, targetType: string, targetId: string) =>
        logAction({ actorUserId: req.actor!.userId, actorType: 'staff', actorRole: req.actor!.role, ip: req.ip, action, targetType, targetId, after: req.body as Record<string, unknown> });
    const forbidden = (reply: FastifyReply, message: string) => reply.code(403).send({ error: 'forbidden', message });
    const read = (path: string, load: (req: FastifyRequest) => Promise<Record<string, unknown>>) =>
        fastify.get(path, async (req, reply) => {
            reply.header('Cache-Control', 'no-store');
            try { return { ok: true, ...(await load(req)) }; } catch (error) { return fail(reply, error); }
        });

    read('/escalations', async () => ({ items: await listEscalations(), settings: await getStageDays() }));
    read('/revenue', async (req) => ({ report: await revenueReport(req.query) }));
    read('/appliance-impact', async () => ({ report: await impactReport() }));
    read('/appliance-impact/:saleId', async (req) => ({ series: await impactSeries((req.params as { saleId: string }).saleId) }));

    fastify.patch('/escalations/:id', async (req, reply) => {
        if (!PUE_OPERATOR_ROLES.has(req.actor!.role)) return forbidden(reply, 'Your role cannot change collections.');
        const { id } = req.params as { id: string };
        try {
            const item = await updateEscalation(id, req.body);
            await audit(req, 'pue.appliance_escalation.updated', 'pue_appliance_recovery_case', id);
            return { ok: true, item };
        } catch (error) { return fail(reply, error); }
    });
    fastify.post('/escalations/:id/disconnect', async (req, reply) => {
        if (req.actor!.role !== 'super-admin') return forbidden(reply, 'Only a super admin can decide a disconnect.');
        const { id } = req.params as { id: string };
        try {
            const item = await decideDisconnect(id, req.body, req.actor!.userId);
            await audit(req, 'pue.appliance_escalation.disconnect_decided', 'pue_appliance_recovery_case', id);
            return { ok: true, item };
        } catch (error) { return fail(reply, error); }
    });
    fastify.patch('/escalation-settings', async (req, reply) => {
        if (req.actor!.role !== 'super-admin') return forbidden(reply, 'Only a super admin can change the stage days.');
        try {
            const settings = await updateStageDays(req.body, req.actor!.userId);
            await audit(req, 'pue.appliance_escalation_settings.updated', 'pue_settings', 'appliance_escalation_days');
            return { ok: true, settings };
        } catch (error) { return fail(reply, error); }
    });
};

export default route;
