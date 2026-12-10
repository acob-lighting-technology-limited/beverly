<script setup lang="ts">
/**
 * Checkbox station picker. `*` is the existing all-current-and-future scope.
 */
import { ref, computed, onMounted } from 'vue';
import { api } from '../lib/api';
import { stationDisplayLabel } from '@beverly/tokens/station-identity';

interface Station {
    stationId: string;
    name: string;
    remark?: string | null;
    oemId: string | null;
    oemName: string | null;
    status: 'active' | 'disabled';
}

const props = withDefaults(defineProps<{
    modelValue: string[];          // selected stationIds
    placeholder?: string;
    disabled?: boolean;
}>(), {
    placeholder: 'Search by station ID or name…',
    disabled: false,
});

const emit = defineEmits<{ (e: 'update:modelValue', v: string[]): void }>();

const all = ref<Station[]>([]);
const loading = ref(false);
const error = ref<string | null>(null);
const query = ref('');
const allStations = computed(() => props.modelValue.includes('*'));
const activeCount = computed(() => all.value.filter((s) => s.status === 'active').length);
const selected = computed(() => props.modelValue.filter((id) => id !== '*'));
function labelFor(id: string) {
    return stationDisplayLabel(all.value.find((s) => s.stationId === id)?.name || id);
}

const filtered = computed<Station[]>(() => {
    const q = query.value.trim().toLowerCase();
    return all.value
        .filter((s) => s.status === 'active')
        .filter((s) =>
            !q ||
            s.stationId.toLowerCase().includes(q) ||
            s.name.toLowerCase().includes(q) ||
            String(s.oemName ?? '').toLowerCase().includes(q),
        )
        .slice(0, 100);
});

async function load(force = false) {
    loading.value = true;
    error.value = null;
    try {
        const url = force ? '/api/v1/admin/stations?refresh=1' : '/api/v1/admin/stations';
        const res = await api.get<{ stations: Station[]; count: number }>(url);
        all.value = res.stations ?? [];
    } catch (e: any) {
        error.value = e?.message ?? 'Could not load stations.';
    } finally {
        loading.value = false;
    }
}

onMounted(() => void load());

function toggle(id: string) {
    if (props.disabled) return;
    const selected = props.modelValue.filter((value) => value !== '*');
    emit('update:modelValue', selected.includes(id) ? selected.filter((value) => value !== id) : [...selected, id]);
}

function selectShown() {
    if (props.disabled) return;
    emit('update:modelValue', [...new Set([...selected.value, ...filtered.value.map((s) => s.stationId)])]);
}

function clearAll() {
    if (!props.disabled) emit('update:modelValue', []);
}

function toggleAll() {
    if (props.disabled) return;
    emit('update:modelValue', allStations.value ? [] : ['*']);
}
</script>

<template>
  <div class="msel" :class="{ 'msel--disabled': disabled }">
    <label :class="['msel-all', allStations && 'is-on']">
      <span class="msel-all-text">
        <strong>All Stations</strong>
        <small>{{ allStations ? `All ${activeCount || ''} stations, including ones added later` : 'Includes every current and future station' }}</small>
      </span>
      <input type="checkbox" class="msel-switch" :checked="allStations" :disabled="disabled" data-testid="station-picker-all" @change="toggleAll" />
    </label>

    <template v-if="!allStations">
      <div v-if="selected.length" class="msel-chips" aria-label="Selected stations">
        <button
          v-for="id in selected"
          :key="id"
          type="button"
          class="msel-chip"
          :disabled="disabled"
          :aria-label="`Remove ${labelFor(id)}`"
          :data-testid="`station-picker-remove-${id}`"
          @click="toggle(id)"
        >{{ labelFor(id) }} <span aria-hidden="true">×</span></button>
      </div>

      <div class="msel-search">
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="9" cy="9" r="6" /><path d="M14 14l4 4" /></svg>
        <input v-model="query" class="msel-input" :placeholder="placeholder" :disabled="disabled" aria-label="Search stations" data-testid="station-picker-search" />
        <button type="button" class="msel-refresh" aria-label="Refresh station list" title="Refresh station list" :disabled="disabled || loading" data-testid="station-picker-refresh" @click="load(true)">{{ loading ? '…' : '↻' }}</button>
      </div>

      <div v-if="error" class="msel-banner" role="alert">
        {{ error }}
        <button type="button" class="msel-link" data-testid="station-picker-retry" @click="load(true)">Retry</button>
      </div>
      <p v-else-if="loading && all.length === 0" class="msel-empty">Loading stations…</p>
      <p v-else-if="filtered.length === 0" class="msel-empty">{{ query ? `No station matches "${query}".` : 'No stations available.' }}</p>
      <ul v-else class="msel-list">
        <li v-for="s in filtered" :key="`${s.oemId}:${s.stationId}`" :class="['msel-row', modelValue.includes(s.stationId) && 'is-picked']">
          <label>
            <input type="checkbox" :checked="modelValue.includes(s.stationId)" :disabled="disabled" :data-testid="`station-picker-option-${s.stationId}`" @change="toggle(s.stationId)" />
            <span class="msel-text">
              <span class="msel-id">{{ stationDisplayLabel(s.name || s.stationId) }}</span>
              <span v-if="s.oemName" class="msel-name">{{ s.oemName }}</span>
            </span>
          </label>
        </li>
      </ul>

      <div class="msel-foot">
        <span>{{ selected.length }} of {{ activeCount }} selected</span>
        <span class="msel-foot-actions">
          <button type="button" class="msel-link" :disabled="disabled || !filtered.length" data-testid="station-picker-select-shown" @click="selectShown">{{ query ? 'Select results' : 'Select all' }}</button>
          <button type="button" class="msel-link" :disabled="disabled || !selected.length" data-testid="station-picker-clear" @click="clearAll">Clear</button>
        </span>
      </div>
    </template>
  </div>
</template>

<style scoped>
.msel { display: grid; gap: 10px; min-width: 0; container-type: inline-size; }
.msel--disabled { opacity: .6; pointer-events: none; }

.msel-all { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 14px; border: 1px solid var(--border-strong); border-radius: var(--r-lg); cursor: pointer; }
.msel-all.is-on { border-color: var(--brand); background: oklch(from var(--brand) l c h / .10); }
.msel-all-text { display: grid; gap: 2px; }
.msel-all strong { font-size: var(--t-sm); color: var(--text); }
.msel-all small { font-size: var(--t-xs); color: var(--text-dim); }
.msel-switch { appearance: none; position: relative; flex-shrink: 0; width: 44px; height: 26px; margin: 0; border-radius: var(--r-full); background: var(--surface-4); cursor: pointer; transition: background var(--dur-fast) var(--ease-out); }
.msel-switch::after { content: ''; position: absolute; top: 2px; left: 2px; width: 22px; height: 22px; border-radius: 50%; background: #fff; box-shadow: var(--shadow-2); transition: transform var(--dur-fast) var(--ease-out); }
.msel-switch:checked { background: var(--brand); }
.msel-switch:checked::after { transform: translateX(18px); }

.msel-chips { display: flex; flex-wrap: wrap; gap: 6px; max-height: 84px; overflow-y: auto; }
.msel-chip { display: inline-flex; align-items: center; gap: 6px; min-height: 28px; padding: 0 10px; border: 1px solid oklch(from var(--brand) l c h / .45); border-radius: var(--r-full); background: oklch(from var(--brand) l c h / .14); color: var(--text); font: inherit; font-size: var(--t-xs); font-weight: 600; cursor: pointer; }
.msel-chip:hover { border-color: var(--danger); }

.msel-search { display: flex; align-items: center; gap: 8px; min-height: 40px; padding: 0 6px 0 12px; border: 1px solid var(--border-strong); border-radius: var(--r-lg); color: var(--text-dim); }
.msel-search:focus-within { border-color: var(--brand); box-shadow: 0 0 0 3px var(--brand-glow); }
.msel-search svg { width: 15px; height: 15px; flex-shrink: 0; }
.msel-input { flex: 1; min-width: 0; border: 0; background: transparent; color: var(--text); font: inherit; font-size: var(--t-sm); outline: none; }
.msel-refresh { width: 30px; height: 30px; border: 0; border-radius: var(--r-md); background: transparent; color: var(--text-dim); cursor: pointer; }
.msel-refresh:hover { color: var(--brand-on-surface); background: var(--surface-3); }

.msel-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 6px; max-height: 264px; overflow-y: auto; margin: 0; padding: 2px; list-style: none; }
.msel-row { border: 1px solid var(--border-strong); border-radius: var(--r-lg); transition: border-color var(--dur-fast) var(--ease-out), background var(--dur-fast) var(--ease-out); }
.msel-row:hover { border-color: var(--brand); }
.msel-row.is-picked { border-color: var(--brand); background: oklch(from var(--brand) l c h / .12); }
.msel-row label { display: flex; align-items: center; gap: 10px; height: 100%; padding: 8px 10px; cursor: pointer; }
.msel-row input { width: 17px; height: 17px; flex-shrink: 0; margin: 0; accent-color: var(--brand); }
.msel-text { display: grid; min-width: 0; }
.msel-id { font-size: var(--t-sm); font-weight: 600; color: var(--text); overflow-wrap: anywhere; }
.msel-name { font-size: var(--t-xs); color: var(--text-dim); }

.msel-empty { margin: 0; padding: var(--s-4); text-align: center; font-size: var(--t-sm); color: var(--text-dim); }
.msel-banner { display: flex; justify-content: space-between; align-items: center; gap: var(--s-2); padding: var(--s-3); border: 1px solid var(--danger); border-radius: var(--r-lg); color: var(--danger-on-surface); font-size: var(--t-xs); }
.msel-foot { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: var(--t-xs); color: var(--text-dim); }
.msel-foot-actions { display: flex; gap: 12px; }
.msel-link { border: 0; padding: 4px 0; background: transparent; color: var(--brand-on-surface); font: inherit; font-size: var(--t-xs); font-weight: 700; cursor: pointer; }
.msel-link:disabled { opacity: .45; cursor: not-allowed; }
.msel-chip:focus-visible, .msel-switch:focus-visible, .msel-refresh:focus-visible, .msel-link:focus-visible, .msel-row input:focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
</style>
