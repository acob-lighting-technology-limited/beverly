<template>
  <section class="reg" aria-label="Collections" data-testid="collections-page">
    <header class="reg-head">
      <div>
        <h1 class="reg-title">Collections</h1>
        <p class="reg-blurb">Overdue plans move from reminder to call, field visit and disconnect approval. A missed promise reopens the case.</p>
      </div>
    </header>

    <p v-if="problem && !selected" class="reg-problems" role="alert" data-testid="collections-problem">{{ problem }}</p>
    <p v-if="notice" class="reg-toast" role="status" data-testid="collections-toast">{{ notice }}</p>
    <div v-if="ops.errors.escalations" class="reg-alert" role="alert"><span>{{ ops.errors.escalations }}</span><button type="button" class="reg-btn" @click="load">Try again</button></div>

    <div class="reg-tabs" role="group" aria-label="Stage">
      <button v-for="s in STAGES" :key="s.key" type="button" class="reg-tab" :aria-pressed="stage === s.key" :data-testid="`collections-stage-${s.key || 'all'}`" @click="stage = s.key">{{ s.label }}<span class="reg-tab-count">{{ countFor(s.key) }}</span></button>
    </div>

    <div class="reg-table-wrap">
      <table v-stack-table class="reg-table">
        <thead><tr><th scope="col">Customer</th><th scope="col">Overdue</th><th scope="col">Stage</th><th scope="col">Next step by</th><th scope="col">Status</th><th scope="col">Assigned</th><th scope="col"><span class="reg-sr">Actions</span></th></tr></thead>
        <tbody>
          <tr v-for="item in rows" :key="item.id" :data-testid="`collections-row-${item.id}`">
            <td><div class="reg-person"><span class="reg-avatar" aria-hidden="true">{{ initials(item.pue_appliance_sales?.customers?.full_name) }}</span><div><strong>{{ item.pue_appliance_sales?.customers?.full_name ?? 'Unnamed customer' }}</strong><small class="reg-sub">{{ item.pue_appliance_sales?.contact_phone ?? item.pue_appliance_sales?.customers?.phone ?? 'No phone' }} · {{ item.pue_appliance_sales?.pue_appliances?.serial_number }}</small></div></div></td>
            <td>{{ nairaFromMinor(item.overdueMinor) }}</td>
            <td>{{ stageLabel(item.stage) }}</td>
            <td>{{ item.stage_due_on ? formatPueDate(item.stage_due_on) : 'Decision needed' }}</td>
            <td>
              <span class="reg-badge">{{ item.status }}</span>
              <small v-if="item.promised_on" class="reg-sub">Promised {{ formatPueDate(item.promised_on) }}</small>
              <small v-if="item.broken_promises" class="reg-sub">Broken promises: {{ item.broken_promises }}</small>
              <small v-if="item.disconnect_decision" class="reg-sub">Disconnect {{ item.disconnect_decision }}</small>
            </td>
            <td>{{ item.assigned_name ?? 'Not assigned' }}</td>
            <td class="reg-actions">
              <button v-if="canEdit" type="button" class="reg-btn" :data-testid="`collections-update-${item.id}`" @click="open(item)">Update</button>
            </td>
          </tr>
        </tbody>
      </table>
      <RegState :loading="ops.loading.escalations && !ops.data.escalations" :empty="Boolean(ops.data.escalations) && !rows.length" title="No cases at this stage" note="Cases are opened once a day." />
    </div>

    <div v-if="selected" class="reg-overlay" @click.self="selected = null" @keydown.esc="selected = null">
    <form v-dialog-focus class="reg-dialog" role="dialog" aria-modal="true" aria-labelledby="collections-title" tabindex="-1" data-testid="collections-form" @submit.prevent="save">
      <h2 id="collections-title" class="reg-dialog-title">{{ selected.pue_appliance_sales?.customers?.full_name ?? 'Customer' }} · {{ stageLabel(selected.stage) }}</h2>
      <label class="reg-field"><span class="reg-label">What happened</span>
        <select v-model="form.status" class="reg-input" data-testid="collections-status">
          <option value="open">Still to do</option><option value="contacted">Customer contacted</option><option value="promised">Promised to pay</option><option value="scheduled">Visit scheduled</option>
        </select>
      </label>
      <label v-if="form.status === 'promised'" class="reg-field"><span class="reg-label">Promised payment date</span><input v-model="form.promisedOn" type="date" class="reg-input" required data-testid="collections-promised" /></label>
      <label v-if="form.status === 'scheduled'" class="reg-field"><span class="reg-label">Visit date</span><input v-model="form.visitOn" type="date" class="reg-input" required data-testid="collections-visit" /></label>
      <label class="reg-field"><span class="reg-label">Assigned to</span>
        <select v-model="form.assignedTo" class="reg-input" data-testid="collections-assignee"><option value="">Not assigned</option><option v-for="p in ops.data.staff ?? []" :key="p.id" :value="p.id">{{ p.name }}</option></select>
      </label>
      <p v-if="problem" class="reg-problems" role="alert" data-testid="collections-form-problem">{{ problem }}</p>
      <div class="reg-dialog-actions">
        <button type="button" class="reg-btn" @click="selected = null">Close</button>
        <button type="submit" class="reg-btn reg-btn--primary" :disabled="saving" data-testid="collections-save">Save</button>
      </div>
      <fieldset v-if="isSuperAdmin && selected.stage === 'disconnect_approval' && !selected.disconnect_decision" class="col-decide">
        <legend>Disconnect decision</legend>
        <p class="reg-help">Approving raises a request for the meter provider. It does not switch the meter off by itself.</p>
        <input v-model="reason" class="reg-input" maxlength="300" aria-label="Reason for the decision" placeholder="Reason" data-testid="collections-reason" />
        <div class="reg-dialog-actions">
          <button type="button" class="reg-btn" :disabled="saving || reason.trim().length < 3" data-testid="collections-reject" @click="decide('rejected')">Reject</button>
          <button type="button" class="reg-btn reg-btn--primary" :disabled="saving || reason.trim().length < 3" data-testid="collections-approve" @click="decide('approved')">Approve disconnect request</button>
        </div>
      </fieldset>
    </form>
    </div>

    <form v-if="days" class="reg-card" data-testid="collections-settings" @submit.prevent="saveDays">
      <h2 class="reg-h">Days at each stage</h2>
      <p class="reg-help">Counted from the end of the sale's grace period.</p>
      <label v-for="field in DAY_FIELDS" :key="field.key" class="reg-field"><span class="reg-label">{{ field.label }}</span><input v-model.number="days[field.key]" type="number" min="1" max="90" class="reg-input" :disabled="!canSettings" required :data-testid="`collections-days-${field.key}`" /></label>
      <button v-if="canSettings" type="submit" class="reg-btn reg-btn--primary" :disabled="saving" data-testid="collections-days-save">Save days</button>
    </form>
  </section>
</template>

<script setup>
import { initials } from "../services/initials.js";
/** Escalation queue for overdue appliance plans. */
import { computed, onMounted, reactive, ref } from "vue";
import RegState from "./RegState.vue";
import { vStackTable } from "../services/stack-table.js";
import { vDialogFocus } from "../services/dialog-focus.js";
import { usePueOperationsStore } from "../stores/pue-operations-store.js";
import { useBatterySwapAuthStore } from "../stores/auth";
import { formatPueDate, nairaFromMinor, pueApi } from "../services/pue-api.js";

const STAGES = [{ key: "", label: "All" }, { key: "reminder", label: "Reminder" }, { key: "call", label: "Call" }, { key: "visit", label: "Field visit" }, { key: "disconnect_approval", label: "Disconnect approval" }];
const DAY_FIELDS = [{ key: "reminderDays", label: "Reminder" }, { key: "callDays", label: "Call task" }, { key: "visitDays", label: "Field visit" }];

const ops = usePueOperationsStore();
const auth = useBatterySwapAuthStore();
const isSuperAdmin = computed(() => auth.user?.role === "super-admin");
const canEdit = computed(() => auth.can("pue.recovery.manage"));
const canSettings = computed(() => auth.can("pue.settings.manage"));
const stage = ref("");
const selected = ref(null);
const form = reactive({ status: "contacted", promisedOn: "", visitOn: "", assignedTo: "" });
const reason = ref("");
const days = ref(null);
const saving = ref(false);
const problem = ref("");
const notice = ref("");

const all = computed(() => ops.data.escalations?.items ?? []);
const rows = computed(() => all.value.filter((i) => !stage.value || i.stage === stage.value));
const countFor = (key) => all.value.filter((i) => !key || i.stage === key).length;
const stageLabel = (key) => STAGES.find((s) => s.key === key)?.label ?? key;

async function load() {
  await Promise.all([ops.load("escalations", "/escalations", null), ops.load("staff", "/appliance-technicians")]);
  const settings = ops.data.escalations?.settings;
  days.value = settings ? { ...settings } : null;
}
function open(item) {
  selected.value = item;
  reason.value = "";
  problem.value = "";
  Object.assign(form, { status: item.status, promisedOn: item.promised_on ?? "", visitOn: item.visit_on ?? "", assignedTo: item.assigned_to ?? "" });
}
async function run(action, message) {
  if (saving.value) return;
  saving.value = true;
  problem.value = "";
  notice.value = "";
  try {
    await action();
    selected.value = null;
    await load();
    notice.value = message;
  } catch (failure) {
    problem.value = failure.message;
  } finally {
    saving.value = false;
  }
}
const save = () => run(() => pueApi.opsPatch(`/escalations/${selected.value.id}`, {
  status: form.status,
  promisedOn: form.status === "promised" ? form.promisedOn : null,
  visitOn: form.status === "scheduled" ? form.visitOn : null,
  assignedTo: form.assignedTo || null
}), "Case updated.");
const decide = (decision) => run(() => pueApi.opsPost(`/escalations/${selected.value.id}/disconnect`, { decision, reason: reason.value.trim() }), decision === "approved" ? "Disconnect request raised for the meter provider." : "Disconnect rejected.");
const saveDays = () => run(() => pueApi.opsPatch("/escalation-settings", days.value), "Stage days saved.");
onMounted(load);
</script>

<style scoped>
.col-decide { display: grid; gap: 8px; margin: 18px 0 0; border: 1px solid var(--acob-line); border-radius: var(--acob-radius-md); padding: 12px; }
</style>
