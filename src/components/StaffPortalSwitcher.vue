<template>
  <label v-if="destinations.length" class="staff-portal-switch">
    <span class="staff-portal-switch-label">Switch portal</span>
    <BaseSelect data-testid="staff-portal-switch" :model-value="''" @change="switchPortal" @keydown.stop>
      <option value="" selected disabled>Select a portal</option>
      <option v-for="portal in destinations" :key="portal.key" :value="portal.key">{{ portal.label }}</option>
    </BaseSelect>
  </label>
</template>

<script setup>
import { onMounted, ref } from "vue";
import BaseSelect from "./base/BaseSelect.vue";
import { staffPortalDestinations } from "../services/staff-portal-destinations.mjs";

const props = defineProps({
  current: { type: String, required: true },
  loadAccess: { type: Function, required: true },
});
const destinations = ref([]);

function switchPortal(event) {
  const select = event.currentTarget;
  const portal = destinations.value.find(({ key }) => key === select.value);
  select.value = "";
  if (portal) window.location.assign(portal.href);
}

onMounted(async () => {
  try { destinations.value = staffPortalDestinations(props.current, await props.loadAccess(), import.meta.env); }
  catch { destinations.value = []; }
});
</script>

<style scoped>
.staff-portal-switch { display: grid; gap: 5px; margin-block: 6px; padding: 7px 8px; border-top: 1px solid var(--acob-line, color-mix(in srgb, currentColor 22%, transparent)); }
.staff-portal-switch-label { font-size: 12px; font-weight: 650; }
.staff-portal-switch :deep(select) { width: 100%; min-width: 0; min-height: 44px; padding-inline: 10px; border: 1px solid var(--acob-line, color-mix(in srgb, currentColor 30%, transparent)); border-radius: 12px; color: inherit; background: var(--surface-inset, color-mix(in srgb, currentColor 7%, transparent)); font: inherit; font-size: 14px; cursor: pointer; }
.staff-portal-switch :deep(select):focus-visible { outline: 2px solid var(--acob-focus, currentColor); outline-offset: 2px; }
</style>
