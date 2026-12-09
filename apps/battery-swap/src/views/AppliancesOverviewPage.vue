<template>
  <section class="reg appliance-insights" :data-layout="store.insightsLayouts.appliances" aria-label="Appliances dashboard" data-testid="appliances-overview">
    <header class="dash-head">
      <div>
        <h1 class="reg-title">Appliances</h1>
        <p class="reg-blurb">Sales, repayments and stock</p>
      </div>
      <div class="dash-tools">
        <PeriodPicker :model-value="store.days" @update:model-value="change" />
        <router-link v-if="canEdit" to="/appliance-sales" class="reg-btn reg-btn--primary" data-testid="overview-sell">Sell an appliance</router-link>
      </div>
    </header>

    <div v-if="store.appliancesError" class="reg-alert" role="alert" data-testid="overview-error">
      <span>{{ store.appliancesError }}</span>
      <button type="button" class="reg-btn" @click="reload">Try again</button>
    </div>

    <div class="board insight-kpis" aria-label="Appliance numbers">
      <router-link to="/appliance-repayments" class="board-lead surface" data-testid="stat-owed">
        <span class="board-label">Still owed</span>
        <span class="board-owed">
          <span v-if="loading && !a" class="reg-skeleton" aria-hidden="true" />
          <template v-else>{{ a ? naira(a.totals.outstandingMinor) : "—" }}</template>
        </span>
        <span class="board-note">{{ owedNote }}</span>
      </router-link>

      <div class="board-lead surface" data-testid="stat-received">
        <span class="board-label">Amount received</span>
        <span class="board-owed">
          <span v-if="loading" class="reg-skeleton" aria-hidden="true" />
          <template v-else>{{ a ? naira(a.totals.collectedMinor) : "—" }}</template>
        </span>
        <span class="board-note">Payments in this period</span>
      </div>

      <div class="board-lead surface" data-testid="stat-sold-value">
        <span class="board-label">Amount sold</span>
        <span class="board-owed">
          <span v-if="loading" class="reg-skeleton" aria-hidden="true" />
          <template v-else>{{ a?.totals.soldValueMinor != null ? naira(a.totals.soldValueMinor) : "—" }}</template>
        </span>
        <span class="board-note">Sales value this period, excluding cancellations</span>
      </div>
    </div>

    <div class="dash-grid">
    <div class="board insight-kpis insight-operations" aria-label="Stock and operations">
      <div class="board-split surface" data-testid="stat-stock">
        <span class="board-label">Stock</span>
        <div class="stockbar" role="img" :aria-label="stockSummary">
          <i v-for="seg in segments" :key="seg.key" :class="['seg', `seg--${seg.key}`]" :style="{ flexGrow: seg.value }" />
        </div>
        <ul class="stocklist">
          <li><router-link to="/appliance-units"><i class="dot dot--stock" />In stock <b data-testid="stat-in-stock">{{ show(a?.unitsByStatus.in_stock) }}</b></router-link></li>
          <li><router-link to="/appliance-units"><i class="dot dot--sold" />Sold <b data-testid="stat-sold">{{ show(a?.unitsByStatus.sold) }}</b></router-link></li>
          <li><router-link to="/appliance-units"><i class="dot dot--faulty" />Faulty <b data-testid="stat-faulty">{{ show(a?.unitsByStatus.faulty) }}</b></router-link></li>
        </ul>
      </div>

      <ul class="board-rows surface">
        <li>
          <router-link to="/appliance-sales" data-testid="stat-active"><span>Active sales</span><b>{{ show(a?.totals.activeSales) }}</b></router-link>
        </li>
        <li>
          <router-link to="/appliance-faults" data-testid="stat-faults"><span>Open faults</span><b>{{ show(a?.totals.openFaults) }}</b></router-link>
        </li>
      </ul>
    </div>

      <article class="panel surface insight-trend">
        <div class="panel-head">
          <div>
            <h2 class="panel-title">Sales and collections by day</h2>
          </div>
          <span class="source source--ok">Beverly database</span>
        </div>
        <ColumnChart
          v-if="a"
          :labels="a.daily.map((d) => d.date)"
          :series="[
            { label: 'Sold', values: a.daily.map((d) => d.sales) },
            { label: 'Collected', values: a.daily.map((d) => d.collectedMinor), format: naira, short: nairaShort }
          ]"
        />
        <p v-else class="panel-empty">{{ loading ? "Loading…" : "No data to chart." }}</p>
      </article>

      <article class="panel surface insight-faults" data-testid="faults-panel">
        <div class="panel-head">
          <div>
            <h2 class="panel-title">Faults</h2>
            <p class="panel-note">Open, by how serious.</p>
          </div>
          <router-link to="/appliance-faults" class="swap-link">Open</router-link>
        </div>
        <dl class="fleet">
          <div><dt>High</dt><dd>{{ show(a?.openFaultsBySeverity.high) }}</dd></div>
          <div><dt>Medium</dt><dd>{{ show(a?.openFaultsBySeverity.medium) }}</dd></div>
          <div><dt>Low</dt><dd>{{ show(a?.openFaultsBySeverity.low) }}</dd></div>
        </dl>
        <p class="panel-note fix-note">{{ fixNote }}</p>
      </article>

      <article class="panel surface insight-notices" data-testid="insight-notices">
        <div class="panel-head"><h2 class="panel-title">Recent customer notices</h2><button type="button" class="reg-btn" data-testid="refresh-notice-activity" @click="store.loadNoticeActivity()">Refresh</button></div>
        <p v-if="store.noticeActivityError" class="panel-note" role="alert">{{ store.noticeActivityError }}</p>
        <p v-else-if="!store.noticeActivity?.length" class="panel-note">{{ store.noticeActivity ? 'No recent sale or payment notices.' : 'Loading notices…' }}</p>
        <ul v-else class="notice-list">
          <li v-for="event in store.noticeActivity" :key="event.id">
            <router-link :to="{ name: 'appliance-sales', query: { sale: event.sale_id } }" :data-testid="'insight-notice-' + event.id">{{ noticeLabels[event.kind] }}</router-link>
            <small>{{ event.pue_appliance_sales?.pue_appliances?.serial_number }} · {{ formatPueDate(event.created_at) }}</small>
            <small>{{ event.notified_at ? 'Customer inbox updated' : 'Pending delivery' }}</small>
          </li>
        </ul>
      </article>

      <article class="panel surface insight-summary">
        <div class="panel-head"><h2 class="panel-title">What stands out</h2></div>
        <InsightList :items="insights" />
      </article>

      <article class="panel surface insight-table">
        <div class="panel-head">
          <div><h2 class="panel-title">Best sellers</h2><p class="panel-note">Units sold in this period.</p></div>
          <router-link to="/appliance-analytics" class="swap-link">More analytics</router-link>
        </div>
        <div class="insight-table-tools">
          <input v-model="typeSearch" class="reg-input" type="search" aria-label="Search appliance performance" placeholder="Search appliance types" data-testid="insight-table-search" />
        </div>
        <div class="insight-table-scroll">
          <table class="reg-table" data-testid="insight-sales-table">
            <thead><tr><th scope="col">Appliance type</th><th scope="col">Category</th><th scope="col">Units sold</th><th scope="col">Sales value</th></tr></thead>
            <tbody>
              <tr v-for="item in typeItems" :key="item.typeId"><td>{{ item.name }}</td><td>{{ item.category }}</td><td>{{ item.sold }}</td><td>{{ naira(item.valueMinor) }}</td></tr>
              <tr v-if="!typeItems.length"><td colspan="4">{{ loading ? 'Loading sales…' : typeSearch ? 'No appliance types match this search.' : 'No appliance sold in this period.' }}</td></tr>
            </tbody>
          </table>
        </div>
      </article>

      <footer class="insight-links">
        <nav aria-label="Appliance tools">
          <router-link to="/appliance-types">Catalogue</router-link>
          <router-link to="/appliance-units">Inventory</router-link>
          <router-link to="/appliance-sales">Sales</router-link>
          <router-link to="/appliance-faults">Faults and service</router-link>
        </nav>
        <p data-testid="remote-control-note">Remote appliance control · Not connected</p>
      </footer>
    </div>
  </section>
</template>

<script setup>
/** Appliances dashboard: real figures from Beverly's records, with insights and the way in to each appliance screen. */
import { computed, onMounted, ref } from "vue";
import PeriodPicker from "../charts/PeriodPicker.vue";
import ColumnChart from "../charts/ColumnChart.vue";
import InsightList from "../charts/InsightList.vue";
import { usePueAnalyticsStore } from "../stores/pue-analytics-store.js";
import { useBatterySwapAuthStore } from "../stores/auth";
import { formatPueDate, nairaFromMinor } from "../services/pue-api.js";
import { applianceInsights } from "../services/pue-insights.js";

const store = usePueAnalyticsStore();
const auth = useBatterySwapAuthStore();
const OPERATOR_ROLES = ["super-admin", "operations-manager", "operations-officer"];
const canEdit = computed(() => OPERATOR_ROLES.includes(auth.user?.role ?? ""));

const a = computed(() => store.appliances);
const loading = computed(() => store.appliancesLoading);
const naira = (minor) => nairaFromMinor(minor);
const nairaShort = (minor) => { const n = Number(minor) / 100; return n >= 1e6 ? `₦${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `₦${Math.round(n / 1e3)}k` : `₦${Math.round(n)}`; };
const show = (value) => (value === null || value === undefined ? "—" : String(value));

const owedNote = computed(() => {
  if (!a.value) return "Not loaded";
  const t = a.value.totals;
  return t.activeSales === 1 ? "On 1 active sale" : `Across ${t.activeSales} active sales`;
});

/** The stock bar is drawn from real unit counts only. Unknown counts draw an empty track, never a guess. */
const segments = computed(() => {
  const s = a.value?.unitsByStatus;
  if (!s) return [];
  return [{ key: "stock", value: s.in_stock }, { key: "sold", value: s.sold }, { key: "faulty", value: s.faulty }].filter((x) => x.value > 0);
});
const stockSummary = computed(() => {
  const s = a.value?.unitsByStatus;
  return s ? `${s.in_stock} in stock, ${s.sold} sold, ${s.faulty} faulty` : "Stock not loaded";
});
const fixNote = computed(() => {
  const h = a.value?.totals.medianHoursToResolve;
  return h === null || h === undefined ? "No fault has been fixed in this period yet." : `Faults fixed in this period took ${h} hours (median).`;
});
const typeSearch = ref("");
const typeItems = computed(() => {
  const search = typeSearch.value.trim().toLowerCase();
  return (a.value?.byType ?? []).filter((item) => [item.name, item.category].some((value) => value?.toLowerCase().includes(search)));
});
const insights = computed(() => applianceInsights(a.value));

function reload() { return store.loadAppliances(store.days); }
function change(days) { return store.loadAppliances(days); }
const noticeLabels = { created: "Sale recorded", payment: "Payment received", completed: "Paid in full", cancelled: "Sale cancelled", repossessed: "Appliance repossessed", resumed: "Payments resumed" };
onMounted(() => { void reload(); void store.loadNoticeActivity(); });
</script>

<style scoped>
.board-split { min-width: 0; }
.appliance-insights .dash-head { align-items: center; gap: 12px; margin: 4px 0 14px; }
.appliance-insights .reg-title { font-size: clamp(28px, 3vw, 38px); }
.appliance-insights .reg-blurb { margin-top: 4px; font-size: 14px; }
.dash-tools { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.swap-link { margin-left: 0; font-size: 13px; }
.fix-note { margin-top: 8px; }
.insight-kpis { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; margin-bottom: 12px; padding: 0; border: 0; background: transparent; }
.insight-kpis > * { padding: 12px 14px; min-width: 0; border-radius: var(--acob-radius-md); }
.insight-kpis .board-label { margin: 0; }
.insight-kpis .board-owed { display: block; min-height: 0; margin: 6px 0 0; font-size: clamp(24px, 2.65vw, 36px); overflow-wrap: anywhere; }
.insight-kpis .board-note { margin-top: 6px; line-height: 1.3; }
.insight-kpis .board-owed .reg-skeleton { display: block; max-width: 100%; }
.insight-operations { grid-area: ops; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); margin-bottom: 0; }
.dash-grid { display: grid; gap: 12px; grid-template-columns: minmax(0, 2.4fr) minmax(230px, 1fr); grid-template-areas: "trend faults" "table notices" "ops summary" "links links"; align-items: start; }
[data-layout="trends"] .dash-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); grid-template-areas: "trend trend" "table table" "ops ops" "faults summary" "notices notices" "links links"; }
[data-layout="operations"] .dash-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); grid-template-areas: "ops ops" "notices faults" "notices summary" "trend table" "links links"; }
.dash-grid > .panel { padding: clamp(12px, 1.6vw, 18px); border-radius: var(--acob-radius-md); }
.dash-grid .panel-head { gap: 8px; margin-bottom: 10px; }
.dash-grid .panel-title { font-size: 16px; }
.dash-grid .panel-empty { padding-block: 14px; }
.insight-trend :deep(.tc-svg) { max-height: 300px; }
.insight-operations .board-rows > li > a { padding: 6px 0; }
.insight-operations .board-rows b { font-size: 20px; }
.insight-operations .stockbar { height: 14px; margin-top: 6px; }
.insight-operations .stocklist { margin-top: 6px; gap: 4px 12px; }
.insight-trend { grid-area: trend; } .insight-faults { grid-area: faults; }
.insight-table { grid-area: table; } .insight-summary { grid-area: summary; }
.insight-notices { grid-area: notices; }
.notice-list { list-style: none; padding: 0; margin: 0; }
.notice-list li { display: grid; gap: 2px; padding-block: 6px; border-bottom: 1px solid var(--acob-line); }
.notice-list small { font-size: .8125rem; color: var(--acob-muted); }
.insight-links { grid-area: links; display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 8px 16px; padding: 4px 0; font-size: 13px; }
.insight-links nav { display: flex; flex-wrap: wrap; gap: 8px 14px; }
.insight-links a { color: inherit; text-underline-offset: 3px; }
.insight-links p { margin: 0; color: var(--acob-muted); }
.dash-grid > * { min-width: 0; }
.insight-table-tools { margin-block: 4px 8px; }
.insight-table-scroll { overflow-x: auto; }
.insight-table-scroll th { position: sticky; top: 0; }
.insight-table-scroll :is(th, td) { padding: 9px 10px; }
@media (max-width: 760px) {
  .dash-grid { grid-template-columns: minmax(0, 1fr); grid-template-areas: "trend" "table" "ops" "notices" "faults" "summary" "links"; }
  [data-layout="trends"] .dash-grid { grid-template-columns: minmax(0, 1fr); grid-template-areas: "trend" "table" "ops" "faults" "summary" "notices" "links"; }
  [data-layout="operations"] .dash-grid { grid-template-columns: minmax(0, 1fr); grid-template-areas: "ops" "notices" "faults" "summary" "trend" "table" "links"; }
  .insight-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .insight-kpis > :first-child { grid-column: 1 / -1; }
  .insight-operations > * { grid-column: 1 / -1; }
}
</style>
