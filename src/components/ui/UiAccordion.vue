<script setup lang="ts" generic="T extends OptionValue">
import { ExpansionPanel } from '@vuetify/v0'
import type { VNode } from 'vue'
import type { UiOption, OptionValue } from './options'

const props = defineProps<{ items: readonly UiOption<T>[] }>()
const open = defineModel<T>()
defineSlots<{ default(props: { item: UiOption<T> }): VNode[] }>()
function activate(value: unknown) {
  open.value = props.items.find(it => it.value === value)?.value
}
</script>

<template>
  <ExpansionPanel.Group :model-value="open" @update:model-value="activate">
    <ExpansionPanel.Root v-for="item in items" :key="item.value" :value="item.value" :disabled="item.disabled" class="ui-section">
      <ExpansionPanel.Header>
        <ExpansionPanel.Activator class="ui-focus w-full py-1 text-left font-semibold">{{ item.label }}</ExpansionPanel.Activator>
      </ExpansionPanel.Header>
      <ExpansionPanel.Content><slot :item="item" /></ExpansionPanel.Content>
    </ExpansionPanel.Root>
  </ExpansionPanel.Group>
</template>
