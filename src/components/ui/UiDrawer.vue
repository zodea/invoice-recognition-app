<script setup lang="ts">
import { Dialog } from '@vuetify/v0'
import { computed } from 'vue'
import type { ButtonHTMLAttributes, VNode } from 'vue'
defineOptions({ inheritAttrs: false })
const props = defineProps<{ title: string, description?: string, closeLabel?: string }>()
const closeAttrs = computed(() => ({ 'aria-label': props.closeLabel ?? '关闭抽屉' } satisfies ButtonHTMLAttributes))
const open = defineModel<boolean>('open', { default: false })
defineSlots<{ default(): VNode[], footer?(): VNode[] }>()
</script>

<template>
  <Dialog.Root v-model="open">
    <Dialog.Content v-bind="$attrs" class="ui-drawer-right m-0 ml-auto h-full max-h-dvh w-[min(680px,96vw)] p-0 text-ink backdrop:bg-slate-900/40">
      <header class="ui-section-header">
        <Dialog.Title as="h2" class="text-lg font-semibold">{{ title }}</Dialog.Title>
        <Dialog.Close class="ui-btn" v-bind="closeAttrs">关闭</Dialog.Close>
      </header>
      <Dialog.Description v-if="description" class="px-3 pt-2 text-sm text-ink-secondary">{{ description }}</Dialog.Description>
      <div class="min-h-0 flex-1 overflow-auto p-3"><slot /></div>
      <footer v-if="$slots.footer" class="border-t border-line p-3"><slot name="footer" /></footer>
    </Dialog.Content>
  </Dialog.Root>
</template>

<style scoped>
dialog:not([open]) { display: none }
</style>
