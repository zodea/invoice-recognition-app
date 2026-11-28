<script setup lang="ts">
import { Treeview } from '@vuetify/v0'
import UiTreeBranch from './UiTreeBranch.vue'
import type { UiTreeNode } from './options'

defineProps<{ nodes: readonly UiTreeNode[], label: string }>()
const selected = defineModel<string[]>({ default: () => [] })
function choose(value: unknown) {
  if (Array.isArray(value) && value.every((v): v is string => typeof v === 'string')) selected.value = value
}
</script>

<template>
  <Treeview.Root :model-value="selected" multiple selection="independent" @update:model-value="choose">
    <Treeview.List :label="label" multiselectable>
      <UiTreeBranch v-for="node in nodes" :key="node.value" :node="node" />
    </Treeview.List>
  </Treeview.Root>
</template>
