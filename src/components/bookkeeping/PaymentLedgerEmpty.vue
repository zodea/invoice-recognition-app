<script setup lang="ts">
import type { VNode } from 'vue'
import AppIcon from '../AppIcon.vue'

defineProps<{ title: string, description: string, icon?: 'book' | 'upload' }>()
defineSlots<{ default?(): VNode[] }>()
</script>

<template>
  <div class="flex min-h-60 flex-col items-center justify-center gap-2 p-6 text-center">
    <AppIcon v-if="icon" :name="icon" :size="30" class="text-ink-secondary" />
    <strong class="text-sm font-semibold text-ink">{{ title }}</strong>
    <p class="m-0 max-w-lg text-xs leading-relaxed text-ink-secondary">{{ description }}</p>
    <slot />
  </div>
</template>
