<script setup lang="ts" generic="T extends OptionValue">
import { ClientComboboxAdapter, Combobox } from '@vuetify/v0'
import { computed, useId } from 'vue'
import type { InputHTMLAttributes, VNode } from 'vue'
import type { OptionValue, UiOption } from './options'

const props = defineProps<{
  label: string, options: readonly UiOption<T>[], placeholder?: string, name?: string,
  disabled?: boolean, allowCustom?: boolean, multiline?: boolean
}>()
const emit = defineEmits<{ custom: [value: string] }>()
const model = defineModel<T>()
defineSlots<{ option?(props: { option: UiOption<T> }): VNode[], empty?(): VNode[] }>()
const id = useId()
const labels = computed(() => new Map<OptionValue, string>(props.options.map(o => [o.value, o.label])))
// A historical selection may outlive its directory entry. Register it before opening so
// its label stays visible when the user selects existing text for replacement.
const options = computed<readonly UiOption<T>[]>(() => {
  const value = model.value
  if (value === undefined || value === '' || labels.value.has(value)) return props.options
  return [{ value, label: String(value) }, ...props.options]
})
function display(value: unknown) {
  return typeof value === 'string' || typeof value === 'number' ? labels.value.get(value) ?? String(value) : ''
}
const adapter = new ClientComboboxAdapter({ filter: (query, value) => display(value).toLocaleLowerCase().includes(query.toLocaleLowerCase()) })
function choose(value: unknown) {
  const option = options.value.find(o => o.value === value)
  if (option) model.value = option.value
  else if (props.allowCustom && typeof value === 'string') emit('custom', value)
  else model.value = undefined
}
function nativeAttrs(open: () => void) {
  return { 'aria-label': props.label, onFocus: open, ...(props.multiline ? { rows: 1 } : {}) } satisfies InputHTMLAttributes
}
function clearEmpty(event: FocusEvent | KeyboardEvent) {
  if (!props.allowCustom || (event instanceof KeyboardEvent && event.isComposing)) return
  const field = event.target
  if ((field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && !field.value.trim()) emit('custom', '')
}
</script>

<template>
  <div class="min-w-0" @focusout.capture="clearEmpty" @keydown.enter.capture="clearEmpty">
    <Combobox.Root v-slot="{ open }" :model-value="model" :disabled="disabled" :name="name"
      :display-value="display" :adapter="adapter" :strict="!allowCustom" @update:model-value="choose">
      <Combobox.Activator class="flex items-center">
        <Combobox.Control :as="multiline ? 'textarea' : 'input'" open-on="input" v-bind="nativeAttrs(open)"
          :placeholder="placeholder" class="ui-input w-full" :class="{ 'growing-field': multiline }" />
      </Combobox.Activator>
      <Combobox.Content eager class="ui-popover max-h-64 overflow-auto !p-1">
        <Combobox.Item v-for="o in options" :key="o.value" :id="id + '-' + typeof o.value + '-' + o.value"
          :value="o.value" :disabled="o.disabled"
          class="cursor-default rounded px-2 py-1 data-[highlighted]:bg-brand-soft data-[selected]:text-brand data-[disabled]:opacity-50">
          <slot name="option" :option="o">{{ o.label }}</slot>
        </Combobox.Item>
        <Combobox.Empty class="px-2 py-1 text-ink-soft"><slot name="empty">{{ allowCustom ? '回车使用输入内容' : '无匹配项' }}</slot></Combobox.Empty>
      </Combobox.Content>
    </Combobox.Root>
  </div>
</template>
