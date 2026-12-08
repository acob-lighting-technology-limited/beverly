<template>
  <section class="reg" aria-label="Stock operations" data-testid="stock-ops-page">
    <header class="reg-head">
      <div>
        <h1 class="reg-title">Stock operations</h1>
        <p class="reg-blurb">Move units between stations, inspect returns, watch minimums and count stock.</p>
      </div>
    </header>

    <div class="ops-tabs" role="group" aria-label="Stock task">
      <button v-for="t in TABS" :key="t.key" type="button" :class="['reg-btn', { 'reg-btn--primary': tab === t.key }]" :aria-pressed="tab === t.key" :data-testid="`stock-tab-${t.key}`" @click="show(t.key)">{{ t.label }}</button>
    </div>

    <p v-if="notice" class="reg-toast" role="status" data-testid="stock-toast">{{ notice }}</p>
    <p v-if="problem" class="reg-problems" role="alert" data-testid="stock-problem">{{ problem }}</p>
    <div v-if="loadError" class="reg-alert" role="alert"><span>{{ loadError }}</span><button type="button" class="reg-btn" @click="show(tab)">Try again</button></div>

    <!-- Transfers -->
    <template v-if="tab === 'transfers'">
      <form v-if="canEdit" class="ops-card" data-testid="transfer-form" @submit.prevent="dispatch">
        <h2 class="ops-h">Dispatch a unit</h2>
        <SerialScanner testid="transfer" @scan="(code) => pickBySerial(code, transfer)" />
        <label class="reg-field"><span class="reg-label">Unit</span>
          <select v-model="transfer.applianceId" class="reg-input" required data-testid="transfer-unit">
            <option value="">Choose…</option>
            <option v-for="u in movable" :key="u.id" :value="u.id">{{ unitLabel(u) }} · at {{ u.station_id }}</option>
          </select>
        </label>
        <label class="reg-field"><span class="reg-label">To station</span>
          <select v-model="transfer.toStationId" class="reg-input" required data-testid="transfer-to">
            <option value="">Choose…</option>
            <option v-for="s in stations" :key="s.id" :value="s.id">{{ stationLabel(s) }}</option>
          </select>
        </label>
        <label class="reg-field"><span class="reg-label">Note (optional)</span><input v-model="transfer.note" class="reg-input" maxlength="300" data-testid="transfer-note" /></label>
        <button type="submit" class="reg-btn reg-btn--primary" :disabled="saving || !transfer.applianceId || !transfer.toStationId" data-testid="transfer-dispatch">Dispatch</button>
      </form>
      <div class="reg-table-wrap">
        <table class="reg-table">
          <thead><tr><th scope="col">Unit</th><th scope="col">From</th><th scope="col">To</th><th scope="col">Dispatched</th><th scope="col">Status</th><th scope="col"><span class="reg-sr">Actions</span></th></tr></thead>
          <tbody>
            <tr v-for="t in ops.data.transfers ?? []" :key="t.id" :data-testid="`transfer-row-${t.id}`">
              <td>{{ t.pue_appliances?.serial_number }}<br /><small class="reg-help">{{ t.pue_appliances?.pue_appliance_types?.name }}</small></td>
              <td>{{ t.from_station_id }}</td><td>{{ t.to_station_id }}</td><td>{{ formatPueDate(t.dispatched_at) }}</td>
              <td><span class="reg-badge">{{ t.status === 'dispatched' ? 'in transit' : t.status }}</span></td>
              <td class="reg-actions">
                <template v-if="canEdit && t.status === 'dispatched'">
                  <button type="button" class="reg-btn" :disabled="saving" :data-testid="`transfer-receive-${t.id}`" @click="closeTransfer(t, 'received')">Receive</button>
                  <button type="button" class="reg-btn" :disabled="saving" :data-testid="`transfer-cancel-${t.id}`" @click="closeTransfer(t, 'cancelled')">Cancel</button>
                </template>
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="ops.data.transfers && !ops.data.transfers.length" class="reg-help ops-empty">No transfers yet.</p>
      </div>
    </template>

    <!-- Returns inspection -->
    <template v-else-if="tab === 'inspection'">
      <form v-if="canEdit" class="ops-card" data-testid="inspection-form" @submit.prevent="inspect">
        <h2 class="ops-h">Inspect a returned unit</h2>
        <SerialScanner testid="inspection" @scan="(code) => pickBySerial(code, inspection, ops.data.inspections)" />
        <label class="reg-field"><span class="reg-label">Unit waiting for inspection</span>
          <select v-model="inspection.applianceId" class="reg-input" required data-testid="inspection-unit">
            <option value="">Choose…</option>
            <option v-for="u in ops.data.inspections ?? []" :key="u.id" :value="u.id">{{ unitLabel(u) }}{{ u.station_id ? ` · at ${u.station_id}` : '' }}</option>
          </select>
        </label>
        <label class="reg-field"><span class="reg-label">Result</span>
          <select v-model="inspection.outcome" class="reg-input" data-testid="inspection-outcome">
            <option value="pass">Passed: back in stock</option>
            <option value="repair">Needs repair: mark faulty</option>
            <option value="scrap">Not usable: retire</option>
          </select>
        </label>
        <label class="reg-field"><span class="reg-label">What did you find?</span><input v-model="inspection.notes" class="reg-input" required minlength="3" maxlength="500" data-testid="inspection-notes" /></label>
        <button type="submit" class="reg-btn reg-btn--primary" :disabled="saving || !inspection.applianceId || inspection.notes.trim().length < 3" data-testid="inspection-save">Record inspection</button>
      </form>
      <p v-if="ops.data.inspections && !ops.data.inspections.length" class="reg-help">No returned units are waiting. A repossessed unit appears here before it can be sold again.</p>
    </template>

    <!-- Minimums -->
    <template v-else-if="tab === 'minimums'">
      <form v-if="canEdit" class="ops-card" data-testid="minimum-form" @submit.prevent="saveMinimum">
        <h2 class="ops-h">Set a minimum</h2>
        <label class="reg-field"><span class="reg-label">Station</span>
          <select v-model="minimum.stationId" class="reg-input" required data-testid="minimum-station"><option value="">Choose…</option><option v-for="s in stations" :key="s.id" :value="s.id">{{ stationLabel(s) }}</option></select>
        </label>
        <label class="reg-field"><span class="reg-label">Appliance</span>
          <select v-model="minimum.typeId" class="reg-input" required data-testid="minimum-type"><option value="">Choose…</option><option v-for="t in types" :key="t.id" :value="t.id">{{ t.name }}</option></select>
        </label>
        <label class="reg-field"><span class="reg-label">Keep at least (0 removes the alert)</span><input v-model.number="minimum.minQty" type="number" min="0" max="10000" class="reg-input" required data-testid="minimum-qty" /></label>
        <button type="submit" class="reg-btn reg-btn--primary" :disabled="saving || !minimum.stationId || !minimum.typeId" data-testid="minimum-save">Save minimum</button>
      </form>
      <div class="reg-table-wrap">
        <table class="reg-table">
          <thead><tr><th scope="col">Station</th><th scope="col">Appliance</th><th scope="col">In stock</th><th scope="col">Minimum</th><th scope="col">Alert</th></tr></thead>
          <tbody>
            <tr v-for="l in ops.data.levels ?? []" :key="`${l.stationId}-${l.typeId}`">
              <td>{{ l.stationId }}</td><td>{{ l.typeName ?? '—' }}</td><td>{{ l.available }}</td><td>{{ l.minQty }}</td>
              <td><span :class="['reg-badge', { 'reg-badge--lost': l.low }]">{{ l.low ? 'Low stock' : 'OK' }}</span></td>
            </tr>
          </tbody>
        </table>
        <p v-if="ops.data.levels && !ops.data.levels.length" class="reg-help ops-empty">No minimums set, so no low-stock alerts yet.</p>
      </div>
    </template>

    <!-- Counts -->
    <template v-else>
      <form v-if="canEdit" class="ops-card" data-testid="count-form" @submit.prevent="saveCount">
        <h2 class="ops-h">Count a station</h2>
        <label class="reg-field"><span class="reg-label">Station</span>
          <select v-model="count.stationId" class="reg-input" required data-testid="count-station"><option value="">Choose…</option><option v-for="s in stations" :key="s.id" :value="s.id">{{ stationLabel(s) }}</option></select>
        </label>
        <SerialScanner testid="count" label="Scan units" continuous @scan="addSerial" />
        <label class="reg-field"><span class="reg-label">Serial numbers found, one per line</span><textarea v-model="count.serials" class="reg-input ops-serials" rows="6" data-testid="count-serials"></textarea></label>
        <label class="reg-field"><span class="reg-label">Note (optional)</span><input v-model="count.note" class="reg-input" maxlength="300" data-testid="count-note" /></label>
        <button type="submit" class="reg-btn reg-btn--primary" :disabled="saving || !count.stationId" data-testid="count-save">Save count ({{ countedSerials.length }})</button>
      </form>
      <p v-if="uncounted.length" class="reg-help" data-testid="count-due">Not counted in the last 30 days: {{ uncounted.join(', ') }}.</p>
      <div class="reg-table-wrap">
        <table class="reg-table">
          <thead><tr><th scope="col">Date</th><th scope="col">Station</th><th scope="col">Expected</th><th scope="col">Missing</th><th scope="col">Not expected here</th></tr></thead>
          <tbody>
            <tr v-for="c in ops.data.counts ?? []" :key="c.id">
              <td>{{ formatPueDate(c.created_at) }}</td><td>{{ c.station_id }}</td><td>{{ c.expected_count }}</td>
              <td class="ops-wrap">{{ c.missing_serials.join(', ') || 'None' }}</td><td class="ops-wrap">{{ c.unexpected_serials.join(', ') || 'None' }}</td>
            </tr>
          </tbody>
        </table>
        <p v-if="ops.data.counts && !ops.data.counts.length" class="reg-help ops-empty">No counts recorded yet.</p>
      </div>
    </template>
  </section>
</template>

<script setup>
/** Station transfers, return inspection, low-stock minimums and stock counts. */
import { computed, onMounted, reactive, ref } from "vue";
import SerialScanner from "./SerialScanner.vue";
import { usePueOperationsStore } from "../stores/pue-operations-store.js";
import { usePueRegistryStore } from "../stores/pue-registry-store.js";
import { useBatterySwapAuthStore } from "../stores/auth";
import { formatPueDate } from "../services/pue-api.js";
import { recordLabel } from "../services/registry-config.js";

const TABS = [
  { key: "transfers", label: "Transfers", path: "/appliance-transfers" },
  { key: "inspection", label: "Returns", path: "/appliance-inspections" },
  { key: "minimums", label: "Low stock", path: "/appliance-stock-levels" },
  { key: "counts", label: "Stock counts", path: "/appliance-stock-counts" }
];
const DATA_KEY = { transfers: "transfers", inspection: "inspections", minimums: "levels", counts: "counts" };

const ops = usePueOperationsStore();
const registry = usePueRegistryStore();
const auth = useBatterySwapAuthStore();
const canEdit = computed(() => ["super-admin", "operations-manager", "operations-officer"].includes(auth.user?.role ?? ""));

const tab = ref("transfers");
const saving = ref(false);
const problem = ref("");
const notice = ref("");
const transfer = reactive({ applianceId: "", toStationId: "", note: "" });
const inspection = reactive({ applianceId: "", outcome: "pass", notes: "" });
const minimum = reactive({ stationId: "", typeId: "", minQty: 1 });
const count = reactive({ stationId: "", serials: "", note: "" });

const units = computed(() => registry.options["appliance-units"] ?? []);
const types = computed(() => registry.options["appliance-types"] ?? []);
const stations = computed(() => registry.options["beverly-stations"] ?? []);
const movable = computed(() => units.value.filter((u) => ["in_stock", "faulty"].includes(u.status) && u.station_id));
const loadError = computed(() => ops.errors[DATA_KEY[tab.value]]);
const unitLabel = (unit) => recordLabel("appliance-units", unit);
const stationLabel = (station) => recordLabel("beverly-stations", station);
const countedSerials = computed(() => count.serials.split(/[\n,]/).map((s) => s.trim()).filter(Boolean));
const uncounted = computed(() => {
  if (!ops.data.counts) return [];
  const since = Date.now() - 30 * 86400000;
  const recent = new Set(ops.data.counts.filter((c) => Date.parse(c.created_at) >= since).map((c) => c.station_id));
  const holding = units.value.filter((u) => u.station_id && ["in_stock", "faulty", "inspection"].includes(u.status)).map((u) => u.station_id);
  return [...new Set(holding)].filter((station) => !recent.has(station)).sort();
});

async function show(key) {
  tab.value = key;
  problem.value = "";
  notice.value = "";
  await ops.load(DATA_KEY[key], TABS.find((t) => t.key === key).path);
}
function pickBySerial(code, form, pool) {
  problem.value = "";
  const list = pool ?? movable.value;
  const match = list.find((u) => u.serial_number.toUpperCase() === code.toUpperCase());
  if (match) form.applianceId = match.id;
  else problem.value = `No unit that can be chosen here has serial ${code}.`;
}
function addSerial(code) {
  if (!countedSerials.value.includes(code)) count.serials = [...countedSerials.value, code].join("\n");
}

async function save(path, body, message, reset) {
  if (saving.value) return;
  saving.value = true;
  problem.value = "";
  notice.value = "";
  try {
    await ops.post(path, body);
    reset?.();
    await Promise.all([ops.load(DATA_KEY[tab.value], TABS.find((t) => t.key === tab.value).path), registry.loadOptions("appliance-units")]);
    notice.value = message;
  } catch (failure) {
    problem.value = failure.message;
  } finally {
    saving.value = false;
  }
}
const dispatch = () => save("/appliance-transfers", { applianceId: transfer.applianceId, toStationId: transfer.toStationId, note: transfer.note || null }, "Unit dispatched. Receive it when it arrives.", () => Object.assign(transfer, { applianceId: "", toStationId: "", note: "" }));
const closeTransfer = (item, outcome) => save(`/appliance-transfers/${item.id}/close`, { outcome }, outcome === "received" ? "Unit received." : "Transfer cancelled.");
const inspect = () => save(`/appliance-units/${inspection.applianceId}/inspection`, { outcome: inspection.outcome, notes: inspection.notes.trim() }, "Inspection recorded.", () => Object.assign(inspection, { applianceId: "", outcome: "pass", notes: "" }));
const saveMinimum = () => save("/appliance-stock-levels", { stationId: minimum.stationId, typeId: minimum.typeId, minQty: Number(minimum.minQty) || 0 }, "Minimum saved.");
const saveCount = () => save("/appliance-stock-counts", { stationId: count.stationId, serials: countedSerials.value, note: count.note || null }, "Count saved.", () => Object.assign(count, { serials: "", note: "" }));

onMounted(() => Promise.all([show("transfers"), registry.loadOptions("appliance-units"), registry.loadOptions("appliance-types"), registry.loadOptions("beverly-stations")]));
</script>

<style scoped>
.ops-tabs { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
.ops-card { display: grid; gap: 10px; max-width: 480px; margin-bottom: 18px; padding: 16px; border: 1px solid var(--acob-line); border-radius: var(--acob-radius-md); background: var(--acob-surface); }
.ops-h { margin: 0; font-size: 1rem; }
.ops-serials { min-height: 120px; padding-block: 8px; }
.ops-wrap { white-space: normal; overflow-wrap: anywhere; max-width: 280px; }
.ops-empty { padding: 12px; }
</style>
