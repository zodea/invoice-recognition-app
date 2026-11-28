<script setup lang="ts" generic="T extends string">
import { Menu } from '@vuetify/v0'
import type { UiOption } from './options'

defineProps<{label:string; items:readonly UiOption<T>[]}>()
const emit=defineEmits<{select:[value:T]}>()
function keydown(event:KeyboardEvent) {
  if ((event.key==='Enter' || event.key===' ') && event.currentTarget instanceof HTMLElement) {
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.click()
  }
}
function action(item:UiOption<T>) {
  return {onClick:()=>{if(!item.disabled) emit('select',item.value)},onKeydown:keydown}
}
</script>
<template>
  <Menu.Root>
    <Menu.Activator v-bind="{'aria-label':label}" class="ui-btn-sm text-lg">⋯</Menu.Activator>
    <Menu.Content class="ui-popover grid gap-1 p-1" position-area="bottom span-left">
      <Menu.Item v-for="item in items" :key="item.value" as="button" :label="item.label" :disabled="item.disabled"
        v-bind="action(item)" class="ui-focus cursor-pointer rounded px-3 py-1 text-left text-sm hover:bg-brand-soft">{{item.label}}</Menu.Item>
    </Menu.Content>
  </Menu.Root>
</template>
