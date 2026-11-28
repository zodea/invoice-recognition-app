<script setup lang="ts" generic="T extends OptionValue">
import { Group } from '@vuetify/v0'
import type { VNode } from 'vue'
import type { OptionValue, UiOption } from './options'

const props = defineProps<{ label: string, options: readonly UiOption<T>[], disabled?: boolean }>()
const selected = defineModel<T[]>({ default: () => [] })
defineSlots<{ option?(props: { option: UiOption<T>, selected: boolean }): VNode[] }>()
function update(values: unknown) {
  if (!Array.isArray(values)) return
  const next = values.filter((value): value is T => props.options.some(o => o.value === value))
  if (next.length !== selected.value.length || next.some((value, i) => value !== selected.value[i])) {
    selected.value = next
  }
}
</script>

<template>
  <Group.Root :model-value="selected" :disabled="disabled" @update:model-value="update">
    <fieldset class="flex flex-wrap gap-1 border-0 p-0">
      <legend class="sr-only">{{ label }}</legend>
      <Group.Item v-for="o in options" :key="o.value" v-slot="{ attrs, isSelected, isDisabled }"
        :value="o.value" :disabled="o.disabled">
        <button type="button" class="ui-btn-sm data-[selected]:border-brand data-[selected]:text-brand"
          v-bind="attrs" :disabled="isDisabled">
          <slot name="option" :option="o" :selected="isSelected">{{ o.label }}</slot>
        </button>
      </Group.Item>
    </fieldset>
  </Group.Root>
</template>
