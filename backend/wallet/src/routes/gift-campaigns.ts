/**
 * Holiday gift campaigns API (staff only), prefix /api/v1/gifts.
 *
 *   GET  /stations                         stations for the picker (live from the meter system)
 *   GET  /campaigns, /campaigns/:id        list and detail
 *   GET  /campaigns/:id/board              live dispatch board: counts, per-station progress, recipients (poll every 2-3s)
 *   GET  /campaigns/:id/events?after=      append-only event stream since an id
 *   GET  /campaigns/:id/report[.csv]       report data / CSV for the branded report
 *   GET  /campaigns/:id/report.pdf         the branded report as a file
 *   GET  /campaigns/:id/vendor-list.xlsx   per-station list vendors use to tell customers (?stationId=)
 *   GET  /campaigns/:id/vendor-email       who would be emailed which list
 *   POST /campaigns/:id/vendor-email       email each vendor the gifted meters at their stations
 *   POST /campaigns                        create (draft)
 *   POST /campaigns/:id/dry-run            build the frozen recipient list and the numbers an approver reviews
 *   POST /campaigns/:id/submit | approve | reject | cancel
 *   POST /campaigns/:id/pilot/start | retry | release   pilot gate, then the full run
 *   POST /campaigns/:id/pause | resume | kill
 */
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireGiftPermission } from '../services/gift-access.js';
import {
    approveCampaign, buildDryRun, cancelCampaign, createCampaign, getBoard, getCampaign, GiftCampaignError, killCampaign,
    listCampaigns, listEvents, pauseCampaign, rejectCampaign, releasePilot, excludePilotMeter, resumeCampaign, retryPilot, startPilot,
    submitForApproval, type GiftActor,
} from '../services/gift-campaigns.js';
import { buildGiftReport, recordReportExport } from '../services/gift-report.js';
import { buildCampaignPdf } from '../services/gift-pdf.js';
import { buildCampaignWorkbook, buildVendorWorkbook } from '../services/gift-workbook.js';
import { previewVendorEmails, sendVendorEmails } from '../services/gift-vendor-email.js';
import { listStationDirectory } from '../services/token-engine.js';

const route: FastifyPluginAsync = async (fastify) => {
    fastify.addHook('preHandler', fastify.requireStaff());
    fastify.addHook('preHandler', requireGiftPermission());

    const actorOf = (req: FastifyRequest): GiftActor => ({ userId: req.actor!.userId, role: req.actor!.role, ip: req.ip });
    const idOf = (req: FastifyRequest) => (req.params as { id: string }).id;
    const fail = (reply: FastifyReply, error: unknown) => {
        if (error instanceof GiftCampaignError) return reply.code(error.statusCode).send({ error: error.code, message: error.message });
        if (error instanceof z.ZodError) return reply.code(400).send({ error: 'invalid_request', message: 'Some fields are not valid.', issues: error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
        throw error;
    };
    const handle = (fn: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) => async (req: FastifyRequest, reply: FastifyReply) => {
        reply.header('Cache-Control', 'no-store');
        try { return await fn(req, reply); } catch (error) { return fail(reply, error); }
    };

    fastify.get('/stations', handle(async (_req, reply) => {
        try { return { ok: true, stations: await listStationDirectory() }; }
        catch { return reply.code(503).send({ error: 'stations_unavailable', message: 'The meter system did not return its station list. Try again shortly.' }); }
    }));
    fastify.get('/campaigns', handle(async () => ({ ok: true, items: await listCampaigns() })));
    fastify.get('/campaigns/:id', handle(async (req) => ({ ok: true, campaign: await getCampaign(idOf(req)) })));
    fastify.get('/campaigns/:id/board', handle(async (req) => {
        const q = req.query as Record<string, string | undefined>;
        return { ok: true, ...(await getBoard(idOf(req), { status: q.status, stationId: q.stationId, search: q.search, limit: Number(q.limit) || undefined, offset: Number(q.offset) || undefined })) };
    }));
    fastify.get('/campaigns/:id/events', handle(async (req) => {
        const after = Number((req.query as { after?: string }).after) || 0;
        return { ok: true, events: await listEvents(idOf(req), after) };
    }));

    fastify.get('/campaigns/:id/report', handle(async (req) => {
        const report = await buildGiftReport(idOf(req));
        await recordReportExport(idOf(req), actorOf(req), 'report');
        return { ok: true, report };
    }));
    fastify.get('/campaigns/:id/report.pdf', handle(async (req, reply) => {
        const report = await buildGiftReport(idOf(req));
        await recordReportExport(idOf(req), actorOf(req), 'report');
        return reply.header('Content-Type', 'application/pdf')
            .header('Content-Disposition', `attachment; filename="gift-report-${report.campaign.id}.pdf"`)
            .send(await buildCampaignPdf(report));
    }));
    const sendXlsx = (reply: FastifyReply, filename: string, file: Buffer) => reply
        .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        .header('Content-Disposition', `attachment; filename="${filename.replace(/[^\w.-]+/g, '-')}"`)
        .send(file);
    fastify.get('/campaigns/:id/report.xlsx', handle(async (req, reply) => {
        const report = await buildGiftReport(idOf(req));
        await recordReportExport(idOf(req), actorOf(req), 'report');
        return sendXlsx(reply, `gift-report-${report.campaign.id}.xlsx`, await buildCampaignWorkbook(report));
    }));
    fastify.get('/campaigns/:id/vendor-list.xlsx', handle(async (req, reply) => {
        const stationId = String((req.query as { stationId?: string }).stationId ?? '').trim();
        if (!stationId) return reply.code(400).send({ error: 'station_required', message: 'Choose a station.' });
        const report = await buildGiftReport(idOf(req));
        await recordReportExport(idOf(req), actorOf(req), 'vendor_list');
        return sendXlsx(reply, `gift-vendor-list-${stationId}.xlsx`, await buildVendorWorkbook(report, [stationId]));
    }));
    fastify.get('/campaigns/:id/vendor-email', handle(async (req) => ({ ok: true, plan: await previewVendorEmails(idOf(req)) })));
    fastify.post('/campaigns/:id/vendor-email', handle(async (req) => ({ ok: true, result: await sendVendorEmails(idOf(req), actorOf(req)) })));

    fastify.post('/campaigns', handle(async (req, reply) => reply.code(201).send({ ok: true, campaign: await createCampaign(req.body, actorOf(req)) })));
    fastify.post('/campaigns/:id/dry-run', handle(async (req) => {
        const body = z.object({ manualMeterIds: z.array(z.string().min(1)).max(20000).optional() }).parse(req.body ?? {});
        return { ok: true, ...(await buildDryRun(idOf(req), actorOf(req), body.manualMeterIds)) };
    }));
    fastify.post('/campaigns/:id/submit', handle(async (req) => ({ ok: true, campaign: await submitForApproval(idOf(req), actorOf(req)) })));
    fastify.post('/campaigns/:id/approve', handle(async (req) => {
        const body = z.object({ reviewedHash: z.string().min(16) }).parse(req.body ?? {});
        return { ok: true, campaign: await approveCampaign(idOf(req), actorOf(req), body.reviewedHash) };
    }));
    fastify.post('/campaigns/:id/reject', handle(async (req) => {
        const body = z.object({ reason: z.string().trim().min(1).max(500) }).parse(req.body ?? {});
        return { ok: true, campaign: await rejectCampaign(idOf(req), actorOf(req), body.reason) };
    }));
    fastify.post('/campaigns/:id/cancel', handle(async (req) => ({ ok: true, campaign: await cancelCampaign(idOf(req), actorOf(req)) })));
    fastify.post('/campaigns/:id/pilot/start', handle(async (req) => ({ ok: true, campaign: await startPilot(idOf(req), actorOf(req)) })));
    fastify.post('/campaigns/:id/pilot/retry', handle(async (req) => ({ ok: true, campaign: await retryPilot(idOf(req), actorOf(req)) })));
    fastify.post('/campaigns/:id/pilot/exclude', handle(async (req) => {
        const body = z.object({ recipientId: z.string().uuid(), reason: z.string().trim().min(3).max(500) }).parse(req.body ?? {});
        return { ok: true, ...(await excludePilotMeter(idOf(req), actorOf(req), body.recipientId, body.reason)) };
    }));
    fastify.post('/campaigns/:id/pilot/release', handle(async (req) => ({ ok: true, campaign: await releasePilot(idOf(req), actorOf(req)) })));
    fastify.post('/campaigns/:id/pause', handle(async (req) => ({ ok: true, campaign: await pauseCampaign(idOf(req), actorOf(req)) })));
    fastify.post('/campaigns/:id/resume', handle(async (req) => ({ ok: true, campaign: await resumeCampaign(idOf(req), actorOf(req)) })));
    fastify.post('/campaigns/:id/kill', handle(async (req) => {
        const body = z.object({ reason: z.string().trim().min(1).max(500) }).parse(req.body ?? {});
        return { ok: true, campaign: await killCampaign(idOf(req), actorOf(req), body.reason) };
    }));
};

export default route;
