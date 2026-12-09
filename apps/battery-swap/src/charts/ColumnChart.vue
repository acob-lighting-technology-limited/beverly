<template>
  <figure class="cc" :aria-label="summary">
    <section v-for="s in series" :key="s.label" class="cc-block" :data-testid="`column-chart-${s.label.toLowerCase()}`">
      <header class="cc-head"><strong>{{ s.label }}</strong><span>{{ total(s) }}</span></header>
      <div class="cc-cols" role="img" :aria-label="`${s.label} per day`">
        <div v-for="(v, i) in s.values" :key="i" class="cc-col" :title="`${labels[i]}: ${format(s, v)}`">
          <span class="cc-val">{{ v ? short(s, v) : '' }}</span>
          <span class="cc-track"><i class="cc-bar" :style="{ height: heightOf(s, v) }" /></span>
          <span class="cc-lab">{{ showLabel(i) ? dayLabel(labels[i]) : '' }}</span>
        </div>
      </div>
    </section>
  </figure>
</template>

<script setup>
/**
 * Beverly Call's column chart: one plain column per day, the value written above it, a soft fill with a
 * solid base. Each series has its own scale, so a day with nothing is a true zero.
 * series: [{ label, values, format?(v), short?(v) }]
 */
import { computed } from "vue";

const props = defineProps({
  labels: { type: Array, required: true },
  series: { type: Array, required: true }
});

const TRACK = 96;
const max = (s) => Math.max(1, ...s.values);
const heightOf = (s, v) => `${Math.max(v > 0 ? 3 : 0, (v / max(s)) * TRACK)}px`;
const format = (s, v) => (s.format ? s.format(v) : String(v));
const short = (s, v) => (s.short ? s.short(v) : String(v));
const total = (s) => `${format(s, s.values.reduce((a, b) => a + b, 0))} in total`;
const every = computed(() => Math.max(1, Math.ceil(props.labels.length / 6)));
const showLabel = (i) => i % every.value === 0 || i === props.labels.length - 1;
const dayLabel = (d) => String(d).slice(5).replace("-", "/");
const summary = computed(() => props.series.map((s) => `${s.label} per day over ${props.labels.length} days, ${total(s)}.`).join(" "));
</script>

<style scoped>
.cc { margin: 0; display: grid; gap: 14px; }
.cc-head { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 4px; font-size: 13px; }
.cc-head span { color: var(--acob-muted); font-variant-numeric: tabular-nums; }
.cc-cols { display: flex; align-items: flex-end; gap: 2px; }
.cc-col { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; align-items: center; gap: 4px; }
.cc-val { min-height: 16px; font: 700 12px/16px var(--acob-font-sans); font-variant-numeric: tabular-nums; color: var(--acob-text); white-space: nowrap; }
.cc-track { height: 96px; width: 100%; display: flex; align-items: flex-end; justify-content: center; border-bottom: 1px solid var(--acob-line); }
.cc-bar { display: block; width: min(22px, 76%); background: color-mix(in srgb, var(--gel-mid) 38%, transparent); border-radius: 4px 4px 0 0; box-shadow: inset 0 -2px 0 var(--gel-deep); transition: background .15s ease; }
.cc-col:hover .cc-bar { background: var(--gel-mid); }
.cc-lab { min-height: 16px; font: 600 12px/16px var(--acob-font-sans); color: var(--acob-muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
</style>
