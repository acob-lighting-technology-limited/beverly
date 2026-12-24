<template>
  <AppShell title="Gift campaigns">
    <div class="bw-filter-bar">
      <button type="button" class="bw-btn bw-btn-sm" :disabled="gifts.loading" data-testid="gift-refresh" @click="gifts.loadCampaigns()">Refresh</button>
      <RouterLink v-if="canCreate" class="bw-btn bw-btn-primary bw-btn-sm" to="/gifts/new" data-testid="gift-new">New campaign</RouterLink>
    </div>

    <div v-if="gifts.loading && !gifts.campaigns.length" class="bw-card" aria-label="Loading campaigns">
      <div v-for="n in 4" :key="n" class="bw-skeleton" style="margin: var(--s-2)"></div>
    </div>
    <div v-else-if="gifts.error" class="bw-error-banner" role="alert">
      <span>{{ gifts.error }}</span>
      <button class="bw-btn bw-btn-sm" @click="gifts.loadCampaigns()">Try again</button>
    </div>
    <div v-else class="bw-table-wrapper">
      <table class="bw-table" data-testid="gift-table">
        <thead>
          <tr>
            <th>Campaign</th><th>Status</th><th>kWh per meter</th><th>Meters</th><th>Estimated kWh</th><th>Scheduled</th><th>Created</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="c in gifts.campaigns" :key="c.id" :data-testid="`gift-row-${c.id}`">
            <td>
              <RouterLink :to="`/gifts/${c.id}`" class="gift-link"><strong>{{ c.name }}</strong></RouterLink>
              <span class="bw-text-sm gift-sub">{{ c.occasion }}</span>
            </td>
            <td><span class="bw-badge" :class="`bw-badge-${campaignStatusTone(c.status)}`">{{ campaignStatusLabel(c.status) }}</span></td>
            <td>{{ formatKwh(c.kwh_per_meter) }}</td>
            <td>{{ (c.dry_run_summary as any)?.included ?? '—' }}</td>
            <td>{{ formatKwh(c.estimated_total_kwh) }}</td>
            <td class="bw-text-sm">{{ formatWhen(c.scheduled_at) }}</td>
            <td class="bw-text-sm">{{ formatWhen(c.created_at) }}</td>
          </tr>
          <tr v-if="!gifts.campaigns.length"><td colspan="7" class="bw-empty">No gift campaigns yet.</td></tr>
        </tbody>
      </table>
    </div>
  </AppShell>
</template>

<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { RouterLink } from 'vue-router';
import AppShell from '../components/AppShell.vue';
import { useGiftStore } from '../stores/gifts';
import { useStaffAuthStore } from '../stores/auth';
import { campaignStatusLabel, campaignStatusTone, formatKwh, formatWhen } from '../lib/gift-format';

const gifts = useGiftStore();
const auth = useStaffAuthStore();
const canCreate = computed(() => auth.hasPermission('gift.campaigns.create'));
onMounted(() => { void gifts.loadCampaigns(); });
</script>

<style scoped>
.gift-link { color: inherit; text-decoration: none; display: block; }
.gift-link:hover, .gift-link:focus-visible { text-decoration: underline; }
.gift-sub { display: block; color: var(--text-muted, #64748b); font-size: var(--t-xs, 12px); }
</style>
