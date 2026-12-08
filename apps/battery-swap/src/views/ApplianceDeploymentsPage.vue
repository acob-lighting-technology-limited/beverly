<template>
  <section class="reg" aria-label="Deployments" data-testid="deployments-page">
    <header class="reg-head">
      <div>
        <h1 class="reg-title">Deployments</h1>
        <p class="reg-blurb">Sold appliances, from waiting to received and in use.</p>
      </div>
    </header>

    <div class="dep-pipeline" role="group" aria-label="Delivery stage">
      <button v-for="t in TABS" :key="t.key" type="button" class="dep-stage" :aria-pressed="tab === t.key" :data-testid="`deployments-tab-${t.key}`" @click="show(t.key)"><span class="dep-step">{{ t.step }}</span><strong class="dep-count">{{ counts ? counts[t.key] : '–' }}</strong><span class="dep-label">{{ t.label }}</span></button>
    </div>

    <p v-if="notice" class="reg-toast" role="status" data-testid="deployments-toast">{{ notice }}</p>
    <div v-if="ops.errors.deployments" class="reg-alert" role="alert"><span>{{ ops.errors.deployments }}</span><button type="button" class="reg-btn" @click="show(tab)">Try again</button></div>

    <div class="reg-table-wrap">
      <table v-stack-table class="reg-table">
        <thead><tr><th scope="col">Customer</th><th scope="col">Appliance</th><th scope="col">Paid</th><th scope="col">{{ tab === 'deployed' ? 'Received' : 'Waiting' }}</th><th scope="col">Assigned</th><th scope="col"><span class="reg-sr">Actions</span></th></tr></thead>
        <tbody>
          <tr v-for="item in items" :key="item.id" :data-testid="`deployments-row-${item.id}`">
            <td><div class="reg-person"><span class="reg-avatar" aria-hidden="true">{{ initials(item.customers?.full_name) }}</span><div><strong>{{ item.customers?.full_name ?? 'Unnamed customer' }}</strong><small class="reg-sub">{{ item.contact_phone ?? item.customers?.phone ?? 'No phone' }} · {{ item.station_id }}</small></div></div></td>
            <td>{{ item.pue_appliances?.pue_appliance_types?.name }}<small class="reg-sub">{{ item.pue_appliances?.serial_number }}</small></td>
            <td>{{ nairaFromMinor(item.paidMinor) }}<small class="reg-sub">of {{ nairaFromMinor(item.total_minor) }}</small><progress v-if="item.total_minor > 0" class="reg-meter" :max="item.total_minor" :value="item.paidMinor" aria-label="Share paid" /></td>
            <td v-if="tab === 'deployed'">{{ formatPueDate(item.deployed_on) }}<small class="reg-sub">by {{ item.received_by }}</small></td>
            <td v-else>
              {{ waitingDays(item) }} {{ waitingDays(item) === 1 ? 'day' : 'days' }}
              <small v-if="item.scheduled_for" class="reg-sub">Due {{ formatPueDate(item.scheduled_for) }}</small>
              <small v-if="lastFailure(item)" class="reg-sub">Last attempt failed: {{ lastFailure(item) }}</small>
            </td>
            <td>{{ item.deployment_assigned_name ?? 'Not assigned' }}</td>
            <td class="reg-actions"><button v-if="canEdit && tab !== 'deployed'" type="button" class="reg-btn" :data-testid="`deployments-update-${item.id}`" @click="open(item)">Update</button></td>
          </tr>
        </tbody>
      </table>
      <RegState :loading="ops.loading.deployments" :empty="Boolean(ops.data.deployments) && !items.length" :title="EMPTY[tab]" />
    </div>

    <div v-if="selected" class="reg-overlay" @click.self="selected = null" @keydown.esc="selected = null">
    <form v-dialog-focus class="reg-dialog" role="dialog" aria-modal="true" aria-labelledby="deployments-title" tabindex="-1" data-testid="deployments-form" @submit.prevent="save">
      <h2 id="deployments-title" class="reg-dialog-title">{{ selected.customers?.full_name ?? 'Customer' }} · {{ selected.pue_appliances?.serial_number }}</h2>
      <fieldset class="reg-choices">
        <legend class="reg-label">What is happening?</legend>
        <label v-for="[value, label] in actions" :key="value" class="reg-choice"><input v-model="form.action" type="radio" :value="value" :data-testid="`deployments-action-${value}`" @change="problem = ''" /> {{ label }}</label>
      </fieldset>

      <template v-if="form.action === 'schedule'">
        <label class="reg-field"><span class="reg-label">Delivery date</span><input v-model="form.date" type="date" :min="today" required class="reg-input" data-testid="deployments-date" /></label>
      </template>
      <template v-if="form.action === 'deploy'">
        <label class="reg-field"><span class="reg-label">Date received</span><input v-model="form.date" type="date" :max="today" required class="reg-input" data-testid="deployments-date" /></label>
        <label class="reg-field"><span class="reg-label">Received by</span><input v-model="form.receivedBy" required maxlength="120" class="reg-input" data-testid="deployments-receiver" /></label>
        <SerialScanner testid="deployments" label="Scan the unit" @scan="(code) => (form.serialNumber = code)" />
        <label class="reg-field"><span class="reg-label">Serial number handed over</span><input v-model="form.serialNumber" required maxlength="64" class="reg-input" data-testid="deployments-serial" /></label>
      </template>
      <label v-if="['schedule', 'dispatch', 'deploy'].includes(form.action)" class="reg-field"><span class="reg-label">Delivered or installed by (optional)</span>
        <select v-model="form.assignedTo" class="reg-input" data-testid="deployments-assignee"><option value="">Not assigned</option><option v-for="p in ops.data.staff ?? []" :key="p.id" :value="p.id">{{ p.name }}</option></select>
      </label>
      <label v-if="form.action === 'fail' || form.action === 'deploy'" class="reg-field"><span class="reg-label">{{ form.action === 'fail' ? 'Why did it fail?' : 'Note (optional)' }}</span><input v-model="form.note" :required="form.action === 'fail'" maxlength="300" class="reg-input" data-testid="deployments-note" /></label>

      <p v-if="problem" class="reg-problems" role="alert" data-testid="deployments-problem">{{ problem }}</p>
      <div class="reg-dialog-actions">
        <button type="button" class="reg-btn" @click="selected = null">Close</button>
        <button v-if="form.action" type="submit" class="reg-btn reg-btn--primary" :disabled="saving" data-testid="deployments-save">{{ saving ? 'Saving…' : 'Save' }}</button>
      </div>
    </form>
    </div>
  </section>
</template>

<script setup>
import { initials } from "../services/initials.js";
/** Delivery queue for sold appliances. Only the fields for the chosen step are shown. */
import { computed, onMounted, reactive, ref } from "vue";
import SerialScanner from "./SerialScanner.vue";
import RegState from "./RegState.vue";
import { vStackTable } from "../services/stack-table.js";
import { vDialogFocus } from "../services/dialog-focus.js";
import { usePueOperationsStore } from "../stores/pue-operations-store.js";
import { useBatterySwapAuthStore } from "../stores/auth";
import { formatPueDate, nairaFromMinor } from "../services/pue-api.js";

const TABS = [{ key: "pending", step: "Step 1", label: "Awaiting" }, { key: "scheduled", step: "Step 2", label: "Scheduled" }, { key: "dispatched", step: "Step 3", label: "Out for delivery" }, { key: "deployed", step: "Step 4", label: "Received" }, { key: "unrecorded", step: "Older sales", label: "Not recorded" }];

const EMPTY = { pending: "No sales are waiting for delivery", scheduled: "No deliveries are scheduled", dispatched: "Nothing is out for delivery", deployed: "No deliveries recorded yet", unrecorded: "Every sale has a delivery record" };

const ops = usePueOperationsStore();
const auth = useBatterySwapAuthStore();
const canEdit = computed(() => ["super-admin", "operations-manager", "operations-officer"].includes(auth.user?.role ?? ""));
const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Africa/Lagos" }).format(new Date());
const tab = ref("pending");
const items = computed(() => ops.data.deployments?.items ?? []);
const counts = computed(() => ops.data.deployments?.counts ?? null);
const selected = ref(null);
const form = reactive({ action: "", date: "", receivedBy: "", serialNumber: "", assignedTo: "", note: "" });
const saving = ref(false);
const problem = ref("");
const notice = ref("");

const actions = computed(() => {
  const status = selected.value?.deployment_status;
  return [
    ...(["pending", "scheduled", "unrecorded", "dispatched"].includes(status) ? [["schedule", "Schedule delivery"]] : []),
    ...(["pending", "scheduled"].includes(status) ? [["dispatch", "Sent out for delivery"]] : []),
    ["deploy", "Customer received it"],
    ...(["scheduled", "dispatched"].includes(status) ? [["fail", "Delivery failed"]] : [])
  ];
});
const waitingDays = (item) => Math.max(0, Math.floor((Date.now() - Date.parse(item.created_at)) / 86400000));
const lastFailure = (item) => [...(item.pue_appliance_deployment_events ?? [])].sort((a, b) => b.created_at.localeCompare(a.created_at)).find((e) => e.action === "fail")?.note;

async function show(key) {
  tab.value = key;
  selected.value = null;
  delete ops.data.deployments;
  await ops.load("deployments", `/deployments?status=${key}`, null);
}
function open(item) {
  selected.value = item;
  problem.value = "";
  notice.value = "";
  Object.assign(form, { action: "", date: "", receivedBy: "", serialNumber: "", assignedTo: item.deployment_assigned_to ?? "", note: "" });
}
async function save() {
  if (saving.value) return;
  const { action } = form;
  const assigned = form.assignedTo ? { assignedTo: form.assignedTo } : {};
  const body = action === "schedule" ? { action, date: form.date, ...assigned }
    : action === "dispatch" ? { action, ...assigned }
      : action === "fail" ? { action, note: form.note.trim() }
        : { action, date: form.date, receivedBy: form.receivedBy.trim(), serialNumber: form.serialNumber.trim(), note: form.note.trim() || null, ...assigned };
  saving.value = true;
  problem.value = "";
  try {
    await ops.post(`/deployments/${selected.value.id}`, body);
    await show(tab.value);
    notice.value = action === "deploy" ? "Recorded as received. Warranty and impact measurement start from that date." : "Delivery updated.";
  } catch (failure) {
    problem.value = failure.message;
  } finally {
    saving.value = false;
  }
}
onMounted(() => Promise.all([show("pending"), ops.load("staff", "/appliance-technicians")]));
</script>


<style scoped>
.dep-pipeline { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 10px; margin-bottom: 18px; }
.dep-stage { display: grid; gap: 4px; justify-items: start; padding: 14px 16px; border: 1px solid var(--surface-border); border-radius: var(--acob-radius-md); background: var(--acob-surface); color: var(--acob-text); font: inherit; text-align: start; cursor: pointer; }
.dep-stage:hover { border-color: var(--acob-line-strong); }
.dep-stage[aria-pressed="true"] { border-color: var(--gel-mid); background: color-mix(in srgb, var(--gel-mid) 16%, var(--surface-bg)); box-shadow: inset 0 -3px 0 var(--gel-mid); }
.dep-step { color: var(--acob-muted); font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; }
.dep-count { font-size: 28px; line-height: 1.1; font-variant-numeric: tabular-nums; }
.dep-label { font-size: 14px; font-weight: 650; }
@media (max-width: 760px) {
  .dep-pipeline { grid-template-columns: none; grid-auto-flow: column; grid-auto-columns: 40%; gap: 8px; overflow-x: auto; scrollbar-width: none; }
  .dep-stage { padding: 10px 12px; }
  .dep-count { font-size: 22px; }
}
</style>
