<template>
  <section class="reg" aria-label="Appliance management" data-testid="management-page">
    <header class="reg-head">
      <div>
        <h1 class="reg-title">Management</h1>
        <p class="reg-blurb">Arrears, collections and the cash expected from payment plans{{ view ? `, as of ${formatPueDate(view.asOf)}` : '' }}.</p>
      </div>
    </header>

    <div v-if="ops.errors.view" class="reg-alert" role="alert"><span>{{ ops.errors.view }}</span><button type="button" class="reg-btn" @click="load">Try again</button></div>
    <p v-else-if="!view" class="reg-help" role="status">Loading…</p>
    <template v-else>
      <p v-if="view.truncated" class="reg-alert" role="alert">There are more records than one view can read, so these totals are incomplete.</p>

      <h2 class="mgmt-h">Arrears by age</h2>
      <dl class="mgmt-facts" data-testid="management-arrears">
        <div><dt>1–30 days</dt><dd>{{ nairaFromMinor(view.arrears.total.upTo30Minor) }}</dd></div>
        <div><dt>31–60 days</dt><dd>{{ nairaFromMinor(view.arrears.total.upTo60Minor) }}</dd></div>
        <div><dt>Over 60 days</dt><dd>{{ nairaFromMinor(view.arrears.total.over60Minor) }}</dd></div>
        <div><dt>Total · {{ view.arrears.total.sales }} sales</dt><dd>{{ nairaFromMinor(view.arrears.total.totalMinor) }}</dd></div>
      </dl>

      <template v-for="group in groups" :key="group.title">
        <h2 class="mgmt-h">{{ group.title }}</h2>
        <div class="reg-table-wrap">
          <table class="reg-table" :data-testid="group.testid">
            <thead><tr><th scope="col">{{ group.column }}</th><th scope="col">Sales</th><th scope="col">1–30 days</th><th scope="col">31–60 days</th><th scope="col">Over 60 days</th><th scope="col">Total</th></tr></thead>
            <tbody>
              <tr v-for="row in group.rows" :key="row.name"><td>{{ row.name }}</td><td>{{ row.sales }}</td><td>{{ nairaFromMinor(row.upTo30Minor) }}</td><td>{{ nairaFromMinor(row.upTo60Minor) }}</td><td>{{ nairaFromMinor(row.over60Minor) }}</td><td>{{ nairaFromMinor(row.totalMinor) }}</td></tr>
            </tbody>
          </table>
          <p v-if="!group.rows.length" class="reg-help mgmt-empty">Nothing is overdue.</p>
        </div>
      </template>

      <h2 class="mgmt-h">Collection rate</h2>
      <div class="reg-table-wrap">
        <table class="reg-table" data-testid="management-collection">
          <thead><tr><th scope="col">Month</th><th scope="col">Fell due</th><th scope="col">Collected</th><th scope="col">Rate</th></tr></thead>
          <tbody>
            <tr v-for="row in view.collection" :key="row.month"><td>{{ monthLabel(row.month) }}</td><td>{{ nairaFromMinor(row.dueMinor) }}</td><td>{{ nairaFromMinor(row.collectedMinor) }}</td><td>{{ row.rate === null ? 'Nothing due' : `${row.rate}%` }}</td></tr>
          </tbody>
        </table>
      </div>

      <h2 class="mgmt-h">Expected cash, next three months</h2>
      <dl class="mgmt-facts" data-testid="management-expected">
        <div v-for="row in view.expected.months" :key="row.month"><dt>{{ monthLabel(row.month) }}</dt><dd>{{ nairaFromMinor(row.expectedMinor) }}</dd></div>
        <div><dt>Still to fall due this month</dt><dd>{{ nairaFromMinor(view.expected.laterThisMonthMinor) }}</dd></div>
      </dl>
      <p class="reg-help">Scheduled months on live plans, if every customer pays on time. Sales without a recorded schedule are not included.</p>

      <h2 class="mgmt-h">Weekly summary</h2>
      <p v-if="ops.errors.summary" class="reg-problems" role="alert">{{ ops.errors.summary }}</p>
      <label v-else-if="ops.data.summary" class="mgmt-toggle">
        <input type="checkbox" :checked="ops.data.summary.weeklySummaryEnabled" :disabled="!isSuperAdmin || saving" data-testid="management-weekly-summary" @change="toggle($event.target.checked)" />
        Email this summary to super admins and operations managers every Monday morning
      </label>
      <p v-if="!isSuperAdmin" class="reg-help">Only a super admin can change this.</p>
      <p v-if="problem" class="reg-problems" role="alert">{{ problem }}</p>
    </template>
  </section>
</template>

<script setup>
/** Management view of appliance payment plans. Every figure comes from the server. */
import { computed, onMounted, ref } from "vue";
import { usePueOperationsStore } from "../stores/pue-operations-store.js";
import { useBatterySwapAuthStore } from "../stores/auth";
import { formatPueDate, nairaFromMinor, pueApi } from "../services/pue-api.js";

const ops = usePueOperationsStore();
const auth = useBatterySwapAuthStore();
const isSuperAdmin = computed(() => auth.user?.role === "super-admin");
const view = computed(() => ops.data.view);
const saving = ref(false);
const problem = ref("");
const groups = computed(() => [
  { title: "Arrears by station", column: "Station", testid: "management-by-station", rows: view.value?.arrears.byStation ?? [] },
  { title: "Arrears by attendant", column: "Attendant", testid: "management-by-attendant", rows: view.value?.arrears.byAttendant ?? [] }
]);
const monthLabel = (month) => new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`));

const load = () => Promise.all([ops.load("view", "/appliance-management", "view"), ops.load("summary", "/appliance-summary-settings", "settings")]);
async function toggle(weeklySummaryEnabled) {
  saving.value = true;
  problem.value = "";
  try {
    ops.data.summary = (await pueApi.opsPatch("/appliance-summary-settings", { weeklySummaryEnabled })).settings;
  } catch (failure) {
    problem.value = failure.message;
    await ops.load("summary", "/appliance-summary-settings", "settings");
  } finally {
    saving.value = false;
  }
}
onMounted(load);
</script>

<style scoped>
.mgmt-h { font-size: 1rem; margin: 20px 0 8px; }
.mgmt-facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr)); gap: 10px; margin: 0; }
.mgmt-facts div { padding: 12px; border: 1px solid var(--acob-line); border-radius: var(--acob-radius-md); background: var(--acob-surface); }
.mgmt-facts dd { margin: 4px 0 0; font-size: 1.125rem; font-variant-numeric: tabular-nums; }
.mgmt-toggle { display: flex; gap: 8px; align-items: center; min-height: 44px; }
.mgmt-empty { padding: 12px; }
</style>
