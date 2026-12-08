<template>
  <section class="reg" aria-label="Appliance impact" data-testid="impact-page">
    <header class="reg-head">
      <div>
        <h1 class="reg-title">Appliance impact</h1>
        <p class="reg-blurb">What each meter used before its appliance and what it uses now.</p>
      </div>
    </header>

    <div v-if="ops.errors.impact" class="reg-alert" role="alert"><span>{{ ops.errors.impact }}</span><button type="button" class="reg-btn" @click="load">Try again</button></div>
    <p v-else-if="!report" class="reg-help" role="status">Loading…</p>
    <p v-else-if="!report.items.length" class="reg-help" data-testid="impact-empty">No measurements yet. Meters are measured once a day.</p>
    <template v-else>
      <dl class="imp-facts" data-testid="impact-overall">
        <div><dt>Sales measured</dt><dd>{{ report.overall.measured }} of {{ report.overall.sales }}</dd></div>
        <div><dt>Average before</dt><dd>{{ kwh(report.overall.beforeKwhPerDay) }}</dd></div>
        <div><dt>Average after</dt><dd>{{ kwh(report.overall.afterKwhPerDay) }}</dd></div>
        <div><dt>Change beside comparison meters</dt><dd>{{ percent(report.overall.netPercent) }}</dd></div>
        <div><dt>Used more · same · less</dt><dd>{{ report.overall.increased }} · {{ report.overall.unchanged }} · {{ report.overall.decreased }}</dd></div>
        <div><dt>Estimated change in electricity value per month</dt><dd>{{ ngn(report.overall.monthlyValueChangeNgn) }}</dd></div>
      </dl>
      <p class="reg-help">
        Before is the {{ report.rules.baselineDays }} days up to the sale. After is up to the latest {{ report.rules.afterDays }} days, skipping the first {{ report.rules.settleDays }}.
        A verdict needs {{ report.rules.minDays }} days of real readings on each side. Comparison meters are those at the same station with no Beverly appliance.
        This shows a change alongside the appliance; it does not prove the appliance caused it.
      </p>

      <template v-for="group in groups" :key="group.title">
        <h2 class="imp-h">{{ group.title }}</h2>
        <div class="reg-table-wrap">
          <table class="reg-table" :data-testid="group.testid">
            <thead><tr><th scope="col">{{ group.column }}</th><th scope="col">Measured</th><th scope="col">Before</th><th scope="col">After</th><th scope="col">Compared change</th><th scope="col">Used more</th></tr></thead>
            <tbody><tr v-for="row in group.rows" :key="row.name"><td>{{ row.name }}</td><td>{{ row.measured }} of {{ row.sales }}</td><td>{{ kwh(row.beforeKwhPerDay) }}</td><td>{{ kwh(row.afterKwhPerDay) }}</td><td>{{ percent(row.netPercent) }}</td><td>{{ row.increased }}</td></tr></tbody>
          </table>
        </div>
      </template>

      <h2 class="imp-h">Meters</h2>
      <div class="reg-table-wrap">
        <table class="reg-table" data-testid="impact-meters">
          <thead><tr><th scope="col">Customer and meter</th><th scope="col">Appliance</th><th scope="col">Before</th><th scope="col">After</th><th scope="col">Change</th><th scope="col">Result</th><th scope="col"><span class="reg-sr">Actions</span></th></tr></thead>
          <tbody>
            <tr v-for="item in report.items" :key="item.sale_id">
              <td>{{ item.customer }}<br /><small class="reg-help">{{ item.meter_id }} · {{ item.station_id }}</small></td>
              <td>{{ item.appliance }}<small v-if="item.other_appliance" class="reg-help"><br />Meter has more than one appliance</small></td>
              <td>{{ kwh(item.baseline_kwh_per_day) }}<br /><small class="reg-help">{{ item.baseline_days }} days</small></td>
              <td>{{ kwh(item.after_kwh_per_day) }}<br /><small class="reg-help">{{ item.after_days }} days</small></td>
              <td>{{ percent(item.changePercent) }}</td>
              <td><span class="reg-badge">{{ OUTCOMES[item.outcome] }}</span></td>
              <td class="reg-actions"><button type="button" class="reg-btn" :data-testid="`impact-view-${item.sale_id}`" @click="view(item)">Daily use</button></td>
            </tr>
          </tbody>
        </table>
      </div>

      <section v-if="selected" class="imp-card" aria-live="polite" data-testid="impact-chart">
        <h2 class="imp-h">{{ selected.customer }} · {{ selected.appliance }}</h2>
        <p v-if="ops.errors.series" class="reg-problems" role="alert">{{ ops.errors.series }}</p>
        <p v-else-if="!series" class="reg-help" role="status">Loading daily readings…</p>
        <p v-else-if="!series.days.length" class="reg-help">No usable daily readings for this meter.</p>
        <template v-else>
          <svg viewBox="0 0 600 160" role="img" :aria-label="`Daily electricity use. The line marks the sale on ${formatPueDate(series.installedOn)}. Peak ${kwh(peak)}.`" preserveAspectRatio="none">
            <rect v-for="bar in bars" :key="bar.date" :x="bar.x" :y="160 - bar.height" :width="bar.width" :height="bar.height" :class="bar.after ? 'imp-after' : 'imp-before'"><title>{{ bar.date }}: {{ kwh(bar.kwh) }}</title></rect>
            <line :x1="installX" :x2="installX" y1="0" y2="160" class="imp-mark" />
          </svg>
          <p class="reg-help">Grey is before the sale on {{ formatPueDate(series.installedOn) }}, green is after. Peak {{ kwh(peak) }}. Gaps are days with no usable reading.</p>
        </template>
      </section>
    </template>
  </section>
</template>

<script setup>
/** Before and after electricity use for meters with an appliance. Server measurements only. */
import { computed, onMounted, ref } from "vue";
import { usePueOperationsStore } from "../stores/pue-operations-store.js";
import { formatPueDate } from "../services/pue-api.js";

const OUTCOMES = { increased: "Uses more", unchanged: "No clear change", decreased: "Uses less", not_enough_data: "Not enough data" };
const ops = usePueOperationsStore();
const selected = ref(null);
const report = computed(() => ops.data.impact);
const series = computed(() => ops.data.series);
const kwh = (v) => (v === null || v === undefined ? "—" : `${Number(v).toFixed(2)} kWh/day`);
const percent = (v) => (v === null || v === undefined ? "—" : `${v > 0 ? "+" : ""}${v}%`);
const ngn = (v) => (v === null || v === undefined ? "—" : `₦${Number(v).toLocaleString("en-NG", { maximumFractionDigits: 0 })}`);
const groups = computed(() => [
  { title: "By appliance", column: "Appliance", testid: "impact-by-appliance", rows: report.value.byAppliance },
  { title: "By station", column: "Station", testid: "impact-by-station", rows: report.value.byStation }
]);

const DAY = 86400000;
const span = computed(() => (series.value ? Math.max(1, (Date.now() - Date.parse(series.value.from)) / DAY) : 1));
const position = (date) => ((Date.parse(date) - Date.parse(series.value.from)) / DAY / span.value) * 600;
const peak = computed(() => Math.max(0, ...(series.value?.days ?? []).map((d) => Number(d.kwh))));
const bars = computed(() => (series.value?.days ?? []).map((d) => ({
  date: d.reading_date,
  kwh: d.kwh,
  x: position(d.reading_date),
  width: Math.max(1, 600 / span.value - 1),
  height: peak.value ? (Number(d.kwh) / peak.value) * 150 : 0,
  after: d.reading_date >= series.value.installedOn
})));
const installX = computed(() => (series.value ? position(series.value.installedOn) : 0));

const load = () => ops.load("impact", "/appliance-impact", "report");
async function view(item) {
  selected.value = item;
  delete ops.data.series;
  await ops.load("series", `/appliance-impact/${item.sale_id}`, "series");
}
onMounted(load);
</script>

<style scoped>
.imp-h { font-size: 1rem; margin: 20px 0 8px; }
.imp-facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 190px), 1fr)); gap: 10px; margin: 0 0 8px; }
.imp-facts div { padding: 12px; border: 1px solid var(--acob-line); border-radius: var(--acob-radius-md); background: var(--acob-surface); }
.imp-facts dd { margin: 4px 0 0; font-size: 1.125rem; font-variant-numeric: tabular-nums; }
.imp-card svg { width: 100%; height: 180px; }
.imp-before { fill: var(--acob-muted, #6b7280); }
.imp-after { fill: var(--acob-green, #12862f); }
.imp-mark { stroke: currentColor; stroke-dasharray: 4 4; }
</style>
