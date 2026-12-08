<template>
  <div v-if="loading" class="reg-loading" role="status">
    <span class="reg-sr">Loading</span>
    <span v-for="n in 4" :key="n" class="reg-skeleton" aria-hidden="true" />
  </div>
  <div v-else-if="empty" class="reg-none">
    <p class="reg-none-title">{{ title }}</p>
    <p v-if="note" class="reg-none-note">{{ note }}</p>
  </div>
</template>

<script setup>
/** Loading and empty states shared by the appliance screens. */
defineProps({ loading: Boolean, empty: Boolean, title: { type: String, default: "Nothing here yet" }, note: { type: String, default: "" } });
</script>
