import { defineStore } from 'pinia';
import { ApiError, api } from '../lib/api';
import { downloadAuthedFile } from '../lib/export';
import { FINAL_STATUSES, LIVE_STATUSES } from '../lib/gift-format';

export interface GiftCampaign {
    id: string; name: string; occasion: string; status: string; audience_source: string;
    purchased_within_days: number | null; reporting_within_days: number | null;
    station_scope: 'all' | 'selected'; station_ids: string[];
    kwh_per_meter: number | string; max_total_kwh: number | string | null;
    estimated_total_kwh: number | string | null; estimated_total_minor: number | string | null;
    funding_source: string; funding_note: string | null; notify_mode: string;
    scheduled_at: string | null; timezone: string; batch_size: number; batch_interval_seconds: number; pilot_size: number;
    message_template: string | null;
    dry_run_at: string | null; dry_run_hash: string | null; dry_run_summary: DryRunSummary | Record<string, never>;
    created_by: string; approved_by: string | null; approved_at: string | null;
    rejection_reason: string | null; kill_reason: string | null;
    started_at: string | null; finished_at: string | null; pilot_released_at: string | null; created_at: string;
}

export interface DryRunSummary {
    included: number; excluded: number; exclusionReasons: Record<string, number>; notInScope: number;
    estimatedTotalKwh: number; estimatedTotalMinor: number;
    byStation: Record<string, { meters: number; kwh: number }>; pilotMeterIds: string[];
    reach: { smsContactable: number; emailContactable: number; nameUnknown: number }; notifyMode: string;
}

export interface BoardRecipient {
    id: string; meter_id: string; customer_name: string | null; station_id: string | null; status: string; is_pilot: boolean;
    attempts: number; dispatched_at: string | null; delivered_at: string | null; units_kwh: number | string | null;
    last_error: string | null; exclusion_reason: string | null; sms_status: string; email_status: string; provider_receipt_ref: string | null;
}

export interface DispatcherHealth { installed: boolean; lastRunAt: string | null; lastError: string | null; ageSeconds: number | null }

export interface Board {
    dispatcher?: DispatcherHealth;
    campaign: { id: string; name: string; occasion: string; status: string; kwhPerMeter: number | string; maxTotalKwh: number | string | null; notifyMode: string; scheduledAt: string | null; startedAt: string | null; finishedAt: string | null; pilotReleasedAt: string | null };
    analytics: {
        total: number; counts: Record<string, number>; byStation: Record<string, Record<string, number>>; kwhDelivered: number;
        lastDeliveredAt: string | null; deliveredPercent: number; perMinute: number; etaMinutes: number | null; failureReasons: Record<string, number>;
    };
    recipients: { items: BoardRecipient[]; total: number; limit: number; offset: number };
    lastEventId: number;
}

export interface BoardQuery { status?: string; stationId?: string; search?: string; limit?: number; offset?: number }

export interface VendorEmailPlan {
    vendors: Array<{ vendorId: string; vendorName: string; email: string; stations: string[]; meters: number; alreadySent: boolean }>;
    vendorsWithoutEmail: string[];
    stationsWithoutVendor: Array<{ stationId: string; meters: number }>;
}
export interface VendorEmailResult { sent: number; skipped: number; failed: Array<{ vendorName: string; message: string }> }

export interface GiftReport {
    generatedAt: string; complete: boolean;
    campaign: Record<string, any>;
    summary: { recipients: number; excluded: number; delivered: number; failed: number; review: number; notDispatched: number; kwhDelivered: number; estimatedTotalKwh: number | null; estimatedTotalMinor: number | null; firstDeliveredAt: string | null; lastDeliveredAt: string | null; sms: { sent: number; failed: number; noContact: number }; email: { sent: number; failed: number; noContact: number } };
    reconciliation: { statusCountsTotal: number; recipientsSaved: number; balanced: boolean };
    stations: Record<string, { meters: number; delivered: number; failed: number; review: number; excluded: number; kwh: number }>;
    recipients: Array<{ meterId: string; customerName: string | null; stationId: string | null; status: string; pilot: boolean; dispatchedAt: string | null; deliveredAt: string | null; kwh: number | null; receipt: string | null; attempts: number; note: string | null; sms: string; email: string }>;
}

const BASE = '/api/v1/gifts';
const MIN_DELAY_MS = 3000;
const MAX_DELAY_MS = 30000;

export function giftErrorMessage(error: unknown): string {
    if (error instanceof ApiError) {
        const issues = (error.details as { issues?: Array<{ path: string; message: string }> } | undefined)?.issues;
        if (issues?.length) return issues.map((i) => `${i.path || 'Field'}: ${i.message}`).join(' · ');
        return error.message || 'The request failed.';
    }
    return error instanceof Error ? error.message : 'Something went wrong.';
}

let timer: ReturnType<typeof setTimeout> | null = null;
let generation = 0;

export const useGiftStore = defineStore('gifts', {
    state: () => ({
        campaigns: [] as GiftCampaign[],
        campaign: null as GiftCampaign | null,
        board: null as Board | null,
        boardError: '' as string,
        boardUpdatedAt: null as number | null,
        loading: false,
        error: '' as string,
        busy: false,
    }),
    getters: {
        isLive: (s) => Boolean(s.campaign && LIVE_STATUSES.includes(s.campaign.status)),
        isFinal: (s) => Boolean(s.campaign && FINAL_STATUSES.includes(s.campaign.status)),
    },
    actions: {
        async loadCampaigns() {
            this.loading = true; this.error = '';
            try { this.campaigns = (await api.get<{ items: GiftCampaign[] }>(`${BASE}/campaigns`)).items ?? []; }
            catch (e) { this.error = giftErrorMessage(e); }
            finally { this.loading = false; }
        },
        async loadCampaign(id: string) {
            this.error = '';
            try { this.campaign = (await api.get<{ campaign: GiftCampaign }>(`${BASE}/campaigns/${id}`)).campaign; }
            catch (e) { this.error = giftErrorMessage(e); throw e; }
        },
        async createCampaign(input: Record<string, unknown>): Promise<GiftCampaign> {
            const res = await api.post<{ campaign: GiftCampaign }>(`${BASE}/campaigns`, input);
            return res.campaign;
        },
        /** Runs one lifecycle step, then reloads the campaign. Errors are rethrown for the caller to show. */
        async act(id: string, step: 'dry-run' | 'submit' | 'approve' | 'reject' | 'cancel' | 'pilot/start' | 'pilot/retry' | 'pilot/exclude' | 'pilot/release' | 'pause' | 'resume' | 'kill', body?: Record<string, unknown>) {
            this.busy = true;
            try {
                const res = await api.post<{ campaign?: GiftCampaign }>(`${BASE}/campaigns/${id}/${step}`, body ?? {});
                if (res.campaign) this.campaign = res.campaign;
                await this.loadCampaign(id);
                return res;
            } finally { this.busy = false; }
        },
        async fetchBoard(id: string, query: BoardQuery = {}) {
            const params = new URLSearchParams();
            for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '' && v !== null) params.set(k, String(v));
            const res = await api.get<Board & { ok: boolean }>(`${BASE}/campaigns/${id}/board${params.size ? `?${params}` : ''}`);
            this.board = res;
            this.boardUpdatedAt = Date.now();
            this.boardError = '';
        },
        /**
         * Poll the board every 3 s (backing off to 30 s on errors) while the campaign is live. A new call replaces any
         * older loop, polls never overlap, and a hidden tab waits instead of hammering the server.
         */
        startBoardPolling(id: string, getQuery: () => BoardQuery) {
            this.stopBoardPolling();
            const mine = ++generation;
            let delay = MIN_DELAY_MS;
            const tick = async () => {
                if (mine !== generation) return;
                if (typeof document !== 'undefined' && document.hidden) { timer = setTimeout(tick, MIN_DELAY_MS); return; }
                try {
                    await this.fetchBoard(id, getQuery());
                    await this.loadCampaign(id).catch(() => undefined);
                    delay = MIN_DELAY_MS;
                } catch (e) {
                    this.boardError = giftErrorMessage(e);
                    delay = Math.min(delay * 2, MAX_DELAY_MS);
                }
                if (mine !== generation) return;
                if (this.isFinal) return; // one last refresh happened above; nothing more will change
                timer = setTimeout(tick, delay);
            };
            void tick();
        },
        stopBoardPolling() {
            generation += 1;
            if (timer) clearTimeout(timer);
            timer = null;
        },
        async fetchReport(id: string): Promise<GiftReport> {
            return (await api.get<{ report: GiftReport }>(`${BASE}/campaigns/${id}/report`)).report;
        },
        downloadReportPdf(id: string) { return downloadAuthedFile(`${BASE}/campaigns/${id}/report.pdf`, `gift-report-${id.slice(0, 8)}`, 'pdf'); },
        downloadReportXlsx(id: string) { return downloadAuthedFile(`${BASE}/campaigns/${id}/report.xlsx`, `gift-report-${id.slice(0, 8)}`, 'xlsx'); },
        downloadVendorList(id: string, stationId: string) {
            return downloadAuthedFile(`${BASE}/campaigns/${id}/vendor-list.xlsx?stationId=${encodeURIComponent(stationId)}`, `gift-vendor-list-${stationId}`, 'xlsx');
        },
        async previewVendorEmails(id: string): Promise<VendorEmailPlan> {
            return (await api.get<{ plan: VendorEmailPlan }>(`${BASE}/campaigns/${id}/vendor-email`)).plan;
        },
        async sendVendorEmails(id: string): Promise<VendorEmailResult> {
            return (await api.post<{ result: VendorEmailResult }>(`${BASE}/campaigns/${id}/vendor-email`, {})).result;
        },
        reset() { this.stopBoardPolling(); this.campaign = null; this.board = null; this.boardError = ''; this.error = ''; },
    },
});
