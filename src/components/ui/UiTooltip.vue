<script setup lang="ts">
import { Tooltip } from '@vuetify/v0'
import { computed, useAttrs } from 'vue'
import type { ButtonHTMLAttributes, InputHTMLAttributes, VNode } from 'vue'

defineOptions({ inheritAttrs: false })
const props = defineProps<{
  label: string, text: string, disabled?: boolean, delay?: number, activator?: 'button' | 'input',
  hintDisabled?: boolean, inputmode?: InputHTMLAttributes['inputmode']
}>()
const value = defineModel<string | number>('input')
const emit = defineEmits<{ activate: [event: MouseEvent] }>()
const attrs = useAttrs()
const triggerAttrs = computed(() => ({ 'aria-label': props.label, disabled: props.disabled,
  onClick: (event: MouseEvent) => emit('activate', event) } satisfies ButtonHTMLAttributes))
const inputAttrs = computed(() => ({
  'aria-label': props.label, value: value.value ?? '', inputmode: props.inputmode, disabled: props.disabled,
  onInput(event: Event) { if (event.target instanceof HTMLInputElement) value.value = event.target.value },
} satisfies InputHTMLAttributes))
defineSlots<{ default?(): VNode[] }>()
</script>

<template>
  <Tooltip.Root :open-delay="delay ?? 300" :disabled="disabled">
    <Tooltip.Activator v-if="activator === 'input'" as="input" v-bind="{ ...attrs, ...inputAttrs }" class="ui-focus" />
    <Tooltip.Activator v-else v-bind="{ ...attrs, ...triggerAttrs }" class="ui-focus"><slot>{{ label }}</slot></Tooltip.Activator>
    <Tooltip.Content v-if="text && !hintDisabled" class="ui-popover max-w-72 break-words">{{ text }}</Tooltip.Content>
  </Tooltip.Root>
</template>
