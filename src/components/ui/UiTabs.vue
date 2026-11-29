<script setup lang="ts" generic="T extends OptionValue">
import { Tabs } from '@vuetify/v0'
import type { VNode } from 'vue'
import type { UiOption, OptionValue } from './options'

const props = defineProps<{ label: string, items: readonly UiOption<T>[] }>()
const model = defineModel<T>({ required: true })
defineSlots<{ default(props: { item: UiOption<T> }): VNode[], tab?(props: { item: UiOption<T> }): VNode[] }>()
function activate(value: unknown) {
  const item = props.items.find(it => it.value === value)
  if (item) model.value = item.value
}
</script>

<template>
  <Tabs.Root :model-value="model" @update:model-value="activate">
    <Tabs.List :label="label" class="flex gap-1 border-b border-line">
      <Tabs.Item v-for="item in items" :key="item.value" :value="item.value" :disabled="item.disabled"
        class="ui-focus border-b-2 border-transparent px-3 py-2 text-sm aria-selected:border-brand aria-selected:text-brand">
        <slot name="tab" :item="item">{{ item.label }}</slot>
      </Tabs.Item>
    </Tabs.List>
    <Tabs.Panel v-for="item in items" :key="item.value" :value="item.value" class="outline-none">
      <slot :item="item" />
    </Tabs.Panel>
  </Tabs.Root>
</template>
