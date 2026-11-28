<script setup lang="ts">
import { Dialog } from '@vuetify/v0'
import { computed } from 'vue'
import type { VNode } from 'vue'

defineOptions({ inheritAttrs: false })
const props = withDefaults(defineProps<{
  title: string, description?: string, width?: string, role?: 'dialog' | 'alertdialog', showClose?: boolean
}>(), { role: 'dialog', width: 'min(440px,94vw)' })
const dialogAttrs = computed(() => ({ role: props.role }))
const open = defineModel<boolean>('open', { required: true })
defineSlots<{ default(): VNode[] }>()
</script>

<template>
  <Dialog.Root v-model="open">
    <Dialog.Content v-bind="{ ...$attrs, ...dialogAttrs }" :style="{ width }" class="ui-panel m-auto max-h-[90dvh] overflow-auto p-6 text-ink backdrop:bg-slate-900/40">
      <header class="mb-3 flex items-center gap-2">
        <Dialog.Title as="h2" class="text-lg font-semibold">{{ title }}</Dialog.Title>
        <Dialog.Close v-if="showClose" class="ui-btn ml-auto">关闭</Dialog.Close>
      </header>
      <Dialog.Description v-if="description" class="mb-5 whitespace-pre-line break-words text-sm">{{ description }}</Dialog.Description>
      <slot />
    </Dialog.Content>
  </Dialog.Root>
</template>
