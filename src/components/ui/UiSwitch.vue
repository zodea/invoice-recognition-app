<script setup lang="ts">
import { Switch } from '@vuetify/v0'
import type { VNode } from 'vue'

defineProps<{ label: string, disabled?: boolean, name?: string }>()
const checked = defineModel<boolean>({ default: false })
defineSlots<{ default?(): VNode[] }>()
</script>

<template>
  <Switch.Root :model-value="checked" @update:model-value="checked = $event === true" :label="label" :disabled="disabled" :name="name"
    class="ui-focus inline-flex items-center gap-2 text-sm disabled:opacity-50">
    <Switch.Track class="inline-flex h-5 w-9 items-center rounded-full p-0.5" :class="checked ? 'bg-brand' : 'bg-ink-soft'">
      <Switch.Thumb class="block size-4 rounded-full bg-panel" :class="{ 'translate-x-4': checked }" />
    </Switch.Track>
    <slot>{{ label }}</slot>
    <Switch.HiddenInput v-if="name" />
  </Switch.Root>
</template>
