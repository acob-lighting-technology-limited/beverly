/**
 * Beverly PUE appliances API.
 *
 *   GET   /api/v1/pue/appliances/:resource          types | units
 *   POST  /api/v1/pue/appliances/:resource          create (operators)
 *   PATCH /api/v1/pue/appliances/:resource/:id      update (operators)
 *   GET   /api/v1/pue/appliance-customers?q=        search Beverly CRM customers (name, phone, email, meter)
 *   GET   /api/v1/pue/appliance-sales[/:id]         sales with paid and balance
 *   POST  /api/v1/pue/appliance-sales               sell a unit; a deposit is recorded (operators)
 *   POST  /api/v1/pue/appliance-sales/:id/payment   record cash / transfer / POS (Idempotency-Key)
 *   POST  /api/v1/pue/appliance-sales/:id/end       repossess or cancel (operators)
 *   GET|POST /api/v1/pue/appliance-faults           list / report a fault
 *   PATCH /api/v1/pue/appliance-faults/:id          assign, move along or resolve a fault
 *   GET|POST /api/v1/pue/appliance-transfers        list / dispatch to another station
 *   POST  /api/v1/pue/appliance-transfers/:id/close receive or cancel
 *   GET|POST /api/v1/pue/appliance-stock-levels     minimums and low-stock alerts
 *   GET|POST /api/v1/pue/appliance-stock-counts     periodic counts
 *   GET   /api/v1/pue/appliance-inspections         returned units waiting for inspection
 *   POST  /api/v1/pue/appliance-units/:id/inspection  pass, repair or scrap
 *   GET   /api/v1/pue/deployments?status=           sales waiting for, or given, their appliance
 *   POST  /api/v1/pue/deployments/:saleId           schedule, dispatch, failed attempt, received
 *   GET   /api/v1/pue/appliance-management          arrears, collection rate, expected cash
 *   GET   /api/v1/pue/appliance-customer-risk       repayment and purchase history flag
 *   GET|PATCH /api/v1/pue/appliance-summary-settings  weekly manager email (super admin)
 *
 * Staff only (PUE portal). Writes need an operations role and are audited. No hardware is switched here.
 */
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { z } from 'zod';
import { logAction } from '../services/audit.js';
import { adminClient } from '../db/supabase.js';
import { syncPueCrmPhone } from '../services/pue-crm-phone.js';
import { PUE_OPERATOR_ROLES } from '../services/pue-access.js';
import { closeTransfer, dispatchAppliance, inspectAppliance, listInspectionQueue, listStockCounts, listStockLevels, listTechnicians, listTransfers, recordStockCount, setStockMinimum } from '../services/pue-stock.js';
import { customerRisk, getSummarySettings, managementView, updateSummarySettings } from '../services/pue-management.js';
import { listDeployments, moveDeployment } from '../services/pue-deployment.js';
import { getAppliancePaymentSettings, updateAppliancePaymentSettings } from '../services/pue-appliances.js';
import { emailAddress, listBeverlyStations, listApplianceRecoveryCases, updateSaleContact } from '../services/pue-appliances.js';
import { startAppliancePaystack, verifyAppliancePaystack } from '../services/pue-appliance-paystack.js';
import {
    applianceStockSummary, createApplianceResource, createFault, createReceiptUpload, createRecoveryCase, endApplianceSale, getApplianceSale, getApplianceLifecycle, importApplianceUnits, isApplianceResource, listApplianceResource,
    listApplianceSales, listApplianceNoticeActivity, listFaults, PueApplianceError, recordAppliancePayment, recordScheduledPayment, requestMeterAction, requireIdempotencyKey, resumeApplianceSale, searchCustomers,
    sellAppliance, updateApplianceResource, updateFault, updateRecoveryCase, mapDbError,
} from '../services/pue-appliances.js';

const paging = z.object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
    q: z.string().max(80).optional(),
    status: z.string().max(30).optional(),
    typeId: z.string().uuid().optional(),
    category: z.string().regex(/^[a-z][a-z0-9-]{1,39}$/).optional(),
    overdue: z.enum(['true', 'false']).optional(),
    scheduled: z.enum(['true']).optional(),
});

const route: FastifyPluginAsync = async (fastify) => {
    fastify.addHook('preHandler', fastify.requireStaff());

    const fail = (reply: FastifyReply, error: unknown) => {
        if (error instanceof PueApplianceError) return reply.code(error.statusCode).send({ error: error.code, message: error.message });
        throw error;
    };
    const operatorOnly = (role: string, reply: FastifyReply) => {
        if (PUE_OPERATOR_ROLES.has(role)) return true;
        reply.code(403).send({ error: 'forbidden', message: 'Your role cannot change appliances.' });
        return false;
    };
    const audit = (req: { actor?: { userId: string; role: string }; ip: string }, action: string, targetType: string, targetId: string, after?: Record<string, unknown>) =>
        logAction({ actorUserId: req.actor!.userId, actorType: 'staff', actorRole: req.actor!.role, ip: req.ip, action, targetType, targetId, ...(after ? { after } : {}) });

    fastify.get('/appliance-payment-settings', async (_req, reply) => {
        reply.header('Cache-Control', 'no-store');
        try { return { settings: await getAppliancePaymentSettings() }; } catch (error) { return fail(reply, error); }
    });
    fastify.patch('/appliance-payment-settings', async (req, reply) => {
        reply.header('Cache-Control', 'no-store');
        const actor = req.actor!;
        if (actor.role !== 'super-admin') return reply.code(403).send({ error: 'forbidden', message: 'Only a super admin can change appliance payment settings.' });
        try {
            const settings = await updateAppliancePaymentSettings(req.body, actor.userId);
            await audit(req, 'pue.appliance_payment_settings.updated', 'pue_settings', 'appliance_manual_repayments_enabled', settings);
            return { settings };
        } catch (error) { return fail(reply, error); }
    });

    fastify.get('/beverly-stations', async (_req, reply) => {
        try { const items = await listBeverlyStations(); return { ok: true, items, total: items.length }; }
        catch (error) { return fail(reply, error); }
    });

    fastify.get('/appliances/:resource', async (req, reply) => {
        const { resource } = req.params as { resource: string };
        if (!isApplianceResource(resource)) return reply.code(404).send({ error: 'not_found', message: 'Unknown appliance list.' });
        try { return { ok: true, ...(await listApplianceResource(resource, paging.parse(req.query))) }; } catch (error) { return fail(reply, error); }
    });
    fastify.get('/appliance-units/:id/lifecycle', async (req, reply) => {
        try { return { ok: true, unit: await getApplianceLifecycle((req.params as { id: string }).id) }; }
        catch (error) { return fail(reply, error); }
    });
    fastify.get('/appliance-stock-summary', async (_req, reply) => { try { return { ok: true, summary: await applianceStockSummary() }; } catch (error) { return fail(reply, error); } });

    fastify.post('/appliances/:resource', async (req, reply) => {
        const actor = req.actor!;
        if (!operatorOnly(actor.role, reply)) return undefined;
        const { resource } = req.params as { resource: string };
        if (!isApplianceResource(resource)) return reply.code(404).send({ error: 'not_found', message: 'Unknown appliance list.' });
        try {
            const created = await createApplianceResource(resource, req.body, actor.userId) as { id?: string; key?: string };
            await audit(req, `pue.appliance_${resource}.created`, `pue_appliance_${resource}`, (created.id ?? created.key)!);
            return reply.code(201).send({ ok: true, item: created });
        } catch (error) { return fail(reply, error); }
    });

    fastify.post('/appliances/units/import', async (req, reply) => {
        const actor = req.actor!;
        if (!operatorOnly(actor.role, reply)) return undefined;
        try {
            const result = await importApplianceUnits(req.body, actor.userId);
            await audit(req, 'pue.appliance_units.imported', 'pue_appliance_units', 'bulk', { imported: result.imported });
            return reply.code(201).send({ ok: true, ...result });
        } catch (error) { return fail(reply, error); }
    });

    fastify.patch('/appliances/:resource/:id', async (req, reply) => {
        const actor = req.actor!;
        if (!operatorOnly(actor.role, reply)) return undefined;
        const { resource, id } = req.params as { resource: string; id: string };
        if (!isApplianceResource(resource)) return reply.code(404).send({ error: 'not_found', message: 'Unknown appliance list.' });
        try {
            const updated = await updateApplianceResource(resource, id, req.body);
            await audit(req, `pue.appliance_${resource}.updated`, `pue_appliance_${resource}`, id, { fields: Object.keys(req.body as object) });
            return { ok: true, item: updated };
        } catch (error) { return fail(reply, error); }
    });

    fastify.get('/appliance-customers', async (req, reply) => {
        try {
            const { q } = z.object({ q: z.string().max(80) }).parse(req.query);
            return { ok: true, items: await searchCustomers(q) };
        } catch (error) { return fail(reply, error); }
    });

    fastify.get('/appliance-notice-activity', async (_req, reply) => {
        reply.header('Cache-Control', 'no-store');
        try { return { ok: true, items: await listApplianceNoticeActivity() }; } catch (error) { return fail(reply, error); }
    });
    fastify.get('/appliance-sales', async (req, reply) => { try { return { ok: true, ...(await listApplianceSales(paging.parse(req.query))) }; } catch (error) { return fail(reply, error); } });
    fastify.get('/appliance-sales/:id', async (req, reply) => { try { return { ok: true, sale: await getApplianceSale((req.params as { id: string }).id) }; } catch (error) { return fail(reply, error); } });

    fastify.post('/appliance-sales', async (req, reply) => {
        const actor = req.actor!;
        if (!operatorOnly(actor.role, reply)) return undefined;
        if ((req.body as { overdueAction?: string } | null)?.overdueAction === 'disconnect' && actor.role !== 'super-admin') {
            return reply.code(403).send({ error: 'forbidden', message: 'Only a super admin can enable overdue meter-disconnect requests.' });
        }
        try {
            const sale = await sellAppliance(req.body, actor.userId) as { id: string; total_minor: number; deposit_minor: number; contact_phone?: string };
            await audit(req, 'pue.appliance_sale.created', 'pue_appliance_sale', sale.id, { totalMinor: sale.total_minor, depositMinor: sale.deposit_minor });
            const phoneSync = sale.contact_phone ? await syncPueCrmPhone(sale.id).catch(() => 'not_synced') : null;
            if (phoneSync) await audit(req, 'pue.crm_phone.sync', 'pue_appliance_sale', sale.id, { status: phoneSync }).catch((error) => req.log.error(error));
            return reply.code(201).send({ ok: true, sale: { ...sale, phoneSync } });
        } catch (error) { return fail(reply, error); }
    });

    fastify.post('/appliance-sales/:id/payment', async (req, reply) => {
        const actor = req.actor!;
        if (!operatorOnly(actor.role, reply)) return undefined;
        const { id } = req.params as { id: string };
        try {
            const key = requireIdempotencyKey(req.headers['idempotency-key']);
            await recordAppliancePayment(id, req.body, key, actor.userId);
            const body = req.body as { amountMinor?: number; method?: string };
            await audit(req, 'pue.appliance_payment.recorded', 'pue_appliance_sale', id, { amountMinor: body.amountMinor, method: body.method });
            return reply.code(201).send({ ok: true, sale: await getApplianceSale(id) });
        } catch (error) { return fail(reply, error); }
    });

    fastify.post('/appliance-sales/:id/scheduled-payment', async (req, reply) => {
        const actor = req.actor!;
        if (!operatorOnly(actor.role, reply)) return undefined;
        const { id } = req.params as { id: string };
        try {
            await recordScheduledPayment(id, req.body, requireIdempotencyKey(req.headers['idempotency-key']), actor.userId);
            await audit(req, 'pue.appliance_scheduled_payment.recorded', 'pue_appliance_sale', id);
            return reply.code(201).send({ ok: true, sale: await getApplianceSale(id) });
        } catch (error) { return fail(reply, error); }
    });
    fastify.post('/appliance-sales/:id/paystack', async (req, reply) => {
        reply.header('Cache-Control', 'no-store');
        const actor = req.actor!; if (!operatorOnly(actor.role, reply)) return undefined;
        const { id } = req.params as { id: string };
        try {
            const { instalmentIds, channel, email } = z.object({ instalmentIds: z.array(z.string().uuid()).max(24), channel: z.enum(['ussd', 'bank_transfer']).optional(), email: emailAddress.optional() }).parse(req.body);
            const checkout = await startAppliancePaystack(id, instalmentIds, actor.userId, undefined, channel, email);
            await audit(req, 'pue.appliance_paystack.started', 'pue_appliance_sale', id, { reference: checkout.reference, amountMinor: checkout.amountMinor });
            return reply.code(201).send({ ok: true, checkout });
        } catch (error) { return fail(reply, error); }
    });
    fastify.post('/appliance-sales/:id/paystack/verify', async (req, reply) => {
        reply.header('Cache-Control', 'no-store');
        if (!operatorOnly(req.actor!.role, reply)) return undefined;
        const { id } = req.params as { id: string };
        const { reference } = z.object({ reference: z.string().max(100).optional() }).parse(req.body ?? {});
        try { return { ok: true, ...(await verifyAppliancePaystack(id, true, reference)), sale: await getApplianceSale(id) }; } catch (error) { return fail(reply, error); }
    });

    fastify.patch('/appliance-sales/:id/contact', async (req, reply) => {
        const actor = req.actor!;
        if (!operatorOnly(actor.role, reply)) return undefined;
        const { id } = req.params as { id: string };
        try {
            await updateSaleContact(id, req.body);
            await audit(req, 'pue.appliance_sale.contact_updated', 'pue_appliance_sale', id);
            return { ok: true, sale: await getApplianceSale(id) };
        } catch (error) { return fail(reply, error); }
    });

    fastify.post('/appliance-sales/:id/crm-phone-sync', async (req, reply) => {
        reply.header('Cache-Control', 'no-store');
        if (!operatorOnly(req.actor!.role, reply)) return undefined;
        const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
        const status = await syncPueCrmPhone(id);
        await audit(req, 'pue.crm_phone.sync', 'pue_appliance_sale', id, { status });
        return { status };
    });

    fastify.get('/appliance-finance-exceptions', async (req, reply) => {
        reply.header('Cache-Control', 'no-store');
        if (req.actor!.role !== 'super-admin') return reply.code(403).send({ error: 'forbidden' });
        const { offset, limit } = paging.parse(req.query);
        const { data, error, count } = await adminClient.from('pue_appliance_paystack_attempts')
            .select('reference,sale_id,status,created_at,amount_minor,review_reason', { count: 'exact' })
            .or('status.eq.needs_review,and(status.eq.initialized,authorization_url.is.null,assisted_instructions.is.null)')
            .order('created_at', { ascending: false }).order('reference').range(offset, offset + limit - 1);
        if (error) return fail(reply, mapDbError(error));
        return { rows: data, count };
    });

    fastify.post('/appliance-sales/:id/reconcile-legacy', async (req, reply) => {
        reply.header('Cache-Control', 'no-store');
        const actor = req.actor!;
        if (actor.role !== 'super-admin') return reply.code(403).send({ error: 'forbidden' });
        const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
        const body = z.object({
            evidence: z.string().trim().min(5).max(500),
            term: z.union([z.literal(13), z.literal(18), z.literal(24)]),
            months: z.array(z.object({ due_on: z.iso.date(), amount_minor: z.number().int().positive() })).min(1).max(24),
        }).parse(req.body);
        const { error } = await adminClient.rpc('pue_reconcile_legacy_plan', {
            p_sale: id, p_actor: actor.userId, p_evidence: body.evidence, p_term: body.term, p_months: body.months,
        });
        if (error) return fail(reply, mapDbError(error));
        return { sale: await getApplianceSale(id) };
    });

    fastify.post('/appliance-sales/:id/receipt-upload', async (req, reply) => {
        const actor = req.actor!;
        if (!operatorOnly(actor.role, reply)) return undefined;
        try {
            const { id } = req.params as { id: string };
            const body = z.object({ fileName: z.string().min(1).max(180), contentType: z.string().min(3).max(100) }).parse(req.body);
            return { ok: true, upload: await createReceiptUpload(id, body.fileName, body.contentType) };
        } catch (error) { return fail(reply, error); }
    });

    fastify.get('/appliance-recovery-cases', async (req, reply) => {
        reply.header('Cache-Control', 'no-store');
        try { return { ok: true, ...(await listApplianceRecoveryCases(paging.parse(req.query))) }; }
        catch (error) { return fail(reply, error); }
    });
    fastify.post('/appliance-sales/:id/recovery-cases', async (req, reply) => {
        const actor = req.actor!; if (!operatorOnly(actor.role, reply)) return undefined;
        const { id } = req.params as { id: string };
        try { const item = await createRecoveryCase(id, req.body, actor.userId); await audit(req, 'pue.appliance_recovery.opened', 'pue_appliance_sale', id); return reply.code(201).send({ ok: true, item }); } catch (error) { return fail(reply, error); }
    });
    fastify.patch('/appliance-recovery-cases/:id', async (req, reply) => {
        const actor = req.actor!; if (!operatorOnly(actor.role, reply)) return undefined;
        const { id } = req.params as { id: string };
        try { const item = await updateRecoveryCase(id, req.body); await audit(req, 'pue.appliance_recovery.updated', 'pue_appliance_recovery_case', id); return { ok: true, item }; } catch (error) { return fail(reply, error); }
    });
    fastify.post('/appliance-sales/:id/meter-actions', async (req, reply) => {
        const actor = req.actor!;
        if (actor.role !== 'super-admin') return reply.code(403).send({ error: 'forbidden', message: 'Only a super admin can request meter control.' });
        const { id } = req.params as { id: string };
        try { const item = await requestMeterAction(id, req.body, actor.userId); await audit(req, 'pue.appliance_meter_action.requested', 'pue_appliance_sale', id, { action: item.action, status: item.status }); return reply.code(202).send({ ok: true, item }); } catch (error) { return fail(reply, error); }
    });

    fastify.post('/appliance-sales/:id/resume', async (req, reply) => {
        const actor = req.actor!;
        if (!operatorOnly(actor.role, reply)) return undefined;
        const { id } = req.params as { id: string };
        try {
            const sale = await resumeApplianceSale(id, req.body, actor.userId);
            await audit(req, 'pue.appliance_sale.resumed', 'pue_appliance_sale', id);
            return { ok: true, sale };
        } catch (error) { return fail(reply, error); }
    });

    fastify.post('/appliance-sales/:id/end', async (req, reply) => {
        const actor = req.actor!;
        if (!operatorOnly(actor.role, reply)) return undefined;
        const { id } = req.params as { id: string };
        try {
            const { sale, reason } = await endApplianceSale(id, req.body, actor.userId);
            await audit(req, 'pue.appliance_sale.ended', 'pue_appliance_sale', id, { reason });
            return { ok: true, sale };
        } catch (error) { return fail(reply, error); }
    });

    fastify.get('/appliance-faults', async (req, reply) => { try { return { ok: true, ...(await listFaults(paging.parse(req.query))) }; } catch (error) { return fail(reply, error); } });

    fastify.post('/appliance-faults', async (req, reply) => {
        const actor = req.actor!;
        if (!operatorOnly(actor.role, reply)) return undefined;
        try {
            const fault = await createFault(req.body, actor.userId) as { id: string };
            await audit(req, 'pue.appliance_fault.reported', 'pue_appliance_fault', fault.id);
            return reply.code(201).send({ ok: true, fault });
        } catch (error) { return fail(reply, error); }
    });

    fastify.patch('/appliance-faults/:id', async (req, reply) => {
        const actor = req.actor!;
        if (!operatorOnly(actor.role, reply)) return undefined;
        const { id } = req.params as { id: string };
        try {
            const assigns = Boolean((req.body as { assignedTo?: string | null } | null)?.assignedTo);
            const fault = await updateFault(id, req.body, assigns ? await listTechnicians() : []);
            await audit(req, 'pue.appliance_fault.updated', 'pue_appliance_fault', id, { status: (req.body as { status?: string }).status });
            return { ok: true, fault };
        } catch (error) { return fail(reply, error); }
    });

    const read = (path: string, key: string, load: (query: Record<string, string>) => Promise<unknown>) =>
        fastify.get(path, async (req, reply) => {
            reply.header('Cache-Control', 'no-store');
            try { return { ok: true, [key]: await load(req.query as Record<string, string>) }; }
            catch (error) { return fail(reply, error); }
        });
    const write = (path: string, action: string, targetType: string, run: (body: unknown, actorId: string, id: string) => Promise<{ target: string; result: unknown }>) =>
        fastify.post(path, async (req, reply) => {
            const actor = req.actor!;
            if (!operatorOnly(actor.role, reply)) return undefined;
            try {
                const { target, result } = await run(req.body, actor.userId, (req.params as { id?: string }).id ?? '');
                await audit(req, action, targetType, target, req.body as Record<string, unknown>);
                return { ok: true, item: result };
            } catch (error) { return fail(reply, error); }
        });

    read('/appliance-management', 'view', () => managementView());
    read('/appliance-customer-risk', 'risk', (query) => customerRisk(query));
    read('/appliance-summary-settings', 'settings', () => getSummarySettings());
    fastify.patch('/appliance-summary-settings', async (req, reply) => {
        const actor = req.actor!;
        if (actor.role !== 'super-admin') return reply.code(403).send({ error: 'forbidden', message: 'Only a super admin can turn the weekly summary on or off.' });
        try {
            const settings = await updateSummarySettings(req.body, actor.userId);
            await audit(req, 'pue.appliance_summary_settings.updated', 'pue_settings', 'appliance_weekly_summary_enabled', settings);
            return { ok: true, settings };
        } catch (error) { return fail(reply, error); }
    });
    fastify.get('/deployments', async (req, reply) => {
        reply.header('Cache-Control', 'no-store');
        try { return { ok: true, ...(await listDeployments((req.query as { status?: string }).status)) }; }
        catch (error) { return fail(reply, error); }
    });
    write('/deployments/:id', 'pue.appliance_deployment.moved', 'pue_appliance_sale', async (body, actorId, id) => ({ target: id, result: await moveDeployment(id, body, actorId) }));
    read('/appliance-technicians', 'items', () => listTechnicians());
    read('/appliance-transfers', 'items', (query) => listTransfers(query.status));
    read('/appliance-stock-levels', 'items', () => listStockLevels());
    read('/appliance-stock-counts', 'items', () => listStockCounts());
    read('/appliance-inspections', 'items', () => listInspectionQueue());
    write('/appliance-transfers', 'pue.appliance_transfer.dispatched', 'pue_appliance_transfer', async (body, actorId) => {
        const item = await dispatchAppliance(body, actorId); return { target: item.id, result: item };
    });
    write('/appliance-transfers/:id/close', 'pue.appliance_transfer.closed', 'pue_appliance_transfer', async (body, actorId, id) => ({ target: id, result: await closeTransfer(id, body, actorId) }));
    write('/appliance-stock-levels', 'pue.appliance_stock_minimum.set', 'pue_appliance_stock_minimum', async (body, actorId) => {
        const item = await setStockMinimum(body, actorId); return { target: `${item.stationId}:${item.typeId}`, result: item };
    });
    write('/appliance-stock-counts', 'pue.appliance_stock_count.recorded', 'pue_appliance_stock_count', async (body, actorId) => {
        const item = await recordStockCount(body, actorId) as { id: string }; return { target: item.id, result: item };
    });
    write('/appliance-units/:id/inspection', 'pue.appliance_unit.inspected', 'pue_appliance', async (body, actorId, id) => ({ target: id, result: await inspectAppliance(id, body, actorId) }));
};

export default route;
