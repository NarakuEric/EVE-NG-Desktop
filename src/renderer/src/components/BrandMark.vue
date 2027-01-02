<script setup lang="ts">
withDefaults(defineProps<{ size?: number }>(), { size: 32 })
</script>

<template>
  <svg
    class="brand-mark"
    :width="size"
    :height="size"
    viewBox="0 0 32 32"
    fill="none"
    aria-hidden="true"
  >
    <rect x="1" y="1" width="30" height="30" rx="8" fill="#ffffff" stroke="#dbe5f3" stroke-width="0.8" />
    <rect x="5" y="7.5" width="22" height="17" rx="4" stroke="#2563eb" stroke-width="2.2" />
    <path d="M5.6 11.6h20.8" stroke="#2563eb" stroke-width="2.2" />
    <path
      d="m9.8 14.6 3.4 2.8-3.4 2.8"
      stroke="#2563eb"
      stroke-width="2.2"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <path d="M15.8 20.4h5.2" stroke="#60a5fa" stroke-width="2.2" stroke-linecap="round" />
  </svg>
</template>

<style scoped>
.brand-mark {
  display: block;
  flex: none;
}
</style>
