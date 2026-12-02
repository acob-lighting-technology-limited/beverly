<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import AppShell from '../components/AppShell.vue';
import { api, redirectToPayment } from '../lib/api';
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
    term_months: number;
    pue_appliances: { serial_number: string; pue_appliance_types: { name: string } };
    pue_appliance_instalments: Instalment[];
}

const base = '/api/v1/customer/appliance-payments';
const route = useRoute();
const sales = ref<Sale[]>([]);
const saleId = ref('');
const selected = ref<string[]>([]);
const busy = ref(false);
const error = ref('');
const status = ref('');
const sale = computed(() => sales.value.find((entry) => entry.id === saleId.value));
const months = computed(() => [...(sale.value?.pue_appliance_instalments ?? [])].sort((a, b) => a.instalment_number - b.instalment_number));
const total = computed(() => months.value.filter((entry) => selected.value.includes(entry.id)).reduce((sum, entry) => sum + entry.amount_minor - entry.paid_minor, 0));

async function run(action: () => Promise<void>) {
    busy.value = true;
    error.value = '';
    try { await action(); }
    catch (failure) { error.value = failure instanceof Error ? failure.message : 'The request could not be completed.'; }
    finally { busy.value = false; }
}
async function load() {
    sales.value = (await api.get<{ sales: Sale[] }>(base)).sales;
    if (!sale.value) saleId.value = sales.value[0]?.id ?? '';
}
function checkout() {
    return run(async () => {
        const result = await api.post<{ authorizationUrl: string }>(`${base}/${saleId.value}/checkout`, { instalmentIds: selected.value });
        redirectToPayment(result.authorizationUrl);
    });
}
async function verify() {
    const result = await api.post<{ results: { status: string }[] }>(`${base}/${saleId.value}/verify`, {});
    await load();
    selected.value = [];
    status.value = result.results.some((row) => row.status === 'fulfilled' || row.status === 'already_fulfilled')
        ? 'Payment confirmed.' : 'Check the repayment schedule below for settled months. Contact support if your payment is missing.';
}
onMounted(() => run(async () => {
    if (typeof route.query.sale === 'string') saleId.value = route.query.sale;
    await load();
    if (saleId.value && saleId.value === route.query.sale) await verify();
}));
</script>

<template>
  <AppShell>
    <h1>Appliance repayments</h1>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="status" role="status">{{ status }}</p>
    <p v-if="busy" role="status">Checking appliance payments…</p>
    <p v-if="!busy && !error && !sales.length">You have no appliance instalment plans.</p>
    <template v-if="sale">
      <label for="appliance-plan">Appliance</label>
      <select id="appliance-plan" v-model="saleId" data-testid="appliance-plan" :disabled="busy" @change="selected = []; status = ''">
        <option v-for="item in sales" :key="item.id" :value="item.id">{{ item.pue_appliances.pue_appliance_types.name }} · {{ item.pue_appliances.serial_number }}</option>
      </select>
      <p>{{ sale.term_months }} months · {{ sale.status }}</p>
      <ul>
        <li v-for="month in months" :key="month.id">
          <label>
            <input v-if="sale.status === 'active' && month.status === 'scheduled'" v-model="selected" type="checkbox" :value="month.id" :disabled="busy" :data-testid="`appliance-month-${month.instalment_number}`" />
            Month {{ month.instalment_number }} · {{ month.due_on }} · {{ naira(month.amount_minor) }} · {{ month.status }}
          </label>
        </li>
      </ul>
      <button v-if="sale.status === 'active'" class="bw-btn primary" type="button" data-testid="appliance-checkout" :disabled="busy || total <= 0" @click="checkout">Pay {{ naira(total) }} with Paystack</button>
      <button class="bw-btn" type="button" data-testid="appliance-verify" :disabled="busy" @click="run(verify)">Check payment</button>
    </template>
  </AppShell>
</template>
