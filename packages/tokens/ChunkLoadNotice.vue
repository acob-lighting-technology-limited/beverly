<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { CHUNK_LOAD_FAILED_EVENT, retryChunkLoad } from './chunk-recovery.js';

const props = withDefaults(defineProps<{ base?: string }>(), { base: '/' });
const failedHref = ref('');

function show(event: Event) {
  failedHref.value = (event as CustomEvent<{ href: string }>).detail.href;
}

onMounted(() => window.addEventListener(CHUNK_LOAD_FAILED_EVENT, show));
onBeforeUnmount(() => window.removeEventListener(CHUNK_LOAD_FAILED_EVENT, show));
</script>

<template>
  <div v-if="failedHref" class="bw-chunk-notice" role="alert" data-testid="chunk-load-notice">
    <span>This page could not load. Check your connection, then refresh.</span>
    <button
      type="button"
      class="bw-btn small primary"
      data-testid="btn-chunk-load-refresh"
      @click="retryChunkLoad(failedHref, props.base)"
    >Refresh</button>
  </div>
</template>

<style scoped>
/* Above BeverlyLoader (9999): a failed first load leaves that loader on screen. */
.bw-chunk-notice {
  position: fixed;
  top: var(--s-4);
  left: 50%;
  z-index: 10000;
  display: flex;
  align-items: center;
  gap: var(--s-3);
  width: max-content;
  max-width: min(440px, calc(100vw - 32px));
  padding: var(--s-3) var(--s-4);
  color: var(--text);
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--r-lg, 12px);
  font-size: var(--t-sm);
  transform: translateX(-50%);
}
.bw-chunk-notice span { flex: 1; }
</style>
