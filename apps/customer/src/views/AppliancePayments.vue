<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import AppShell from '../components/AppShell.vue';
import { api } from '../lib/api';
import { naira } from '../lib/format';

interface Instalment {
    id: string;
    instalment_number: number;
    due_on: string;
    amount_minor: number;
    paid_minor: number;
    status: string;
}
interface Sale {
    id: string;
    status: string;
    sale_type: "full" | "instalment";
    ended_at: string | null;
    term_months: number | null;
    pue_appliance_payments: { amount_minor: number }[];
    total_minor: number;
    deposit_minor: number;
    meter_id: string;
    pue_appliances: { serial_number: string; pue_appliance_types: { name: string } };
    pue_appliance_instalments: Instalment[];
}
interface Repayment {
    id: string;
    amount_minor: number;
    method: string;
    reference: string | null;
    created_at: string;
    paid_on: string | null;
    hasReceipt: boolean;
    receiptUrl: string | null;
    allocations: { instalment_id: string; amount_minor: number }[];
}

const base = '/api/v1/customer/appliance-payments';
const route = useRoute();
const sales = ref<Sale[]>([]);
const saleId = ref('');
const selected = ref<string[]>([]);
const busy = ref(false);
const error = ref('');
const status = ref('');
const repayments = ref<Repayment[]>([]);
const checkoutUrl = ref('');
const checkoutReference = ref('');
const filter = ref<'all' | 'unpaid' | 'overdue' | 'paid'>('all');
const sale = computed(() => sales.value.find((entry) => entry.id === saleId.value));
const months = computed(() => [...(sale.value?.pue_appliance_instalments ?? [])].sort((a, b) => a.instalment_number - b.instalment_number));
const fullBalanceSelected = ref(false);
const isFull = computed(() => sale.value?.sale_type === "full");
const fullBalance = computed(() => sale.value ? Math.max(0, Number(sale.value.total_minor) - sale.value.pue_appliance_payments.reduce((sum, row) => sum + Number(row.amount_minor), 0)) : 0);
const total = computed(() => isFull.value ? (fullBalanceSelected.value ? fullBalance.value : 0) : months.value.filter((entry) => selected.value.includes(entry.id)).reduce((sum, entry) => sum + entry.amount_minor - entry.paid_minor, 0));
const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Lagos' }).format(new Date());
const isOverdue = (month: Instalment) => month.status === 'scheduled' && month.due_on < today;
const unpaid = computed(() => months.value.filter((month) => month.status === 'scheduled'));
const overdue = computed(() => unpaid.value.filter(isOverdue));
const paidCount = computed(() => months.value.filter((month) => month.status === 'paid').length);
const remaining = (entries: Instalment[]) => entries.reduce((sum, month) => sum + month.amount_minor - month.paid_minor, 0);
const visibleMonths = computed(() => filter.value === 'all' ? months.value : filter.value === 'overdue' ? overdue.value : filter.value === 'unpaid' ? unpaid.value : months.value.filter((month) => month.status === 'paid'));

async function run(action: () => Promise<void>) {
    busy.value = true;
    error.value = '';
    try { await action(); }
    catch (failure) { error.value = failure instanceof Error ? failure.message : 'The request could not be completed.'; }
    finally { busy.value = false; }
}
async function load() {
    sales.value = (await api.get<{ sales: Sale[] }>(`${base}?history=true`)).sales;
    if (!sale.value) saleId.value = sales.value[0]?.id ?? '';
}
async function loadRepayments(id: string) {
    repayments.value = [];
    if (id) repayments.value = (await api.get<{ payments: Repayment[] }>(`${base}/${id}/repayments`)).payments;
}
function changeSale() {
    fullBalanceSelected.value = false;
    selected.value = [];
    status.value = '';
    checkoutUrl.value = '';
    checkoutReference.value = '';
    filter.value = 'all';
    return run(() => loadRepayments(saleId.value));
}
function checkout() {
    return run(async () => {
        const result = await api.post<{ authorizationUrl: string; reference: string }>(`${base}/${saleId.value}/checkout`, { instalmentIds: selected.value });
        const url = new URL(result.authorizationUrl);
        if (url.origin !== 'https://checkout.paystack.com') throw new Error('Paystack returned an invalid checkout link.');
        checkoutUrl.value = url.href;
        checkoutReference.value = result.reference;
    });
}
async function verify(id = saleId.value, reference = checkoutReference.value) {
    const result = await api.post<{ results: { status: string; reference: string; authorizationUrl?: string; instalmentIds?: string[] }[] }>(`${base}/${id}/verify`, {});
    await loadRepayments(id);
    const confirmed = result.results.some((row) => (!reference || row.reference === reference) && (row.status === 'fulfilled' || row.status === 'already_fulfilled'))
        || Boolean(reference && repayments.value.some((row) => row.method === 'paystack' && row.reference === reference));
    await load();
    if (saleId.value !== id) await loadRepayments(saleId.value);
    const failed = result.results.some((row) => row.reference === reference && row.status === 'failed');
    if (confirmed || failed) {
        selected.value = [];
        checkoutUrl.value = '';
        checkoutReference.value = '';
    }
    status.value = confirmed
        ? 'Payment confirmed.'
        : failed ? 'Paystack closed this checkout without settling the payment. You can start a new checkout.'
        : 'Payment is awaiting confirmation. If you already paid, check again before making another payment.';
    if (!confirmed && !failed && id === saleId.value) {
        const pending = result.results.find((row) => (!reference || row.reference === reference) && (row.status === 'ignored' || row.status === 'blocked'));
        if (pending?.authorizationUrl && /^https:\/\/checkout\.paystack\.com\//.test(pending.authorizationUrl)) {
            checkoutUrl.value = pending.authorizationUrl;
            checkoutReference.value = pending.reference;
            selected.value = pending.instalmentIds ?? [];
            if (isFull.value) fullBalanceSelected.value = true;
            status.value = 'Paystack has not confirmed this payment. You can reopen the existing checkout.';
        } else if (pending) {
            checkoutUrl.value = '';
            status.value = `Payment needs review. Give Beverly support reference ${pending.reference} before trying again.`;
        } else {
            status.value = 'No pending Paystack checkout was found for this plan.';
        }
    }
}
onMounted(() => run(async () => {
    const callbackSale = typeof route.query.sale === 'string' ? route.query.sale : '';
    const callbackRef = typeof route.query.reference === 'string' ? route.query.reference : '';
    if (callbackSale) saleId.value = callbackSale;
    await load();
    if (callbackSale && callbackRef) await verify(callbackSale, callbackRef);
    else await loadRepayments(saleId.value);
}));
</script>

<template>
  <AppShell>
    <div class="repayment-page">
    <h1>Appliance repayments</h1>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="status" role="status">{{ status }}</p>
    <p v-if="busy" role="status">Checking appliance payments…</p>
    <p v-if="!busy && !error && !sales.length">No appliance plans are linked to your approved meters.</p>
    <template v-if="sale">
      <label for="appliance-plan">Appliance</label>
      <select id="appliance-plan" v-model="saleId" data-testid="appliance-plan" :disabled="busy" @change="changeSale">
        <option v-for="item in sales" :key="item.id" :value="item.id">{{ item.pue_appliances.pue_appliance_types.name }} · {{ item.pue_appliances.serial_number }}</option>
      </select>
      <p>{{ isFull ? "Full payment" : sale.term_months + " months" }} · {{ ({ completed: 'Paid in full', active: 'Active', cancelled: 'Cancelled', repossessed: 'Repossessed' })[sale.status] ?? sale.status }} · Meter {{ sale.meter_id }}</p>
      <p v-if="sale.status === 'completed' && sale.ended_at">Completed {{ new Date(sale.ended_at).toLocaleDateString("en-GB", { timeZone: "Africa/Lagos" }) }}</p>
      <p v-if="sale.status === 'cancelled'">Collections are paused. Contact Beverly to ask about resuming your payments.</p>
      <p v-if="sale.status === 'repossessed'">Beverly recorded the return of this appliance. Your payment history is available below.</p>
      <dl class="repayment-grid repayment-summary" aria-label="Plan summary">
        <div class="bw-card"><dt>Contract price</dt><dd>{{ naira(sale.total_minor) }}</dd></div>
        <div class="bw-card"><dt>Initial deposit</dt><dd>{{ naira(sale.deposit_minor) }}</dd></div>
        <div class="bw-card"><dt>Outstanding</dt><dd>{{ naira(isFull ? fullBalance : remaining(unpaid)) }}</dd></div>
        <div v-if="!isFull" class="bw-card"><dt>Overdue</dt><dd>{{ naira(remaining(overdue)) }}</dd></div>
        <div v-if="!isFull" class="bw-card"><dt>Next unpaid month</dt><dd>{{ unpaid[0]?.due_on ?? '—' }}</dd></div>
        <div v-if="!isFull" class="bw-card"><dt>Plan progress</dt><dd>{{ paidCount }} of {{ months.length }} months paid</dd></div>
      </dl>
      <section aria-labelledby="schedule-heading">
      <h2 id="schedule-heading">{{ isFull ? "Full balance" : "Repayment schedule" }}</h2>
      <label v-if="isFull && sale.status === 'active'" class="month-card"><span><input v-model="fullBalanceSelected" type="checkbox" :disabled="busy || !!checkoutUrl" data-testid="appliance-full-balance" /> Pay outstanding balance</span><strong>{{ naira(fullBalance) }}</strong></label>
      <template v-if="!isFull">
      <div class="repayment-actions">
        <label for="repayment-filter">Show</label>
        <select id="repayment-filter" v-model="filter" data-testid="repayment-filter">
          <option value="all">All months</option><option value="unpaid">Unpaid</option><option value="overdue">Overdue</option><option value="paid">Paid</option>
        </select>
        <button v-if="sale.status === 'active' && unpaid.length" type="button" class="bw-btn" data-testid="repayment-select-all" :disabled="busy || !!checkoutUrl" @click="selected = unpaid.map((month) => month.id)">Select all unpaid</button>
        <button v-if="selected.length" type="button" class="bw-btn" data-testid="repayment-clear" :disabled="busy || !!checkoutUrl" @click="selected = []">Clear selection</button>
      </div>
      <p v-if="!visibleMonths.length">No months match this filter.</p>
      <ul class="repayment-grid">
        <li v-for="month in visibleMonths" :key="month.id">
          <label v-if="month.status === 'scheduled' && sale.status === 'active'" class="month-card" :class="{ selected: selected.includes(month.id) }">
            <span><input v-model="selected" type="checkbox" :value="month.id" :disabled="busy || !!checkoutUrl" :data-testid="`appliance-month-${month.instalment_number}`" /> Month {{ month.instalment_number }}</span>
            <strong>{{ naira(month.amount_minor - month.paid_minor) }}</strong>
            <span>{{ isOverdue(month) ? 'Overdue' : 'Due' }} {{ new Date(`${month.due_on}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'Africa/Lagos' }) }}</span>
          </label>
          <details v-else class="month-card" :data-testid="`appliance-month-details-${month.instalment_number}`">
            <summary>Month {{ month.instalment_number }} · {{ month.status === 'paid' ? 'Paid' : month.status }} · {{ naira(month.paid_minor) }}</summary>
            <p>Due {{ month.due_on }}</p>
            <p v-for="payment in repayments.filter((item) => item.allocations?.some((allocation) => allocation.instalment_id === month.id))" :key="payment.id">
              {{ new Date(payment.paid_on ? `${payment.paid_on}T00:00:00Z` : payment.created_at).toLocaleDateString('en-GB', { timeZone: 'Africa/Lagos' }) }} · {{ payment.method }}
              <span v-if="payment.reference"> · {{ payment.reference }}</span>
              <a v-if="payment.receiptUrl" :href="payment.receiptUrl" target="_blank" rel="noopener noreferrer" :data-testid="`repayment-receipt-${payment.id}`">View receipt</a>
              <span v-else-if="payment.hasReceipt">Receipt unavailable. Refresh to try again.</span>
            </p>
          </details>
        </li>
      </ul>
      </template>
      <div v-if="sale.status === 'active'" class="bw-card repayment-actions">
      <p aria-live="polite">{{ isFull ? "Selected total" : selected.length + " selected" }} · <strong>{{ naira(total) }}</strong></p>
      <button v-if="!checkoutUrl" class="bw-btn primary" type="button" data-testid="appliance-checkout" :disabled="busy || total <= 0" @click="checkout">Create Paystack checkout</button>
      <a v-else class="bw-btn primary" :href="checkoutUrl" data-testid="appliance-paystack-open">Open Paystack checkout</a>
      <button class="bw-btn" type="button" data-testid="appliance-verify" :disabled="busy" @click="run(() => verify())">Check payment</button>
      </div>
      </section>
      <section aria-labelledby="repayment-history-heading">
        <h2 id="repayment-history-heading">Payment history</h2>
        <p v-if="!repayments.length && !busy">No payments recorded.</p>
        <ul class="repayment-grid">
          <li v-for="payment in [...repayments].reverse()" :key="payment.id" class="month-card">
            <strong>{{ naira(payment.amount_minor) }}</strong>
            <span>{{ new Date(payment.created_at).toLocaleDateString('en-GB', { timeZone: 'Africa/Lagos' }) }} · {{ payment.method }}</span>
            <span v-if="payment.reference">Reference {{ payment.reference }}</span>
            <span v-if="payment.allocations?.length">Months {{ months.filter((month) => payment.allocations.some((entry) => entry.instalment_id === month.id)).map((month) => month.instalment_number).join(', ') }}</span>
            <a v-if="payment.receiptUrl" :href="payment.receiptUrl" target="_blank" rel="noopener noreferrer" :data-testid="`payment-history-receipt-${payment.id}`">View receipt</a>
            <span v-else-if="payment.hasReceipt">Receipt unavailable. Refresh to try again.</span>
          </li>
        </ul>
      </section>
    </template>
    </div>
  </AppShell>
</template>

<style scoped>
.repayment-page { max-width: 72rem; margin-inline: auto; }
.repayment-summary dd { margin: 0; font-weight: 700; font-variant-numeric: tabular-nums; }
.repayment-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-3); }
.repayment-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: var(--s-3); padding: 0; list-style: none; }
.month-card { display: grid; gap: var(--s-2); padding: var(--s-4); border: 1px solid var(--bw-border, currentColor); border-radius: var(--r-lg, 16px); }
.month-card.selected { outline: 2px solid currentColor; outline-offset: -2px; }
.month-card summary { cursor: pointer; }
</style>
