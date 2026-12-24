<template>
  <AppShell title="New gift campaign">
    <form class="bw-card gift-form" data-testid="gift-form" @submit.prevent="submit">
      <div v-if="error" class="bw-error-banner" role="alert" data-testid="gift-form-error">{{ error }}</div>

      <fieldset class="gift-section">
        <legend>Campaign</legend>
        <label class="bw-label" for="gift-name">Name</label>
        <input id="gift-name" v-model="form.name" class="bw-input" maxlength="120" required data-testid="gift-name" />
        <label class="bw-label" for="gift-occasion">Occasion</label>
        <input id="gift-occasion" v-model="form.occasion" class="bw-input" maxlength="120" placeholder="For example Christmas 2026" required data-testid="gift-occasion" />
        <label class="bw-label" for="gift-message">Message to customers (optional)</label>
        <textarea id="gift-message" v-model="form.messageTemplate" class="bw-textarea" rows="3" maxlength="600" data-testid="gift-message"></textarea>
        <p class="gift-help">You can use {name}, {kwh}, {meter} and {occasion}. Messages go out in English.</p>
      </fieldset>

      <fieldset class="gift-section">
        <legend>Who gets a gift</legend>
        <label class="bw-label" for="gift-audience">Audience</label>
        <select id="gift-audience" v-model="form.audienceSource" class="bw-select" data-testid="gift-audience">
          <option value="purchased_recently">Meters that bought energy recently</option>
          <option value="reporting_recently">Meters that reported readings recently</option>
          <option value="all_known_meters">Every meter we know about</option>
          <option value="manual_list">A list I paste</option>
        </select>
        <template v-if="form.audienceSource === 'purchased_recently'">
          <label class="bw-label" for="gift-pdays">Bought within the last (days)</label>
          <input id="gift-pdays" v-model.number="form.purchasedWithinDays" type="number" min="1" max="365" class="bw-input" data-testid="gift-purchased-days" />
        </template>
        <template v-if="form.audienceSource === 'reporting_recently'">
          <label class="bw-label" for="gift-rdays">Reported within the last (days)</label>
          <input id="gift-rdays" v-model.number="form.reportingWithinDays" type="number" min="1" max="365" class="bw-input" data-testid="gift-reporting-days" />
        </template>
        <template v-if="form.audienceSource === 'manual_list'">
          <label class="bw-label" for="gift-manual">Meter numbers (one per line, or comma separated)</label>
          <textarea id="gift-manual" v-model="manualText" class="bw-textarea" rows="5" data-testid="gift-manual"></textarea>
          <p class="gift-help">{{ manualIds.length }} meter(s) found in the list.</p>
        </template>

        <label class="bw-label" for="gift-scope">Stations</label>
        <select id="gift-scope" v-model="form.stationScope" class="bw-select" data-testid="gift-scope">
          <option value="all">All stations</option>
          <option value="selected">Only the stations I choose</option>
        </select>
        <div v-if="form.stationScope === 'selected'" class="gift-stations" data-testid="gift-stations">
          <input v-model="stationQuery" class="bw-input" placeholder="Search stations" aria-label="Search stations" data-testid="gift-station-search" />
          <p v-if="stationError" class="bw-error-banner" role="alert">{{ stationError }}</p>
          <p v-else-if="stationsLoading" class="gift-help">Loading stations…</p>
          <ul class="gift-station-list">
            <li v-for="s in filteredStations" :key="s.stationId">
              <label class="gift-check">
                <input type="checkbox" :value="s.stationId" v-model="form.stationIds" :data-testid="`gift-station-${s.stationId}`" />
                <span>{{ s.name || s.stationId }} <small>({{ s.stationId }})</small></span>
              </label>
            </li>
          </ul>
          <p class="gift-help">{{ form.stationIds.length }} station(s) chosen.</p>
        </div>
      </fieldset>

      <fieldset class="gift-section">
        <legend>The gift</legend>
        <label class="bw-label" for="gift-kwh">kWh per meter</label>
        <input id="gift-kwh" v-model.number="form.kwhPerMeter" type="number" min="0.01" step="0.01" class="bw-input" required data-testid="gift-kwh" />
        <label class="bw-label" for="gift-cap">Total kWh cap for the whole campaign</label>
        <input id="gift-cap" v-model.number="form.maxTotalKwh" type="number" min="0.01" step="0.01" class="bw-input" required data-testid="gift-cap" />
        <p class="gift-help">The campaign cannot be approved without a cap, and the list is checked against it.</p>
        <label class="bw-label" for="gift-funding">Who pays for it</label>
        <select id="gift-funding" v-model="form.fundingSource" class="bw-select" data-testid="gift-funding">
          <option value="beverly_marketing">Beverly marketing budget</option>
          <option value="vendor_share">Vendor share</option>
          <option value="split">Split between Beverly and vendors</option>
        </select>
        <label class="bw-label" for="gift-funding-note">Funding note (optional)</label>
        <input id="gift-funding-note" v-model="form.fundingNote" class="bw-input" maxlength="500" data-testid="gift-funding-note" />
      </fieldset>

      <fieldset class="gift-section">
        <legend>Customer notices and timing</legend>
        <label class="bw-label" for="gift-notify">Tell customers by</label>
        <select id="gift-notify" v-model="form.notifyMode" class="bw-select" data-testid="gift-notify">
          <option value="none">Nothing (the token appears on the meter)</option>
          <option value="sms">SMS</option>
          <option value="email">Email</option>
          <option value="sms_email">SMS and email</option>
        </select>
        <p class="gift-help">Only a small share of customers have a phone number on file. Vendor lists cover the rest.</p>
        <label class="bw-label" for="gift-when">Start at (optional, your local time)</label>
        <input id="gift-when" v-model="scheduledLocal" type="datetime-local" class="bw-input" data-testid="gift-when" />
        <div class="gift-row">
          <div><label class="bw-label" for="gift-batch">Meters per batch</label>
            <input id="gift-batch" v-model.number="form.batchSize" type="number" min="1" max="500" class="bw-input" data-testid="gift-batch" /></div>
          <div><label class="bw-label" for="gift-interval">Seconds between batches</label>
            <input id="gift-interval" v-model.number="form.batchIntervalSeconds" type="number" min="1" max="3600" class="bw-input" data-testid="gift-interval" /></div>
          <div><label class="bw-label" for="gift-pilot">Pilot meters</label>
            <input id="gift-pilot" v-model.number="form.pilotSize" type="number" min="1" max="10" class="bw-input" data-testid="gift-pilot" /></div>
        </div>
      </fieldset>

      <div class="gift-actions">
        <RouterLink class="bw-btn" to="/gifts">Cancel</RouterLink>
        <button type="submit" class="bw-btn bw-btn-primary" :disabled="saving" data-testid="gift-save">{{ saving ? 'Saving…' : 'Create and build dry-run' }}</button>
      </div>
    </form>
  </AppShell>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import AppShell from '../components/AppShell.vue';
import { api } from '../lib/api';
import { giftErrorMessage, useGiftStore } from '../stores/gifts';
import { localInputToIso } from '../lib/gift-format';

interface Station { stationId: string; name?: string; status?: string }

const router = useRouter();
const gifts = useGiftStore();
const saving = ref(false);
const error = ref('');
const manualText = ref('');
const scheduledLocal = ref('');
const stations = ref<Station[]>([]);
const stationsLoading = ref(false);
const stationError = ref('');
const stationQuery = ref('');

const form = reactive({
  name: '', occasion: '', messageTemplate: '',
  audienceSource: 'purchased_recently', purchasedWithinDays: 30 as number | null, reportingWithinDays: 7 as number | null,
  stationScope: 'all', stationIds: [] as string[],
  kwhPerMeter: null as number | null, maxTotalKwh: null as number | null,
  fundingSource: 'beverly_marketing', fundingNote: '', notifyMode: 'none',
  batchSize: 25, batchIntervalSeconds: 30, pilotSize: 3,
});

const manualIds = computed(() => Array.from(new Set(manualText.value.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean))));
const filteredStations = computed(() => {
  const q = stationQuery.value.trim().toLowerCase();
  return stations.value.filter((s) => s.status !== 'disabled' && (!q || s.stationId.toLowerCase().includes(q) || String(s.name ?? '').toLowerCase().includes(q))).slice(0, 200);
});

onMounted(async () => {
  stationsLoading.value = true;
  try { stations.value = (await api.get<{ stations: Station[] }>('/api/v1/gifts/stations')).stations ?? []; }
  catch (e) { stationError.value = giftErrorMessage(e); }
  finally { stationsLoading.value = false; }
});

function payload() {
  const days = form.audienceSource === 'purchased_recently' ? { purchasedWithinDays: form.purchasedWithinDays } : form.audienceSource === 'reporting_recently' ? { reportingWithinDays: form.reportingWithinDays } : {};
  return {
    name: form.name, occasion: form.occasion, messageTemplate: form.messageTemplate || null,
    audienceSource: form.audienceSource, ...days,
    stationScope: form.stationScope, stationIds: form.stationScope === 'selected' ? form.stationIds : [],
    kwhPerMeter: form.kwhPerMeter, maxTotalKwh: form.maxTotalKwh,
    fundingSource: form.fundingSource, fundingNote: form.fundingNote || null, notifyMode: form.notifyMode,
    scheduledAt: localInputToIso(scheduledLocal.value),
    batchSize: form.batchSize, batchIntervalSeconds: form.batchIntervalSeconds, pilotSize: form.pilotSize,
  };
}

async function submit() {
  error.value = '';
  if (form.audienceSource === 'manual_list' && !manualIds.value.length) { error.value = 'Paste at least one meter number.'; return; }
  saving.value = true;
  try {
    const campaign = await gifts.createCampaign(payload());
    try {
      await api.post(`/api/v1/gifts/campaigns/${campaign.id}/dry-run`, form.audienceSource === 'manual_list' ? { manualMeterIds: manualIds.value } : {});
    } catch (e) {
      // The draft exists; open it so the dry-run can be retried there.
      await router.replace({ path: `/gifts/${campaign.id}`, query: { dryRunError: giftErrorMessage(e) } });
      return;
    }
    await router.replace(`/gifts/${campaign.id}`);
  } catch (e) { error.value = giftErrorMessage(e); }
  finally { saving.value = false; }
}
</script>

<style scoped>
.gift-form { display: grid; gap: var(--s-4, 16px); max-width: 760px; padding: var(--s-4, 16px); }
.gift-section { border: 1px solid var(--border, #e2e8f0); border-radius: 10px; padding: var(--s-3, 12px) var(--s-4, 16px); display: grid; gap: 6px; }
.gift-section legend { font-weight: 700; padding: 0 6px; font-size: var(--t-sm, 14px); }
.gift-help { color: var(--text-muted, #64748b); font-size: var(--t-xs, 12px); margin: 0; }
.gift-row { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: var(--s-3, 12px); }
.gift-actions { display: flex; justify-content: flex-end; gap: var(--s-2, 8px); }
.gift-stations { display: grid; gap: 6px; }
.gift-station-list { list-style: none; margin: 0; padding: 0; max-height: 220px; overflow: auto; border: 1px solid var(--border, #e2e8f0); border-radius: 8px; }
.gift-station-list li { padding: 4px 10px; }
.gift-check { display: flex; align-items: center; gap: 8px; font-size: var(--t-sm, 14px); }
.gift-check small { color: var(--text-muted, #64748b); font-size: var(--t-xs, 12px); }
</style>
