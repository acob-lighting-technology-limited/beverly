<template>
  <section class="reg" :aria-label="config.title" data-testid="registry-page">
    <header class="reg-head">
      <div>
        <h1 class="reg-title">{{ config.title }}</h1>
        <p class="reg-blurb">{{ config.blurb }}</p>
      </div>
      <div class="reg-actions">
        <button v-if="canImport" type="button" class="reg-btn" data-testid="registry-import" @click="openImport">Import CSV</button>
        <button v-if="canEdit" type="button" class="reg-btn reg-btn--primary" data-testid="registry-add" @click="openForm(null)">Add {{ config.singular }}</button>
      </div>
    </header>

    <div class="reg-tools" :class="{ 'stock-filters': resource === 'appliance-units' }">
      <label class="reg-search">
        <span class="reg-sr">Search {{ config.title }}</span>
        <input
          v-model="search"
          type="search"
          class="reg-input"
          :placeholder="`Search ${config.title.toLowerCase()}`"
          data-testid="registry-search"
          @input="onSearch"
        />
      </label>
      <select v-if="resource === 'appliance-units'" v-model="typeFilter" class="reg-input" aria-label="Filter by appliance" data-testid="registry-type-filter" @change="applyFilters">
        <option value="">All appliances</option>
        <option v-for="option in store.optionList('appliance-types')" :key="option.id" :value="option.id">{{ option.label }}</option>
      </select>
      <select v-if="resource === 'appliance-units'" v-model="statusFilter" class="reg-input" aria-label="Filter by status" data-testid="registry-status-filter" @change="applyFilters">
        <option value="">All statuses</option><option value="in_stock">In stock</option><option value="sold">Sold</option><option value="faulty">Faulty</option><option value="retired">Retired</option>
      </select>
      <span class="reg-count" aria-live="polite">{{ list.total }} {{ list.total === 1 ? 'record' : 'records' }}</span>
    </div>
    <div v-if="resource === 'appliance-units' && store.stockSummary" class="reg-stock-strip" data-testid="stock-summary">
      <span><b>{{ store.stockSummary.total }}</b> total</span><span><b>{{ store.stockSummary.inStock }}</b> in stock</span><span><b>{{ store.stockSummary.sold }}</b> sold</span><span><b>{{ store.stockSummary.faulty }}</b> faulty</span><span><b>{{ store.stockSummary.retired }}</b> retired</span><span><b>{{ store.stockSummary.inTransit }}</b> in transit</span><span><b>{{ store.stockSummary.inspection }}</b> awaiting inspection</span>
    </div>

    <p v-if="toast" class="reg-toast" role="status" data-testid="registry-toast">{{ toast }}</p>

    <div v-if="error" class="reg-alert" role="alert" data-testid="registry-error">
      <span>{{ error }}</span>
      <button type="button" class="reg-btn" @click="reload">Try again</button>
    </div>

    <div class="reg-table-wrap">
      <table class="reg-table">
        <thead>
          <tr>
            <th v-for="column in config.columns" :key="column.key" scope="col">{{ column.label }}</th>
            <th v-if="canEdit || resource === 'appliance-units'" scope="col"><span class="reg-sr">Actions</span></th>
          </tr>
        </thead>
        <tbody v-if="loading">
          <tr v-for="n in 5" :key="n" class="reg-skeleton-row" aria-hidden="true">
            <td v-for="column in config.columns" :key="column.key"><span class="reg-skeleton" /></td>
            <td v-if="canEdit || resource === 'appliance-units'"><span class="reg-skeleton" /></td>
          </tr>
        </tbody>
        <tbody v-else-if="list.items.length">
          <tr v-for="row in list.items" :key="row.id" :data-testid="`registry-row-${row.id}`">
            <td v-for="column in config.columns" :key="column.key" :data-label="column.label">
              <span v-if="column.badge" :class="['reg-badge', `reg-badge--${row[column.key]}`]">{{ statusText(row[column.key]) }}</span>
              <template v-else>{{ cell(column, row) }}</template>
            </td>
            <td v-if="canEdit || resource === 'appliance-units'" class="reg-actions">
              <button v-if="resource === 'appliance-units'" type="button" class="reg-btn" :data-testid="`registry-lifecycle-${row.id}`" @click="openUnit(row.id)">Details</button>
              <button v-if="canEdit"
                type="button"
                class="reg-btn"
                :aria-label="`Edit ${rowName(row)}`"
                :data-testid="`registry-edit-${row.id}`"
                @click="openForm(row)"
              >
                Edit
              </button>
            </td>
          </tr>
        </tbody>
      </table>

      <div v-if="!loading && !list.items.length && !error" class="reg-empty" data-testid="registry-empty">
        <p class="reg-empty-title">{{ search ? 'No matches' : `No ${config.title.toLowerCase()} yet` }}</p>
        <p class="reg-empty-note">{{ search ? 'Try a different search.' : `Add the first ${config.singular} to get started.` }}</p>
        <button v-if="canEdit && !search" type="button" class="reg-btn reg-btn--primary" @click="openForm(null)">Add {{ config.singular }}</button>
      </div>
    </div>

    <nav v-if="pageCount > 1" class="reg-pager" aria-label="Pages">
      <button type="button" class="reg-btn" :disabled="page <= 1" @click="goTo(page - 1)">Previous</button>
      <span>Page {{ page }} of {{ pageCount }}</span>
      <button type="button" class="reg-btn" :disabled="page >= pageCount" @click="goTo(page + 1)">Next</button>
    </nav>

    <div v-if="formOpen" class="reg-overlay" @click.self="closeForm" @keydown.esc="closeForm">
      <form
        class="reg-dialog"
        role="dialog"
        aria-modal="true"
        :aria-labelledby="'reg-dialog-title'"
        data-testid="registry-form"
        novalidate
        @submit.prevent="submit"
      >
        <h2 id="reg-dialog-title" class="reg-dialog-title">{{ editingId ? `Edit ${config.singular}` : `Add ${config.singular}` }}</h2>

        <SerialScanner v-if="resource === 'appliance-units'" testid="intake" @scan="(code) => (form.serialNumber = code)" />

        <div v-for="field in config.fields" :key="field.key" class="reg-field">
          <label :for="`field-${field.key}`" class="reg-label">
            {{ field.label }}<span v-if="field.required" class="reg-req" aria-hidden="true"> *</span>
          </label>
          <input
            v-if="field.key === 'status' && statusLocked"
            :id="`field-${field.key}`"
            :value="statusText(form.status)"
            class="reg-input"
            disabled
            :data-testid="`field-${field.key}`"
          />
          <select
            v-else-if="field.type === 'select'"
            :id="`field-${field.key}`"
            v-model="form[field.key]"
            class="reg-input"
            :data-testid="`field-${field.key}`"
          >
            <option value="">{{ field.required ? 'Choose…' : 'None' }}</option>
            <template v-if="field.lookup">
              <option v-for="option in store.optionList(field.lookup)" :key="option.id" :value="option.id">{{ option.label }}</option>
            </template>
            <template v-else>
              <option v-for="[value, label] in field.options" :key="value" :value="value">{{ label }}</option>
            </template>
          </select>
          <input
            v-else
            :id="`field-${field.key}`"
            v-model="form[field.key]"
            class="reg-input"
            :type="field.type === 'number' ? 'number' : field.type === 'naira' ? 'text' : field.type"
            :inputmode="field.type === 'naira' ? 'decimal' : undefined"
            :min="field.type === 'number' ? 0 : undefined"
            :required="field.required"
            :data-testid="`field-${field.key}`"
            autocomplete="off"
          />
          <p v-if="field.key === 'status' && statusLocked" class="reg-help">Locked. It changes through the sale, transfer or inspection.</p>
          <p v-else-if="field.help" class="reg-help">{{ field.help }}</p>
        </div>

        <div v-if="resource === 'appliance-types'" class="reg-field">
          <label class="reg-label" for="inline-category">New category name</label>
          <input id="inline-category" v-model.trim="categoryName" class="reg-input" maxlength="80" data-testid="inline-category-name" />
          <button type="button" class="reg-btn" :disabled="saving || categoryName.length < 2" data-testid="inline-category-add" @click="addCategory">Add and select category</button>
        </div>
        <ul v-if="problems.length" class="reg-problems" role="alert" data-testid="registry-form-problems">
          <li v-for="problem in problems" :key="problem">{{ problem }}</li>
        </ul>

        <div class="reg-dialog-actions">
          <button type="button" class="reg-btn" @click="closeForm">Cancel</button>
          <button type="submit" class="reg-btn reg-btn--primary" :disabled="saving" data-testid="registry-save">
            {{ saving ? 'Saving…' : 'Save' }}
          </button>
        </div>
      </form>
    </div>

    <div v-if="unitOpen" class="reg-overlay" @click.self="unitOpen = false" @keydown.esc="unitOpen = false">
      <section v-dialog-focus tabindex="-1" class="reg-dialog" role="dialog" aria-modal="true" aria-labelledby="unit-lifecycle-title" data-testid="unit-lifecycle">
        <h2 id="unit-lifecycle-title" class="reg-dialog-title">Appliance lifecycle</h2>
        <p v-if="unitError" class="reg-problems" role="alert">{{ unitError }}</p>
        <p v-else-if="!unit" class="reg-help" role="status">Loading appliance history…</p>
        <template v-else>
          <p><strong>{{ unit.serial_number }}</strong> · {{ unit.pue_appliance_types?.name }}</p>
          <dl class="unit-facts">
            <div><dt>Status</dt><dd>{{ statusText(unit.status) }}</dd></div>
            <div><dt>Stock location</dt><dd>{{ unit.station_id ?? '—' }}</dd></div>
            <div><dt>Category</dt><dd>{{ unit.pue_appliance_types?.category ?? '—' }}</dd></div>
            <div><dt>Added to inventory</dt><dd>{{ formatPueDate(unit.created_at) }}</dd></div>
            <div v-if="unit.notes"><dt>Notes</dt><dd>{{ unit.notes }}</dd></div>
          </dl>
          <h3>Inventory history</h3>
          <ul v-if="unit.pue_appliance_stock_events.length" class="unit-history">
            <li v-for="event in unit.pue_appliance_stock_events" :key="event.id">
              <strong>{{ event.from_status ? statusText(event.from_status) + ' → ' + statusText(event.to_status) : 'Added as ' + statusText(event.to_status) }}</strong>
              <small>{{ formatPueDate(event.created_at) }}<template v-if="event.from_status && (event.from_site_id !== event.to_site_id || event.from_station_id !== event.to_station_id)"> · Stock location changed</template></small>
            </li>
          </ul>
          <p v-else class="reg-help">No stock changes recorded since tracking began.</p>
          <h3>Sale history</h3>
          <ul v-if="unit.pue_appliance_sales.length" class="unit-history">
            <li v-for="sale in unit.pue_appliance_sales" :key="sale.id">
              <RouterLink :to="{ name: 'appliance-sales', query: { sale: sale.id } }" :data-testid="'unit-sale-' + sale.id">{{ sale.sale_type === 'full' ? 'Full payment sale' : 'Instalment sale' }} · {{ statusText(sale.status) }}</RouterLink>
              <small>{{ formatPueDate(sale.created_at) }} · {{ nairaFromMinor(sale.pue_appliance_payments.reduce((total, payment) => total + Number(payment.amount_minor), 0)) }} received of {{ nairaFromMinor(sale.total_minor) }}</small>
              <small>{{ sale.customers?.full_name ?? 'Customer unavailable' }}<template v-if="sale.meter_id"> · Meter {{ sale.meter_id }}</template></small>
              <small v-if="sale.contact_phone || sale.customers?.phone">{{ sale.contact_phone || sale.customers?.phone }}</small>
              <small v-if="sale.customers?.email">{{ sale.customers.email }}</small>
              <small v-if="sale.ended_at">Closed {{ formatPueDate(sale.ended_at) }}</small>
            </li>
          </ul>
          <p v-else class="reg-help">No sales recorded.</p>
          <h3>Service history</h3>
          <ul v-if="unit.pue_appliance_faults.length" class="unit-history">
            <li v-for="fault in unit.pue_appliance_faults" :key="fault.id">
              <strong>{{ fault.summary }}</strong>
              <small>{{ formatPueDate(fault.created_at) }} · {{ statusText(fault.severity) }} severity · {{ statusText(fault.status) }}</small>
              <small v-if="fault.resolution">{{ fault.resolution }}</small>
            </li>
          </ul>
          <p v-else class="reg-help">No faults recorded.</p>
        </template>
        <div class="reg-dialog-actions"><button type="button" class="reg-btn" data-testid="unit-lifecycle-close" @click="unitOpen = false">Close</button></div>
      </section>
    </div>

    <div v-if="importOpen" class="reg-overlay" @click.self="closeImport" @keydown.esc="closeImport">
      <form v-dialog-focus tabindex="-1" class="reg-dialog" role="dialog" aria-modal="true" aria-labelledby="import-title" data-testid="registry-import-form" @submit.prevent="submitImport">
        <h2 id="import-title" class="reg-dialog-title">Import {{ config.title.toLowerCase() }}</h2>
        <div class="import-step">
          <strong>1. Prepare the CSV</strong>
          <p class="reg-help">Use the template for up to 500 rows. {{ resource === 'appliance-units' ? 'appliance_type is the name in your catalogue. station_id is the Beverly station ID holding the unit; a unit without one cannot be sold. status is in_stock, faulty or retired.' : 'Any IDs entered must match existing Beverly records.' }}</p>
          <button type="button" class="reg-btn" data-testid="registry-import-template" @click="downloadTemplate">Download CSV template</button>
        </div>
        <div class="import-step reg-field">
          <label class="reg-label" for="registry-import-file">2. Choose the completed CSV</label>
          <input id="registry-import-file" type="file" accept=".csv,text/csv" class="import-file" :disabled="importSaving" data-testid="registry-import-file" @change="chooseImport" />
          <p class="reg-help" role="status">{{ importRows.length ? importRows.length + ' rows ready to import.' : 'CSV files up to 2 MB.' }}</p>
        </div>
        <ul v-if="importProblems.length" class="reg-problems" role="alert"><li v-for="problem in importProblems" :key="problem">{{ problem }}</li></ul>
        <div v-if="importResult" class="import-step" role="status" data-testid="registry-import-result">
          <strong>{{ importResult.imported }} imported, {{ importResult.skipped.length }} skipped as duplicates</strong>
          <ul class="import-skipped"><li v-for="item in importResult.skipped" :key="item.row">Row {{ item.row }} ({{ item.value }}): {{ item.reason }}.</li></ul>
        </div>
        <div class="reg-dialog-actions"><button type="button" class="reg-btn" data-testid="registry-import-cancel" :disabled="importSaving" @click="closeImport">{{ importResult ? 'Done' : 'Cancel' }}</button><button type="submit" class="reg-btn reg-btn--primary" :disabled="importSaving || !importRows.length" data-testid="registry-import-save">{{ importSaving ? 'Importing…' : 'Import records' }}</button></div>
      </form>
    </div>
  </section>
</template>

<script setup>
import SerialScanner from "./SerialScanner.vue";
/**
 * One table page for every PUE registry (sites, swap stations, bikes, batteries,
 * riders). The route's meta.resource picks the config in services/registry-config.js.
 * Data comes only from the Beverly API through the Pinia store; nothing is seeded.
 */
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { usePueRegistryStore } from "../stores/pue-registry-store.js";
import { useBatterySwapAuthStore } from "../stores/auth";
import { REGISTRY_MANAGE } from "../lib/pue-permissions.js";
import { vDialogFocus } from "../services/dialog-focus.js";
import { formatPueDate, nairaFromMinor, pueApi } from "../services/pue-api.js";
import { RESOURCES, formToBody, initialForm, validateForm } from "../services/registry-config.js";
import { importTemplate, parsePueImport } from "../services/pue-import.js";

const route = useRoute();
const store = usePueRegistryStore();
const auth = useBatterySwapAuthStore();

/** Mirrors the backend permission for each list; the server enforces it regardless. */
const canEdit = computed(() => auth.can(REGISTRY_MANAGE[resource.value] ?? "pue.registry.manage"));
const canImport = computed(() => canEdit.value && ["riders", "appliance-units"].includes(resource.value));

const resource = computed(() => String(route.meta.resource));
const config = computed(() => RESOURCES[resource.value]);
const list = computed(() => store.list(resource.value));
const loading = computed(() => Boolean(store.loading[resource.value]));
const error = computed(() => store.errors[resource.value]);

const search = ref("");
const page = ref(1);
const pageCount = computed(() => Math.max(1, Math.ceil(list.value.total / store.pageSize)));
const toast = ref("");
const typeFilter = ref("");
const statusFilter = ref("");
const importOpen = ref(false);
const unitOpen = ref(false);
const unit = ref(null);
const unitError = ref("");
let unitRequest = 0;

async function openUnit(id) {
  const request = ++unitRequest;
  unit.value = null;
  unitError.value = "";
  unitOpen.value = true;
  try {
    const result = await pueApi.getApplianceLifecycle(id);
    if (request !== unitRequest) return;
    for (const entries of [result.pue_appliance_stock_events, result.pue_appliance_sales, result.pue_appliance_faults]) {
      entries.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    }
    unit.value = result;
  } catch (failure) {
    if (request === unitRequest) unitError.value = failure.message;
  }
}

function closeImport() { if (!importSaving.value) importOpen.value = false; }

function openImport() {
  importRows.value = [];
  importProblems.value = [];
  importResult.value = null;
  importOpen.value = true;
}
const importResult = ref(null);
const importRows = ref([]);
const importProblems = ref([]);
const importSaving = ref(false);

const formOpen = ref(false);
const editingId = ref(null);
// A sold, in-transit or inspection unit's status is not editable and is not sent.
const statusLocked = computed(() => resource.value === "appliance-units" && Boolean(editingId.value) && ["sold", "in_transit", "inspection"].includes(form.status));
const form = reactive({});
const problems = ref([]);
const saving = ref(false);
const categoryName = ref("");

async function addCategory() {
  const name = categoryName.value;
  const key = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!/^[a-z][a-z0-9-]{1,39}$/.test(key)) {
    problems.value = ["Use a category name that starts with a letter and produces a key of 2 to 40 characters."];
    return;
  }
  saving.value = true;
  problems.value = [];
  try {
    await store.save("appliance-categories", { name, key });
    form.category = key;
    categoryName.value = "";
  } catch (failure) {
    problems.value = [failure.message];
  } finally {
    saving.value = false;
  }
}

let searchTimer = null;
let toastTimer = null;

function reload() {
  return store.load(resource.value, { page: page.value, q: search.value, typeId: typeFilter.value, status: statusFilter.value });
}
function applyFilters() { page.value = 1; reload(); }
function onSearch() {
  clearTimeout(searchTimer);
  // 300 ms debounce per the table standard.
  searchTimer = setTimeout(() => { page.value = 1; reload(); }, 300);
}

async function chooseImport(event) {
  importProblems.value = [];
  importResult.value = null;
  try { importRows.value = await parsePueImport(event.target.files?.[0], resource.value, { types: store.options["appliance-types"] ?? [] }); }
  catch (failure) { importRows.value = []; importProblems.value = [failure.message]; }
}
function downloadTemplate() {
  const blob = new Blob([importTemplate(resource.value)], { type: "text/csv;charset=utf-8" });
  const link = document.createElement("a"); link.href = URL.createObjectURL(blob); link.download = `${resource.value}-import-template.csv`; link.click(); URL.revokeObjectURL(link.href);
}
async function submitImport() {
  importSaving.value = true; importProblems.value = [];
  try {
    const result = await store.importRows(resource.value, importRows.value);
    importRows.value = [];
    // Stay open when rows were skipped, so the reasons can be read.
    if (result.skipped?.length) importResult.value = result;
    else { importOpen.value = false; flash(`${result.imported} records imported.`); }
    await reload();
  }
  catch (failure) { importProblems.value = [failure.message]; }
  finally { importSaving.value = false; }
}
function goTo(next) {
  page.value = next;
  reload();
}

function statusText(value) {
  return value ? String(value).replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) : "—";
}
function cell(column, row) {
  const value = row[column.key];
  if (column.lookup) return store.labelFor(column.lookup, value);
  if (column.map) return column.map[value] ?? "—";
  if (column.money) return nairaFromMinor(value);
  return value === null || value === undefined || value === "" ? "—" : value;
}
function rowName(row) {
  return row.name ?? row.serial_number ?? row.battery_number ?? row.full_name ?? "record";
}

function lookupsNeeded() {
  return [...new Set(config.value.columns.concat(config.value.fields).map((item) => item.lookup).filter(Boolean))];
}

async function openForm(row) {
  categoryName.value = "";
  editingId.value = row ? row.id : null;
  for (const key of Object.keys(form)) delete form[key];
  Object.assign(form, initialForm(config.value, row));
  problems.value = [];
  formOpen.value = true;
  await nextTick();
  document.getElementById(`field-${config.value.fields[0].key}`)?.focus();
}
function closeForm() {
  formOpen.value = false;
}

function flash(message) {
  toast.value = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.value = ""; }, 4000);
}

async function submit() {
  problems.value = validateForm(config.value, form);
  if (problems.value.length) return;
  saving.value = true;
  try {
    const body = formToBody(config.value, form, { editing: Boolean(editingId.value) });
    if (statusLocked.value) delete body.status;
    await store.save(resource.value, body, editingId.value);
    closeForm();
    flash(`${config.value.singular[0].toUpperCase()}${config.value.singular.slice(1)} saved.`);
    await reload();
  } catch (failure) {
    // The server's reason, e.g. a duplicate serial number. Nothing is saved.
    problems.value = [failure.message];
  } finally {
    saving.value = false;
  }
}

watch(
  resource,
  async () => {
    search.value = "";
    typeFilter.value = ""; statusFilter.value = ""; importOpen.value = false;
    page.value = 1;
    formOpen.value = false;
    await Promise.all([reload(), ...lookupsNeeded().map((name) => store.loadOptions(name)), ...(resource.value === "appliance-units" ? [store.loadStockSummary()] : [])]);
  },
  { immediate: true }
);

onBeforeUnmount(() => { clearTimeout(searchTimer); clearTimeout(toastTimer); });
</script>

<style scoped>
.import-step { padding-block: 12px; border-bottom: 1px solid var(--acob-line); }
.import-step .reg-help { margin-block: 6px; }
.import-skipped { max-height: 180px; overflow-y: auto; margin: 8px 0 0; padding-left: 18px; font-size: 13px; }
.import-file { width: 100%; color: inherit; min-height: 44px; }
.import-file::file-selector-button { font: inherit; color: inherit; background: var(--acob-menu-bg); border: 1px solid var(--acob-line); border-radius: var(--acob-radius-md); min-height: 44px; margin-inline-end: 8px; padding-inline: 12px; cursor: pointer; }
.unit-facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 150px), 1fr)); gap: 12px; }
.unit-facts dd { margin: 4px 0 0; overflow-wrap: anywhere; }
.unit-history { list-style: none; padding: 0; }
.unit-history li { display: grid; gap: 4px; padding-block: 10px; border-bottom: 1px solid var(--acob-line); }
.unit-history small { font-size: 0.875rem; }

.stock-filters { display: grid; grid-template-columns: minmax(0, 2fr) repeat(2, minmax(0, 1fr)); }
.stock-filters .reg-search { width: 100%; max-width: none; min-width: 0; }
.stock-filters .reg-count { grid-column: 1 / -1; }
@media (max-width: 640px) {
  .stock-filters { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .stock-filters .reg-search { grid-column: 1 / -1; }
}
.reg-stock-strip { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 130px), 1fr)); gap: 10px; margin-bottom: 14px; }
.reg-stock-strip span { padding: 12px 14px; border: 1px solid var(--acob-line); border-radius: var(--acob-radius-md); background: var(--acob-surface); color: var(--acob-muted); font-size: 13px; font-weight: 600; }
.reg-stock-strip b { display: block; margin-bottom: 2px; color: var(--acob-text); font-size: 24px; font-variant-numeric: tabular-nums; }
@media (max-width: 640px) { .reg-stock-strip { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
</style>
