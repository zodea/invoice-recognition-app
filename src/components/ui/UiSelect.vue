<script setup lang="ts" generic="T extends OptionValue">
import { Select } from '@vuetify/v0'
import { computed, useId } from 'vue'
import type { VNode } from 'vue'
import type { OptionValue, UiOption } from './options'

const props = defineProps<{ label: string, options: readonly UiOption<T>[], placeholder?: string, name?: string, disabled?: boolean }>()
const model = defineModel<T>()
defineSlots<{ option?(props: { option: UiOption<T> }): VNode[] }>()
const id = useId()
const selected = computed(() => props.options.find(o => o.value === model.value))
function choose(value: unknown) {
  model.value = props.options.find(o => o.value === value)?.value
}
</script>

<template>
  <Select.Root :model-value="model" :disabled="disabled" :name="name" @update:model-value="choose">
    <Select.Activator :label="label" class="ui-input flex items-center justify-between gap-2 text-left">
      <span class="truncate">{{ selected?.label ?? placeholder ?? '请选择' }}</span>
      <span aria-hidden="true">▾</span>
    </Select.Activator>
    <Select.Content eager class="ui-popover max-h-64 overflow-auto !p-1">
      <Select.Item v-for="o in options" :id="id + '-' + typeof o.value + '-' + o.value" :key="o.value"
        :value="o.value" :disabled="o.disabled"
        class="cursor-default rounded px-2 py-1 data-[highlighted]:bg-brand-soft data-[selected]:text-brand data-[disabled]:opacity-50">
        <slot name="option" :option="o">{{ o.label }}</slot>
      </Select.Item>
    </Select.Content>
  </Select.Root>
</template>
