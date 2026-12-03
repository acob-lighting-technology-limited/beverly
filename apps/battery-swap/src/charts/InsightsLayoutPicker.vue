<template>
  <label class="insight-layout-control">
    <span>{{ label }}</span>
    <select class="reg-input" :value="modelValue" :data-testid="`insights-layout-${workspace}`" @change="$emit('update:modelValue', $event.target.value)">
      <option v-for="layout in INSIGHTS_LAYOUTS" :key="layout.id" :value="layout.id">{{ layout.label }}</option>
    </select>
  </label>
</template>

<script setup>
import { INSIGHTS_LAYOUTS } from "../lib/insights-layout.js";

defineProps({
  modelValue: { type: String, required: true },
  label: { type: String, required: true },
  workspace: { type: String, required: true },
});
defineEmits(["update:modelValue"]);
</script>

<style scoped>
.insight-layout-control { display: grid; grid-template-columns: minmax(0, 1fr) minmax(125px, 1fr); align-items: center; gap: 12px; font-size: 14px; }
.insight-layout-control select { min-height: 44px; width: 100%; }
</style>
