<script setup lang="ts">
import { Checkbox } from '@vuetify/v0'
import type { VNode } from 'vue'

defineProps<{ label: string, disabled?: boolean, mixed?: boolean, name?: string }>()
const checked = defineModel<boolean>({ default: false })
defineSlots<{ default?(): VNode[] }>()
</script>

<template>
  <Checkbox.Root :model-value="checked" @update:model-value="checked = $event === true" :label="label" :disabled="disabled" :indeterminate="mixed" :name="name"
    class="ui-focus inline-flex items-center gap-2 text-sm disabled:opacity-50">
    <span aria-hidden="true" class="inline-flex size-4 items-center justify-center rounded border border-line-strong"
      :class="{ 'border-brand bg-brand text-white': checked || mixed }">{{ mixed ? '−' : checked ? '✓' : '' }}</span>
    <slot>{{ label }}</slot>
    <Checkbox.HiddenInput v-if="name" />
  </Checkbox.Root>
</template>
