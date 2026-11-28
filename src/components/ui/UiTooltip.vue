<script setup lang="ts">
import { Tooltip } from '@vuetify/v0'
import { computed, useAttrs } from 'vue'
import type { ButtonHTMLAttributes, VNode } from 'vue'

defineOptions({ inheritAttrs: false })
const props = defineProps<{ label: string, text: string, disabled?: boolean, delay?: number }>()
const emit = defineEmits<{ activate: [event: MouseEvent] }>()
const attrs = useAttrs()
const triggerAttrs = computed(() => ({ 'aria-label': props.label, disabled: props.disabled,
  onClick: (event: MouseEvent) => emit('activate', event) } satisfies ButtonHTMLAttributes))
defineSlots<{ default?(): VNode[] }>()
</script>

<template>
  <Tooltip.Root :open-delay="delay ?? 300" :disabled="disabled">
    <Tooltip.Activator v-bind="{ ...attrs, ...triggerAttrs }" class="ui-focus"><slot>{{ label }}</slot></Tooltip.Activator>
    <Tooltip.Content class="ui-popover max-w-72 break-words">{{ text }}</Tooltip.Content>
  </Tooltip.Root>
</template>
