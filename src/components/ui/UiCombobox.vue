<script setup lang="ts" generic="T extends OptionValue">
import { ClientComboboxAdapter, Combobox } from '@vuetify/v0'
import { computed, useId } from 'vue'
import type { InputHTMLAttributes, VNode } from 'vue'
import type { OptionValue, UiOption } from './options'

const props = defineProps<{ label: string, options: readonly UiOption<T>[], placeholder?: string, name?: string, disabled?: boolean, allowCustom?:boolean, multiline?:boolean }>()
const emit=defineEmits<{custom:[value:string]}>()
const model = defineModel<T>()
defineSlots<{ option?(props: { option: UiOption<T> }): VNode[], empty?(): VNode[] }>()
const id = useId()
const inputAttrs = computed(() => ({ 'aria-label': props.label } satisfies InputHTMLAttributes))
const labels = computed(() => new Map<OptionValue, string>(props.options.map(o => [o.value, o.label])))
function display(value: unknown) {
  return typeof value === 'string' || typeof value === 'number' ? labels.value.get(value) ?? (props.allowCustom ? String(value) : '') : ''
}
const adapter = new ClientComboboxAdapter({ filter: (query, value) => display(value).toLocaleLowerCase().includes(query.toLocaleLowerCase()) })
function choose(value: unknown) {
  const option=props.options.find(o=>o.value===value)
  if(!option && props.allowCustom && typeof value==='string') emit('custom',value)
  else model.value=option?.value
}
</script>

<template>
  <Combobox.Root :model-value="model" :disabled="disabled" :name="name"
    :display-value="display" :adapter="adapter" :strict="!allowCustom" @update:model-value="choose">
    <Combobox.Activator class="flex items-center">
      <Combobox.Control :as="multiline?'textarea':'input'" class="ui-input"  v-bind="inputAttrs" :placeholder="placeholder" />
    </Combobox.Activator>
    <Combobox.Content class="ui-popover max-h-64 overflow-auto !p-1">
      <Combobox.Item v-for="o in options" :key="o.value" :id="id + '-' + typeof o.value + '-' + o.value"
        :value="o.value" :disabled="o.disabled"
        class="cursor-default rounded px-2 py-1 data-[highlighted]:bg-brand-soft data-[selected]:text-brand data-[disabled]:opacity-50">
        <slot name="option" :option="o">{{ o.label }}</slot>
      </Combobox.Item>
      <Combobox.Empty class="px-2 py-1 text-ink-soft"><slot name="empty">无匹配项</slot></Combobox.Empty>
    </Combobox.Content>
  </Combobox.Root>
</template>
