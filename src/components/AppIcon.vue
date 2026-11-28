<script setup lang="ts">
withDefaults(defineProps<{name?:string;size?:number|string}>(),{name:'invoice',size:20});
const paths:Record<string,string[]> = {
  trash: ['M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15', 'M10 10v7M14 10v7'],
  book: ['M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20', 'M9 7h6M9 11h4'],
  invoice: ['M6 3h12v18l-3-2-3 2-3-2-3 2V3Z', 'M9 7h6M9 11h6M9 15h3'],
  ledger: ['M4 4h16v16H4z', 'M4 9h16M9 9v11M14 9v11M4 14h16'],
  building: ['M4 21V5h10v16M14 10h6v11M2 21h20', 'M7 8h4M7 12h4M7 16h4M17 13v2M17 17v2'],
  payment: ['M3 6h18v14H3z', 'M3 10h18M6 16h4M7 3h10'],
  delivery: ['M3 5h11v13H3zM14 10h4l3 4v4h-7', 'M6 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4M18 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4'],
  supplier: ['M3 21V10l6 3V7l6 3V3h6v18H3Z', 'M6 17h2M11 17h2M17 14h1M17 17h1'],
  chart: ['M4 3v18h17', 'M8 17v-5M13 17V6M18 17V9'],
  settings: ['M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8', 'M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2'],
  plus: ['M12 5v14M5 12h14'],
  upload: ['M12 16V3M7 8l5-5 5 5', 'M4 15v6h16v-6'],
  folder: ['M3 6h7l2 3h9v11H3V6Z'],
  check: ['M5 12l4 4L19 6'],
  alert: ['M12 3 2 21h20L12 3Z', 'M12 9v5M12 17v1'],
  edit: ['m15 4 5 5M4 20l5-1L21 7l-5-5L4 14v6Z'],
  close: ['m6 6 12 12M6 18 18 6'],
  link: ['m10 14 4-4M8 16l-1 1a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0M16 8l1-1a4 4 0 0 1 6 6l-5 5a4 4 0 0 1-6 0'],
  pin: ['M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z', 'M12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z'],
  sidebar: ['M3 3h18v18H3z', 'M9 3v18'],
  paperclip: ['m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48'],
  scan: ['M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2', 'M7 12h10'],
  chevronRight: ['m9 18 6-6-6-6'],
};
</script>
<template>
  <svg class="app-icon" :width="size" :height="size" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path v-for="(d, i) in (paths[name] || paths.invoice)" :key="i" :d="d" />
  </svg>
</template>
<style scoped>
.app-icon { display: inline-block; vertical-align: middle; flex: none; }
</style>
