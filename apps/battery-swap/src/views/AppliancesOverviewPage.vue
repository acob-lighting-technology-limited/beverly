<template>
  <section class="reg" aria-label="Appliances dashboard" data-testid="appliances-overview">
    <header class="dash-head">
      <div>
        <h1 class="reg-title">Appliances</h1>
        <p class="reg-blurb">Fridges, freezers and grinders sold to Beverly customers, in full or by instalment.</p>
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

    <div class="dash-grid">
      <article class="panel surface insight-trend">
        <div class="panel-head">
          <div>
            <h2 class="panel-title">Sales and collections by day</h2>
            <p class="panel-note">Appliances sold (bars) and money collected (line).</p>
          </div>
          <span class="source source--ok">Beverly database</span>
        </div>
        <TrendChart
          v-if="a"
          :labels="a.daily.map((d) => d.date)"
          :bars="a.daily.map((d) => d.sales)"
          :line="a.daily.map((d) => d.collectedMinor)"
          bar-label="Sold"
          line-label="Collected"
          :line-format="naira"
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

      <article class="panel surface insight-start">
        <h2 class="panel-title">Get started</h2>
        <ol class="app-steps">
          <li><router-link to="/appliance-types">Add what you sell</router-link> to the catalogue, with a standard price.</li>
          <li><router-link to="/appliance-units">Register each unit</router-link> by serial number as it arrives.</li>
          <li><router-link to="/appliance-sales">Sell a unit</router-link> to a Beverly customer, then record each payment.</li>
          <li><router-link to="/appliance-faults">Log faults</router-link> and follow them until they are fixed.</li>
        </ol>
      </article>

      <article class="panel surface insight-control" data-testid="remote-control-note">
        <h2 class="panel-title">Remote on/off</h2>
        <p class="app-note">Not connected. Switching an appliance on or off needs a hardware provider, and none is set up yet, so nothing here can claim to switch a device. When a provider is connected, control and its confirmation will appear here.</p>
      </article>
    </div>
  </section>
</template>

<script setup>
/** Appliances dashboard: real figures from Beverly's records, with insights and the way in to each appliance screen. */
import { computed, onMounted, ref } from "vue";
import PeriodPicker from "../charts/PeriodPicker.vue";
import TrendChart from "../charts/TrendChart.vue";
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
.dash-tools { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.swap-link { margin-left: 0; font-size: 13px; }
.fix-note { margin-top: 16px; }
.app-steps { margin: 14px 0 0; padding-left: 20px; display: grid; gap: 10px; font-size: 14px; line-height: 1.5; }
.app-steps a { color: var(--acob-accent); font-weight: 700; text-underline-offset: 3px; }
.app-note { margin: 12px 0 0; color: var(--acob-muted); font-size: 14px; line-height: 1.6; }
.insight-kpis { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; padding: 0; border: 0; background: transparent; }
.insight-kpis > * { padding: 18px; min-width: 0; border-radius: var(--acob-radius-md); }
.dash-grid { display: grid; grid-template-columns: minmax(0, 2.4fr) minmax(230px, 1fr); grid-template-areas: "trend faults" "table notices" "start summary" ". control"; align-items: start; }
.insight-trend { grid-area: trend; } .insight-faults { grid-area: faults; }
.insight-table { grid-area: table; } .insight-summary { grid-area: summary; }
.insight-notices { grid-area: notices; }
.notice-list { list-style: none; padding: 0; margin: 0; }
.notice-list li { display: grid; gap: 3px; padding-block: 10px; border-bottom: 1px solid var(--acob-line); }
.notice-list small { font-size: .8125rem; color: var(--acob-muted); }
.insight-start { grid-area: start; } .insight-control { grid-area: control; }
.dash-grid > * { min-width: 0; }
.insight-table-tools { margin-block: 8px 14px; }
.insight-table-scroll { overflow-x: auto; }
.insight-table-scroll th { position: sticky; top: 0; }
@media (max-width: 760px) {
  .dash-grid { grid-template-columns: minmax(0, 1fr); grid-template-areas: "trend" "table" "notices" "faults" "summary" "start" "control"; }
  .insight-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .insight-kpis > :first-child { grid-column: 1 / -1; }
}
</style>
