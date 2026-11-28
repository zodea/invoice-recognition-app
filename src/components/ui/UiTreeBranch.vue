<script setup lang="ts">
import { Treeview } from '@vuetify/v0'
import type { ButtonHTMLAttributes } from 'vue'
import type { UiTreeNode } from './options'

const props = defineProps<{ node: UiTreeNode }>()
function toggleAttrs(open: boolean): ButtonHTMLAttributes {
  return { 'aria-label': (open ? '折叠' : '展开') + props.node.label }
}
function checkAttrs(): ButtonHTMLAttributes {
  return { type: 'button', 'aria-label': props.node.label }
}
</script>

<template>
  <Treeview.Item v-slot="{ isOpen, isSelected }" :id="node.value" :value="node.value" :disabled="node.disabled" class="ui-focus list-none">
    <div class="flex items-center gap-1">
      <Treeview.Activator v-if="node.children?.length" class="ui-btn-sm" v-bind="toggleAttrs(isOpen)">
        <span aria-hidden="true">{{ isOpen ? '▾' : '▸' }}</span>
      </Treeview.Activator>
      <Treeview.Checkbox as="button" v-bind="checkAttrs()" class="ui-focus rounded px-1 py-0.5"
        :class="{ 'bg-brand-soft text-brand': isSelected }">{{ node.label }}</Treeview.Checkbox>
    </div>
    <Treeview.Content v-if="node.children?.length">
      <Treeview.Group class="pl-4">
        <UiTreeBranch v-for="child in node.children" :key="child.value" :node="child" />
      </Treeview.Group>
    </Treeview.Content>
  </Treeview.Item>
</template>
