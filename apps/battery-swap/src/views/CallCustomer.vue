<template>
  <div v-if="numbers.length && access !== 'loading'" class="call-customer" data-testid="call-customer">
    <template v-if="access === 'granted'">
      <a
        v-for="(item, index) in numbers"
        :key="item.number"
        :href="item.href"
        target="beverly-call"
        class="reg-btn"
        :class="{ 'reg-btn--primary': index === 0 }"
        :data-testid="'call-customer-' + index"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3 19.5 19.5 0 0 1-6-6 19.8 19.8 0 0 1-3.1-8.7A2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z" /></svg>
        Call {{ item.number }}
      </a>
    </template>
    <p v-else class="reg-help">{{ access === 'denied' ? 'Calling needs Beverly Call access. Ask a super admin to grant it.' : 'Beverly Call access could not be checked. Reopen this record to try again.' }}</p>
  </div>
</template>

<script setup>
/** Call buttons for a customer record. They open Beverly Call, where the agent places the call. */
import { computed, onMounted, ref } from "vue";
import { staffPortalDestinations } from "../../../../src/services/staff-portal-destinations.mjs";
import { beverlyCallDialHref, dialableNumber } from "../services/beverly-call-link.js";
import { pueApi } from "../services/pue-api.js";

const props = defineProps({
  name: { type: String, default: "" },
  phones: { type: Array, required: true },
});
const access = ref("loading");
const base = ref(null);

const numbers = computed(() => [...new Set(props.phones.map(dialableNumber).filter(Boolean))]
  .map((number) => ({ number, href: beverlyCallDialHref(base.value, number, props.name) })));

onMounted(async () => {
  try {
    const call = staffPortalDestinations("pue", await pueApi.getStaffPortalAccess(), import.meta.env)
      .find(({ key }) => key === "call");
    base.value = call?.href ?? null;
    access.value = call ? "granted" : "denied";
  } catch {
    access.value = "unknown";
  }
});
</script>

<style scoped>
.call-customer { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.call-customer a { display: inline-flex; align-items: center; gap: 8px; min-height: 44px; text-decoration: none; }
.call-customer svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
</style>
