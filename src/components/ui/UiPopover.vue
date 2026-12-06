<script setup lang="ts">
import { Popover } from '@vuetify/v0'
import { computed } from 'vue'
import type { ButtonHTMLAttributes, VNode } from 'vue'

defineOptions({ inheritAttrs: false })
const props = defineProps<{ label: string, position?: string, disabled?: boolean }>()
const triggerAttrs = computed(() => ({ disabled: props.disabled, 'aria-label': props.label } satisfies ButtonHTMLAttributes))
const open = defineModel<boolean>('open', { default: false })
defineSlots<{ trigger?(props: { open: boolean }): VNode[], default(): VNode[] }>()
</script>

<template>
  <Popover.Root v-model="open" :position-area="position ?? 'bottom span-right'">
    <Popover.Activator v-bind="triggerAttrs" class="ui-btn">
      <slot name="trigger" :open="open">{{ label }}</slot>
    </Popover.Activator>
    <Popover.Content v-bind="$attrs" class="ui-popover"><slot v-if="open" /></Popover.Content>
  </Popover.Root>
</template>
