<script setup lang="ts">
import { Collapsible } from '@vuetify/v0'
import { computed, shallowRef } from 'vue'
import type { VNode } from 'vue'
defineOptions({ inheritAttrs: false })
const props = defineProps<{ label?: string, disabled?: boolean, defaultOpen?: boolean, plain?: boolean }>()
const model = defineModel<boolean | undefined>('open', { default: undefined })
const local = shallowRef(!!props.defaultOpen)
const open = computed({
  get: () => model.value ?? local.value,
  set(value: boolean) { local.value = value; model.value = value },
})
defineSlots<{ default(): VNode[], label?(props: { open: boolean }): VNode[] }>()
</script>

<template>
  <section v-if="plain" v-bind="$attrs"><slot /></section>
  <Collapsible.Root v-else v-model="open" as="section" :disabled="disabled" class="ui-disclosure" v-bind="$attrs">
    <Collapsible.Activator class="ui-disclosure-trigger ui-focus flex min-h-8 max-w-full items-center gap-2 text-left">
      <span aria-hidden="true">{{ open ? '▾' : '▸' }}</span>
      <slot name="label" :open="open">{{ label }}</slot>
    </Collapsible.Activator>
    <Collapsible.Content class="disclosure-body"><div><slot /></div></Collapsible.Content>
  </Collapsible.Root>
</template>
