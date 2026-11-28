<script setup lang="ts">
import { Snackbar } from '@vuetify/v0'
import { computed } from 'vue'
import type { ButtonHTMLAttributes, VNode } from 'vue'
const props = defineProps<{ urgent?: boolean, dismissLabel?: string }>()
const closeAttrs = computed(() => ({ 'aria-label': props.dismissLabel ?? '关闭通知' } satisfies ButtonHTMLAttributes))
const emit = defineEmits<{ dismiss: [] }>()
defineSlots<{ default(): VNode[], action?(): VNode[] }>()
</script>

<template>
  <Snackbar.Root :urgent="urgent" class="ui-panel flex items-start gap-3 px-3 py-2 text-sm" @dismiss="emit('dismiss')">
    <Snackbar.Content class="flex-1 break-words"><slot /></Snackbar.Content>
    <slot name="action" />
    <Snackbar.Close class="ui-focus text-ink-soft" v-bind="closeAttrs">×</Snackbar.Close>
  </Snackbar.Root>
</template>
