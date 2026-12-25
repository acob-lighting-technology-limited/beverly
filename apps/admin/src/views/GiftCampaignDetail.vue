<template>
  <AppShell :title="campaign?.name || 'Gift campaign'">
    <div v-if="loadError" class="bw-error-banner" role="alert">
      <span>{{ loadError }}</span>
      <RouterLink class="bw-btn bw-btn-sm" to="/gifts">Back to campaigns</RouterLink>
    </div>
    <div v-else-if="!campaign" class="bw-card"><div v-for="n in 4" :key="n" class="bw-skeleton" style="margin: var(--s-2)"></div></div>

    <template v-else>
      <div v-if="notice" class="bw-success-banner" role="status" data-testid="gift-notice">{{ notice }}</div>
      <div v-if="actionError" class="bw-error-banner" role="alert" data-testid="gift-action-error">{{ actionError }}</div>
      <div v-if="gifts.boardError" class="bw-error-banner" role="alert">Live updates are failing, retrying: {{ gifts.boardError }}</div>
      <div v-if="dispatcherWarning" class="bw-error-banner" role="alert" data-testid="gift-dispatcher-warning">{{ dispatcherWarning }}</div>

      <header class="gift-head">
        <div>
          <span class="bw-badge" :class="`bw-badge-${campaignStatusTone(campaign.status)}`" data-testid="gift-status">{{ campaignStatusLabel(campaign.status) }}</span>
          <span class="gift-sub">{{ campaign.occasion }} · {{ formatKwh(campaign.kwh_per_meter) }} per meter · cap {{ formatKwh(campaign.max_total_kwh) }}</span>
          <span v-if="campaign.scheduled_at" class="gift-sub">Scheduled for {{ formatWhen(campaign.scheduled_at) }}</span>
          <span v-if="campaign.rejection_reason" class="gift-sub">Rejected: {{ campaign.rejection_reason }}</span>
          <span v-if="campaign.kill_reason" class="gift-sub">Stopped: {{ campaign.kill_reason }}</span>
        </div>
        <div class="gift-actions">
          <button v-for="a in actions" :key="a.key" type="button" class="bw-btn bw-btn-sm" :class="a.tone === 'primary' ? 'bw-btn-primary' : a.tone === 'danger' ? 'bw-btn-danger' : ''"
            :disabled="gifts.busy || a.disabled" :title="a.hint" :data-testid="`gift-action-${a.key}`" @click="a.run()">{{ a.label }}</button>
        </div>
      </header>

      <!-- Dry-run review -->
      <section v-if="summary" class="bw-card gift-block" data-testid="gift-dryrun" aria-label="Dry-run review">
        <h2 class="gift-h">Dry-run review</h2>
        <p class="gift-sub">Built {{ formatWhen(campaign.dry_run_at) }}. The approver must review these numbers before approving.</p>
        <div class="bw-kpi-grid">
          <article class="bw-kpi"><span class="bw-kpi-label">Meters to gift</span><strong class="bw-kpi-value" data-testid="gift-included">{{ summary.included }}</strong></article>
          <article class="bw-kpi"><span class="bw-kpi-label">Excluded</span><strong class="bw-kpi-value">{{ summary.excluded }}</strong></article>
          <article class="bw-kpi"><span class="bw-kpi-label">Total kWh</span><strong class="bw-kpi-value">{{ formatKwh(summary.estimatedTotalKwh) }}</strong></article>
          <article class="bw-kpi"><span class="bw-kpi-label">Estimated cost</span><strong class="bw-kpi-value">{{ naira(summary.estimatedTotalMinor) }}</strong></article>
          <article class="bw-kpi"><span class="bw-kpi-label">Reachable by SMS</span><strong class="bw-kpi-value">{{ summary.reach?.smsContactable ?? 0 }}</strong></article>
          <article class="bw-kpi"><span class="bw-kpi-label">Reachable by email</span><strong class="bw-kpi-value">{{ summary.reach?.emailContactable ?? 0 }}</strong></article>
        </div>
        <p class="gift-sub">The rest are told through vendor lists and the token on the meter. The cost is an estimate from tariff prices.</p>
        <div v-if="Object.keys(summary.exclusionReasons ?? {}).length" class="gift-chips">
          <span v-for="(n, r) in summary.exclusionReasons" :key="r" class="bw-badge bw-badge-neutral">{{ reasonLabel(String(r)) }}: {{ n }}</span>
        </div>
        <div class="bw-table-wrapper">
          <table class="bw-table">
            <thead><tr><th>Station</th><th>Meters</th><th>kWh</th></tr></thead>
            <tbody>
              <tr v-for="(v, st) in summary.byStation" :key="st"><td>{{ st }}</td><td>{{ v.meters }}</td><td>{{ formatKwh(v.kwh) }}</td></tr>
            </tbody>
          </table>
        </div>
        <p class="gift-sub">Pilot meters: {{ (summary.pilotMeterIds ?? []).join(', ') || 'none chosen' }}. Review code <code>{{ (campaign.dry_run_hash ?? '').slice(0, 12) }}</code></p>
      </section>
      <section v-if="rebuildNeedsList" class="bw-card gift-block">
        <label class="bw-label" for="gift-rebuild-list">Meter numbers for the rebuild (this campaign uses a pasted list)</label>
        <textarea id="gift-rebuild-list" v-model="manualText" class="bw-textarea" rows="4" data-testid="gift-rebuild-list"></textarea>
      </section>

      <!-- Live board -->
      <section v-if="showBoard && board" class="bw-card gift-block" data-testid="gift-board" aria-label="Live dispatch board">
        <h2 class="gift-h">Live dispatch <span v-if="gifts.isLive" class="gift-live">updating every few seconds</span></h2>
        <div class="gift-progress" role="progressbar" :aria-valuenow="board.analytics.deliveredPercent" aria-valuemin="0" aria-valuemax="100" :aria-label="`${board.analytics.deliveredPercent}% delivered`">
          <span :style="{ width: board.analytics.deliveredPercent + '%' }"></span>
        </div>
        <div class="bw-kpi-grid">
          <article class="bw-kpi success-tone"><span class="bw-kpi-label">Delivered</span><strong class="bw-kpi-value" data-testid="gift-delivered">{{ board.analytics.counts.delivered ?? 0 }}</strong><span class="bw-kpi-note">of {{ board.analytics.total }} ({{ board.analytics.deliveredPercent }}%)</span></article>
          <article class="bw-kpi"><span class="bw-kpi-label">kWh delivered</span><strong class="bw-kpi-value">{{ formatKwh(board.analytics.kwhDelivered) }}</strong></article>
          <article class="bw-kpi"><span class="bw-kpi-label">Waiting</span><strong class="bw-kpi-value">{{ waiting }}</strong></article>
          <article class="bw-kpi warn-tone"><span class="bw-kpi-label">Retrying</span><strong class="bw-kpi-value">{{ board.analytics.counts.failed ?? 0 }}</strong></article>
          <article class="bw-kpi danger-tone"><span class="bw-kpi-label">Needs review</span><strong class="bw-kpi-value" data-testid="gift-review-count">{{ board.analytics.counts.review ?? 0 }}</strong></article>
          <article class="bw-kpi"><span class="bw-kpi-label">Speed</span><strong class="bw-kpi-value">{{ board.analytics.perMinute }}/min</strong><span class="bw-kpi-note">{{ formatEta(board.analytics.etaMinutes) }}</span></article>
        </div>
        <p class="gift-sub">Last delivery {{ formatWhen(board.analytics.lastDeliveredAt) }} · refreshed {{ refreshedText }}</p>
        <div v-if="Object.keys(board.analytics.failureReasons).length" class="gift-chips">
          <span v-for="(n, r) in board.analytics.failureReasons" :key="r" class="bw-badge bw-badge-warning">{{ reasonLabel(String(r)) }}: {{ n }}</span>
        </div>

        <div class="bw-filter-bar">
          <input v-model="search" class="bw-input bw-input-sm" placeholder="Search meter number" aria-label="Search meter number" data-testid="gift-search" @input="onFilter" />
          <select v-model="statusFilter" class="bw-select bw-select-sm" aria-label="Filter by status" data-testid="gift-status-filter" @change="onFilter">
            <option value="">All statuses</option>
            <option v-for="s in ['queued','claimed','sending','delivered','failed','review','excluded']" :key="s" :value="s">{{ recipientStatusLabel(s) }}</option>
          </select>
          <select v-model="stationFilter" class="bw-select bw-select-sm" aria-label="Filter by station" data-testid="gift-station-filter" @change="onFilter">
            <option value="">All stations</option>
            <option v-for="st in Object.keys(board.analytics.byStation)" :key="st" :value="st">{{ st }}</option>
          </select>
        </div>
        <div class="bw-table-wrapper">
          <table class="bw-table" data-testid="gift-recipients">
            <thead><tr><th>Customer</th><th>Meter</th><th>Station</th><th>Status</th><th>Dispatched</th><th>kWh</th><th>Note</th><th v-if="canExcludeAny"><span class="bw-sr-only">Actions</span></th></tr></thead>
            <tbody>
              <tr v-for="r in board.recipients.items" :key="r.id">
                <td>{{ r.customer_name || 'Name not on file' }}<span v-if="r.is_pilot" class="bw-badge bw-badge-info gift-pilot">Pilot</span></td>
                <td class="bw-mono">{{ r.meter_id }}</td>
                <td>{{ r.station_id || '—' }}</td>
                <td><span class="bw-badge" :class="`bw-badge-${recipientStatusTone(r.status)}`">{{ recipientStatusLabel(r.status) }}</span></td>
                <td class="bw-text-sm">{{ formatWhen(r.delivered_at || r.dispatched_at) }}</td>
                <td>{{ formatKwh(r.units_kwh) }}</td>
                <td class="bw-text-sm">{{ reasonLabel(r.exclusion_reason || r.last_error) }}</td>
                <td v-if="canExcludeAny">
                  <button v-if="canExclude(r)" type="button" class="bw-btn bw-btn-sm bw-btn-danger" :data-testid="`gift-exclude-${r.meter_id}`" @click="askExclude(r)">Exclude</button>
                </td>
              </tr>
              <tr v-if="!board.recipients.items.length"><td :colspan="canExcludeAny ? 8 : 7" class="bw-empty">No meters match.</td></tr>
            </tbody>
          </table>
        </div>
        <WalletTablePagination :page="page" :page-size="pageSize" :total-items="board.recipients.total" item-label="meters" @change="onPage" />
      </section>

      <!-- Report -->
      <section v-if="reportReady" class="bw-card gift-block" data-testid="gift-report" aria-label="Report">
        <h2 class="gift-h">Report</h2>
        <p v-if="report && !report.reconciliation.balanced" class="bw-error-banner" role="alert">The report does not balance: the status counts do not match the saved recipients. Do not circulate it.</p>
        <div class="gift-actions">
          <button class="bw-btn bw-btn-primary bw-btn-sm" type="button" :disabled="reportLoading" data-testid="gift-report-pdf" @click="downloadPdf">Branded report (PDF)</button>
          <button class="bw-btn bw-btn-sm" type="button" data-testid="gift-report-xlsx" @click="run(() => gifts.downloadReportXlsx(campaign!.id))">All meters (Excel)</button>
        </div>
        <div v-if="stationKeys.length" class="gift-actions">
          <label class="bw-label" for="gift-vendor-station">Vendor list for</label>
          <select id="gift-vendor-station" v-model="vendorStation" class="bw-select bw-select-sm" data-testid="gift-vendor-station">
            <option value="">Choose a station</option>
            <option v-for="st in stationKeys" :key="st" :value="st">{{ st }}</option>
          </select>
          <button class="bw-btn bw-btn-sm" type="button" :disabled="!vendorStation" data-testid="gift-vendor-download" @click="run(() => gifts.downloadVendorList(campaign!.id, vendorStation))">Download</button>
        </div>
        <p class="gift-sub">The vendor list names the meters that received a gift so vendors can tell their customers.</p>
        <div v-if="can('gift.campaigns.dispatch')" class="gift-actions">
          <button class="bw-btn bw-btn-sm" type="button" :disabled="emailBusy" data-testid="gift-vendor-email" @click="previewEmail">Email lists to vendors</button>
        </div>
      </section>
    </template>

    <ConfirmDialog :open="Boolean(emailPlan)" title="Email gifted meters to vendors?" :description="emailSummary" :confirm-label="`Send ${pendingVendors.length} email${pendingVendors.length === 1 ? '' : 's'}`"
      tone="brand" :loading="emailBusy" :disable-confirm="!pendingVendors.length"
      @update:open="(o: boolean) => { if (!o) emailPlan = null; }" @confirm="sendEmails">
      <ul class="bw-text-sm" data-testid="gift-vendor-email-list">
        <li v-for="v in emailPlan?.vendors ?? []" :key="v.vendorId">{{ v.vendorName }} ({{ v.email }}): {{ v.meters }} meter(s) at {{ v.stations.join(', ') }}<span v-if="v.alreadySent"> · already sent</span></li>
      </ul>
      <p v-for="s in emailPlan?.stationsWithoutVendor ?? []" :key="s.stationId" class="bw-text-sm">No vendor with an email serves {{ s.stationId }}: {{ s.meters }} meter(s) will not be sent.</p>
      <p v-if="emailPlan?.vendorsWithoutEmail.length" class="bw-text-sm">No email on file: {{ emailPlan.vendorsWithoutEmail.join(', ') }}.</p>
    </ConfirmDialog>

    <ConfirmDialog :open="Boolean(confirm)" :title="confirm?.title ?? ''" :description="confirm?.description ?? ''" :confirm-label="confirm?.label ?? 'Confirm'"
      :tone="confirm?.tone ?? 'brand'" :loading="gifts.busy" :disable-confirm="confirm?.needsReason ? !reason.trim() : false"
      @update:open="(o: boolean) => { if (!o) confirm = null; }" @confirm="runConfirmed">
      <template v-if="confirm?.needsReason">
        <label class="bw-label" for="gift-reason">Reason</label>
        <textarea id="gift-reason" v-model="reason" class="bw-textarea" rows="3" maxlength="500" data-testid="gift-reason"></textarea>
      </template>
    </ConfirmDialog>
  </AppShell>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RouterLink, useRoute } from 'vue-router';
import AppShell from '../components/AppShell.vue';
import ConfirmDialog from '../components/ConfirmDialog.vue';
import WalletTablePagination from '@beverly/tokens/WalletTablePagination.vue';
import { naira } from '../lib/api';
import { openPrintWindow, printPdf } from '../lib/export';
import { giftErrorMessage, useGiftStore, type DryRunSummary, type GiftReport, type VendorEmailPlan } from '../stores/gifts';
import { useStaffAuthStore } from '../stores/auth';
import {
  campaignStatusLabel, campaignStatusTone, dispatcherMessage, dispatcherState, formatEta, formatKwh, formatWhen, reasonLabel, recipientStatusLabel, recipientStatusTone,
} from '../lib/gift-format';

type Step = Parameters<ReturnType<typeof useGiftStore>['act']>[1];
interface Confirm { title: string; description: string; label: string; tone: 'brand' | 'danger'; needsReason: boolean; step: Step }

const route = useRoute();
const gifts = useGiftStore();
const auth = useStaffAuthStore();
const id = String(route.params.id);

const loadError = ref('');
const actionError = ref(String(route.query.dryRunError ?? ''));
const notice = ref('');
const confirm = ref<Confirm | null>(null);
const excludeTarget = ref<{ id: string; meter: string } | null>(null);
const reason = ref('');
const manualText = ref('');
const search = ref('');
const statusFilter = ref('');
const stationFilter = ref('');
const page = ref(1);
const pageSize = ref(25);
const report = ref<GiftReport | null>(null);
const reportLoading = ref(false);
const vendorStation = ref('');
const emailPlan = ref<VendorEmailPlan | null>(null);
const emailBusy = ref(false);
const pendingVendors = computed(() => (emailPlan.value?.vendors ?? []).filter((v) => !v.alreadySent));
const emailSummary = computed(() => (pendingVendors.value.length
  ? 'Each vendor gets an Excel list of the credited meters at their stations: meter number, customer name, kWh and date. No tokens are included.'
  : 'There is nothing new to send.'));

async function previewEmail() {
  emailBusy.value = true; actionError.value = ''; notice.value = '';
  try { emailPlan.value = await gifts.previewVendorEmails(id); }
  catch (e) { actionError.value = giftErrorMessage(e); }
  finally { emailBusy.value = false; }
}
async function sendEmails() {
  emailBusy.value = true;
  try {
    const r = await gifts.sendVendorEmails(id);
    notice.value = `Sent ${r.sent} vendor email(s).${r.skipped ? ` ${r.skipped} already sent.` : ''}`;
    if (r.failed.length) actionError.value = `Not sent to ${r.failed.map((f) => `${f.vendorName} (${f.message})`).join(', ')}.`;
  } catch (e) { actionError.value = giftErrorMessage(e); }
  finally { emailBusy.value = false; emailPlan.value = null; }
}
const now = ref(Date.now());
let clock: ReturnType<typeof setInterval> | null = null;
let filterTimer: ReturnType<typeof setTimeout> | null = null;

const campaign = computed(() => gifts.campaign);
const board = computed(() => gifts.board);
const summary = computed<DryRunSummary | null>(() => {
  const s = campaign.value?.dry_run_summary as DryRunSummary | undefined;
  return s && typeof s.included === 'number' ? s : null;
});
const can = (p: string) => auth.hasPermission(p);
const isMaker = computed(() => Boolean(campaign.value && auth.user?.id === campaign.value.created_by));
const manualIds = computed(() => Array.from(new Set(manualText.value.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean))));
const rebuildNeedsList = computed(() => campaign.value?.audience_source === 'manual_list' && ['draft', 'dry_run_ready'].includes(campaign.value.status));
const PRE_DISPATCH = ['draft', 'dry_run_ready', 'pending_approval', 'approved', 'rejected'];
const showBoard = computed(() => Boolean(campaign.value && (!PRE_DISPATCH.includes(campaign.value.status))));
const reportReady = computed(() => Boolean(campaign.value && ['completed', 'killed', 'cancelled'].includes(campaign.value.status) && (board.value?.analytics.total ?? 0) > 0));
// Only worth saying while something is meant to be sending.
const dispatcherWarning = computed(() => {
  const status = campaign.value?.status;
  if (!status || !['pilot_running', 'running'].includes(status)) return '';
  if ((board.value?.analytics.counts.delivered ?? 0) > 0 && dispatcherState(board.value?.dispatcher) === 'ok') return '';
  return dispatcherMessage(board.value?.dispatcher);
});
const waiting = computed(() => (board.value?.analytics.counts.queued ?? 0) + (board.value?.analytics.counts.claimed ?? 0) + (board.value?.analytics.counts.sending ?? 0));
const stationKeys = computed(() => Object.keys(board.value?.analytics.byStation ?? {}).filter((s) => s !== 'unknown').sort());
const refreshedText = computed(() => gifts.boardUpdatedAt ? `${Math.max(0, Math.round((now.value - gifts.boardUpdatedAt) / 1000))} s ago` : 'not yet');

// A pilot meter that failed or is held can be taken out so it does not block the full run. Nothing is sent.
const canExcludeAny = computed(() => can('gift.campaigns.dispatch') && campaign.value?.status === 'pilot_review');
function canExclude(r: { is_pilot: boolean; status: string }) {
  return canExcludeAny.value && r.is_pilot && ['review', 'failed'].includes(r.status);
}
function askExclude(r: { id: string; meter_id: string; status: string }) {
  excludeTarget.value = { id: r.id, meter: r.meter_id };
  ask('pilot/exclude', `Exclude meter ${r.meter_id}?`,
    r.status === 'review'
      ? 'This meter was held for review, so its outcome was not confirmed. Check the meter before you exclude it. It will get no gift from this campaign and will no longer block the full run.'
      : 'This meter will get no gift from this campaign and will no longer block the full run.',
    'Exclude meter', 'danger', true);
}

function ask(step: Step, title: string, description: string, label: string, tone: 'brand' | 'danger' = 'brand', needsReason = false) {
  reason.value = ''; confirm.value = { title, description, label, tone, needsReason, step };
}

const actions = computed(() => {
  const c = campaign.value; if (!c) return [];
  const out: Array<{ key: string; label: string; tone?: string; disabled?: boolean; hint?: string; run: () => void }> = [];
  const create = can('gift.campaigns.create'), approve = can('gift.campaigns.approve'), dispatch = can('gift.campaigns.dispatch');
  const s = c.status;
  if (create && ['draft', 'dry_run_ready'].includes(s)) {
    out.push({ key: 'dry-run', label: s === 'draft' ? 'Build dry-run' : 'Rebuild dry-run', disabled: rebuildNeedsList.value && !manualIds.value.length, hint: rebuildNeedsList.value && !manualIds.value.length ? 'Paste the meter list first.' : undefined, run: () => void step('dry-run', rebuildNeedsList.value ? { manualMeterIds: manualIds.value } : {}, 'Dry-run built.') });
  }
  if (create && s === 'dry_run_ready') out.push({ key: 'submit', label: 'Submit for approval', tone: 'primary', run: () => void step('submit', {}, 'Submitted for approval.') });
  if (approve && s === 'pending_approval') {
    out.push({ key: 'approve', label: 'Approve', tone: 'primary', disabled: isMaker.value, hint: isMaker.value ? 'A different person must approve.' : undefined,
      run: () => ask('approve', 'Approve this campaign?', `You have reviewed ${summary.value?.included ?? 0} meters and ${formatKwh(summary.value?.estimatedTotalKwh)} in the dry-run. Approving locks the list.`, 'Approve') });
    out.push({ key: 'reject', label: 'Reject', tone: 'danger', run: () => ask('reject', 'Reject this campaign?', 'The maker will see your reason.', 'Reject', 'danger', true) });
  }
  if (create && ['draft', 'dry_run_ready', 'pending_approval', 'approved'].includes(s)) out.push({ key: 'cancel', label: 'Cancel campaign', run: () => ask('cancel', 'Cancel this campaign?', 'Nothing has been sent. This cannot be undone.', 'Cancel campaign', 'danger') });
  if (dispatch && s === 'approved') out.push({ key: 'pilot-start', label: `Start pilot (${campaign.value?.pilot_size} meters)`, tone: 'primary', run: () => ask('pilot/start', 'Start the pilot?', `This sends real tokens to ${campaign.value?.pilot_size} meters. Check them before releasing the full run.`, 'Start pilot') });
  if (dispatch && s === 'pilot_review') {
    out.push({ key: 'pilot-release', label: 'Release full run', tone: 'primary', run: () => ask('pilot/release', 'Release the full run?', 'Every pilot meter was delivered or excluded. This starts sending to all remaining meters.', 'Release') });
    out.push({ key: 'pilot-retry', label: 'Retry pilot', run: () => ask('pilot/retry', 'Retry the pilot?', 'Pilot meters that failed will be tried again.', 'Retry') });
  }
  if (dispatch && ['pilot_running', 'scheduled', 'running'].includes(s)) out.push({ key: 'pause', label: 'Pause', run: () => void step('pause', {}, 'Paused.') });
  if (dispatch && s === 'paused') out.push({ key: 'resume', label: 'Resume', tone: 'primary', run: () => ask('resume', 'Resume sending?', 'Sending continues from where it stopped.', 'Resume') });
  if (dispatch && ['pilot_running', 'pilot_review', 'scheduled', 'running', 'paused'].includes(s)) out.push({ key: 'kill', label: 'Stop for good', tone: 'danger', run: () => ask('kill', 'Stop this campaign?', 'Sending stops now and cannot be restarted. Gifts already delivered stay delivered.', 'Stop campaign', 'danger', true) });
  return out;
});

async function step(name: Step, body: Record<string, unknown>, done: string) {
  actionError.value = ''; notice.value = '';
  try { await gifts.act(id, name, body); notice.value = done; await afterChange(); }
  catch (e) { actionError.value = giftErrorMessage(e); }
}
async function runConfirmed() {
  const c = confirm.value; if (!c) return;
  const body: Record<string, unknown> = {};
  if (c.step === 'approve') body.reviewedHash = campaign.value?.dry_run_hash;
  if (c.needsReason) body.reason = reason.value.trim();
  if (c.step === 'pilot/exclude') body.recipientId = excludeTarget.value?.id;
  const labels: Record<string, string> = { approve: 'Approved.', reject: 'Rejected.', cancel: 'Cancelled.', 'pilot/start': 'Pilot started.', 'pilot/retry': 'Pilot retry started.', 'pilot/exclude': 'Meter excluded.', 'pilot/release': 'Full run released.', resume: 'Resumed.', kill: 'Campaign stopped.' };
  confirm.value = null;
  await step(c.step, body, labels[c.step] ?? 'Done.');
}
async function run(fn: () => Promise<void>) {
  actionError.value = '';
  try { await fn(); } catch (e) { actionError.value = giftErrorMessage(e); }
}

function currentQuery() {
  return { status: statusFilter.value, stationId: stationFilter.value, search: search.value.trim(), limit: pageSize.value, offset: (page.value - 1) * pageSize.value };
}
function onFilter() {
  if (filterTimer) clearTimeout(filterTimer);
  filterTimer = setTimeout(() => { page.value = 1; void gifts.fetchBoard(id, currentQuery()).catch((e) => { actionError.value = giftErrorMessage(e); }); }, 300);
}
function onPage(p: { page: number; pageSize: number }) {
  page.value = p.page; pageSize.value = p.pageSize;
  void gifts.fetchBoard(id, currentQuery()).catch((e) => { actionError.value = giftErrorMessage(e); });
}

async function afterChange() {
  syncPolling();
  if (showBoard.value) await gifts.fetchBoard(id, currentQuery()).catch(() => undefined);
}
function syncPolling() {
  if (!campaign.value) return;
  if (gifts.isLive) gifts.startBoardPolling(id, currentQuery);
  else gifts.stopBoardPolling();
}

async function downloadPdf() {
  reportLoading.value = true; actionError.value = '';
  let win: Window | undefined;
  try {
    win = openPrintWindow(); // opened on the click itself; after the fetch a browser may block it
    report.value = await gifts.fetchReport(id);
    const r = report.value; const s = r.summary;
    printPdf({
      title: `${campaign.value?.name ?? 'Gift campaign'} report`,
      subtitle: campaign.value?.occasion,
      meta: [
        { label: 'Delivered', value: `${s.delivered} of ${s.recipients}` },
        { label: 'kWh delivered', value: formatKwh(s.kwhDelivered) },
        { label: 'Needs review', value: String(s.review) },
        { label: 'First delivery', value: formatWhen(s.firstDeliveredAt) },
        { label: 'Last delivery', value: formatWhen(s.lastDeliveredAt) },
        { label: 'Balanced', value: r.reconciliation.balanced ? 'Yes' : 'No' },
      ],
      tables: [
        { title: 'By station', columns: ['Station', 'Meters', 'Delivered', 'Failed', 'Needs review', 'Excluded', 'kWh'], rows: Object.entries(r.stations).map(([st, v]) => [st, v.meters, v.delivered, v.failed, v.review, v.excluded, v.kwh]) },
        { title: 'Notices', columns: ['Channel', 'Sent', 'Failed', 'No contact'], rows: [['SMS', s.sms.sent, s.sms.failed, s.sms.noContact], ['Email', s.email.sent, s.email.failed, s.email.noContact]] },
        { title: 'Meters', columns: ['Customer', 'Meter', 'Station', 'Status', 'Delivered at', 'kWh'], rows: r.recipients.map((x) => [x.customerName ?? '', x.meterId, x.stationId ?? '', x.status, x.deliveredAt ?? '', x.kwh ?? '']) },
      ],
    }, win);
  } catch (e) { win?.close(); actionError.value = giftErrorMessage(e); }
  finally { reportLoading.value = false; }
}

onMounted(async () => {
  clock = setInterval(() => { now.value = Date.now(); }, 1000);
  try { await gifts.loadCampaign(id); } catch (e) { loadError.value = giftErrorMessage(e); return; }
  await afterChange();
});
watch(() => campaign.value?.status, () => { syncPolling(); });
onBeforeUnmount(() => { gifts.reset(); if (clock) clearInterval(clock); if (filterTimer) clearTimeout(filterTimer); });
</script>

<style scoped>
.gift-head { display: flex; justify-content: space-between; gap: var(--s-3, 12px); flex-wrap: wrap; align-items: flex-start; margin-bottom: var(--s-3, 12px); }
.gift-sub { display: block; color: var(--text-muted, #64748b); font-size: var(--t-xs, 12px); margin: 2px 0; }
.gift-actions { display: flex; gap: var(--s-2, 8px); flex-wrap: wrap; align-items: center; }
.gift-block { padding: var(--s-4, 16px); margin-bottom: var(--s-4, 16px); display: grid; gap: var(--s-3, 12px); }
.gift-h { margin: 0; font-size: var(--t-md, 16px); }
.gift-live { font-size: var(--t-xs, 12px); font-weight: 500; color: #15803d; margin-left: 8px; }
.gift-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.gift-pilot { margin-left: 6px; }
.gift-progress { height: 10px; border-radius: 999px; background: var(--border, #e2e8f0); overflow: hidden; }
.gift-progress span { display: block; height: 100%; background: #16a34a; transition: width .4s ease; }
@media (prefers-reduced-motion: reduce) { .gift-progress span { transition: none; } }
</style>
