<script setup lang="ts">
withDefaults(defineProps<{variant?:'table'|'split'|'stream'}>(),{variant:'stream'})
</script>
<template>
  <div class="skeleton" role="status" aria-label="正在加载工作台" :class="'skeleton-'+variant">
    <div aria-hidden="true" class="skeleton-tools"></div>
    <div aria-hidden="true" class="skeleton-content"><div v-for="n in 7" :key="n"></div></div>
  </div>
</template>
<style scoped>
.skeleton {padding:18px;width:100%;min-height:min(560px,75vh)}
.skeleton-tools,.skeleton-content div {border-radius:5px;background:#eaedf1}
.skeleton-tools {height:48px;width:64%;margin-bottom:18px}
.skeleton-content {display:grid;gap:12px}
.skeleton-content div {height:38px}
.skeleton-split .skeleton-content {grid-template-columns:1fr 1fr}
.skeleton-table .skeleton-content {gap:3px}
@media (prefers-reduced-motion:no-preference){.skeleton-tools,.skeleton-content div{animation:skeleton-pulse 1.5s ease-in-out infinite alternate}@keyframes skeleton-pulse{to{opacity:.58}}}
</style>
