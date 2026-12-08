<template>
  <section class="reg" aria-label="Revenue" data-testid="revenue-page">
    <header class="reg-head">
      <div>
        <h1 class="reg-title">Revenue</h1>
        <p class="reg-blurb">Appliance money from contract to cash, with battery swap takings alongside.</p>
      </div>
      <button type="button" class="reg-btn" :disabled="!report?.ledger.length" data-testid="revenue-export" @click="exportCsv">Export payments (CSV)</button>
    </header>

    <form class="rev-range" @submit.prevent="load">
      <label class="reg-field"><span class="reg-label">From</span><input v-model="from" type="date" class="reg-input" data-testid="revenue-from" /></label>
      <label class="reg-field"><span class="reg-label">To</span><input v-model="to" type="date" class="reg-input" data-testid="revenue-to" /></label>
      <button type="submit" class="reg-btn reg-btn--primary" data-testid="revenue-apply">Show</button>
    </form>

    <div v-if="ops.errors.revenue" class="reg-alert" role="alert"><span>{{ ops.errors.revenue }}</span><button type="button" class="reg-btn" @click="load">Try again</button></div>
    <p v-else-if="!report" class="reg-help" role="status">Loading…</p>
    <template v-else>
      <p v-if="report.truncated" class="reg-alert" role="alert">There are more records than one report can read, so these totals are incomplete.</p>

      <h2 class="rev-h">All appliance sales to date</h2>
      <dl class="rev-facts" data-testid="revenue-position">
        <div v-for="item in position" :key="item.label"><dt>{{ item.label }}</dt><dd>{{ nairaFromMinor(item.value) }}</dd></div>
      </dl>

      <h2 class="rev-h">{{ formatPueDate(report.from) }} to {{ formatPueDate(report.to) }}</h2>
      <dl class="rev-facts">
        <div><dt>Appliance money collected</dt><dd>{{ nairaFromMinor(report.period.collectedMinor) }}</dd></div>
        <div><dt>Swap takings, less refunds</dt><dd>{{ nairaFromMinor(report.period.swapMinor) }}</dd></div>
        <div><dt>Payments with no reference or receipt</dt><dd>{{ report.period.unevidencedCount }}</dd></div>
      </dl>

      <template v-for="table in tables" :key="table.title">
        <h2 class="rev-h">{{ table.title }}</h2>
        <div class="reg-table-wrap">
          <table class="reg-table" :data-testid="table.testid">
            <thead><tr><th v-for="c in table.columns" :key="c.label" scope="col">{{ c.label }}</th></tr></thead>
            <tbody><tr v-for="(row, i) in table.rows" :key="i"><td v-for="c in table.columns" :key="c.label">{{ c.value(row) }}</td></tr></tbody>
          </table>
          <p v-if="!table.rows.length" class="reg-help rev-empty">Nothing recorded in this period.</p>
        </div>
      </template>
    </template>
  </section>
</template>

<script setup>
/** Appliance revenue tracking. Every figure comes from recorded sales and payments. */
import { computed, onMounted, ref } from "vue";
import { usePueOperationsStore } from "../stores/pue-operations-store.js";
import { formatPueDate, nairaFromMinor } from "../services/pue-api.js";

const ops = usePueOperationsStore();
const from = ref("");
const to = ref("");
const report = computed(() => ops.data.revenue);
const money = (key, label) => ({ label, value: (row) => nairaFromMinor(row[key]) });
const text = (key, label) => ({ label, value: (row) => row[key] || "—" });

const position = computed(() => {
  const p = report.value.position;
  return [
    { label: "Contracted", value: p.contractedMinor },
    { label: "Collected", value: p.collectedMinor },
    { label: "Still owed on live plans", value: p.outstandingMinor },
    { label: "Of which overdue", value: p.overdueMinor },
    { label: "Unpaid on cancelled or repossessed sales", value: p.lostMinor }
  ];
});
const tables = computed(() => {
  const r = report.value;
  const split = [money("contractedMinor", "Sold in period"), money("collectedMinor", "Collected in period"), money("outstandingMinor", "Owed now")];
  return [
    { title: "By month", testid: "revenue-monthly", rows: r.monthly, columns: [text("month", "Month"), money("contractedMinor", "Appliances sold"), money("collectedMinor", "Appliance cash"), money("swapMinor", "Swaps")] },
    { title: "By station", testid: "revenue-station", rows: r.byStation, columns: [text("name", "Station"), ...split] },
    { title: "By appliance", testid: "revenue-appliance", rows: r.byAppliance, columns: [text("name", "Appliance"), ...split] },
    { title: "By payment method", testid: "revenue-method", rows: r.byMethod, columns: [text("method", "Method"), text("count", "Payments"), money("amountMinor", "Amount")] },
    { title: `Latest payments (${r.ledger.length} in period)`, testid: "revenue-ledger", rows: r.ledger.slice(0, 50), columns: [text("date", "Date"), text("customer", "Customer"), text("serial", "Unit"), text("method", "Method"), text("reference", "Reference"), money("amountMinor", "Amount")] }
  ];
});

const load = () => ops.load("revenue", `/revenue?${new URLSearchParams({ ...(from.value ? { from: from.value } : {}), ...(to.value ? { to: to.value } : {}) })}`, "report");

function exportCsv() {
  // A leading =, +, - or @ would run as a formula in a spreadsheet.
  const safe = (value) => `"${String(value ?? "").replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"`;
  const lines = [["date", "customer", "serial_number", "appliance", "station_id", "method", "reference", "amount_naira"],
    ...report.value.ledger.map((p) => [p.date, p.customer, p.serial, p.appliance, p.station, p.method, p.reference, (p.amountMinor / 100).toFixed(2)])];
  const url = URL.createObjectURL(new Blob([lines.map((l) => l.map(safe).join(",")).join("\r\n")], { type: "text/csv" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `appliance-payments-${report.value.from}-to-${report.value.to}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}
onMounted(load);
</script>

<style scoped>
.rev-range { display: flex; flex-wrap: wrap; gap: 10px; align-items: end; margin-bottom: 8px; }
.rev-h { font-size: 1rem; margin: 20px 0 8px; }
.rev-facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr)); gap: 10px; margin: 0; }
.rev-facts div { padding: 12px; border: 1px solid var(--acob-line); border-radius: var(--acob-radius-md); background: var(--acob-surface); }
.rev-facts dd { margin: 4px 0 0; font-size: 1.125rem; font-variant-numeric: tabular-nums; }
.rev-empty { padding: 12px; }
</style>
