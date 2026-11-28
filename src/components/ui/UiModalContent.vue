<script setup lang="ts">
import { Dialog } from '@vuetify/v0'
import type { VNode } from 'vue'

defineOptions({ inheritAttrs: false })
const props = withDefaults(defineProps<{ closeOnClickOutside?: boolean; lockDismiss?: boolean }>(), { closeOnClickOutside:true })
defineSlots<{ default():VNode[] }>()
function cancel(event:Event) {
  if (props.lockDismiss) {
    event.preventDefault()
    event.stopImmediatePropagation()
  }
}
</script>
<template>
  <Dialog.Content v-slot="{isOpen}" v-bind="{...$attrs,onCancelCapture:cancel}" class="ui-modal-surface"
    :blocking="lockDismiss" :close-on-click-outside="closeOnClickOutside && !lockDismiss">
    <slot v-if="isOpen" />
  </Dialog.Content>
</template>
<style>
:where(.ui-modal-surface) { margin:0; inset:auto; width:auto; height:auto; max-width:none; max-height:none; color:inherit }
.ui-modal-surface:not([open]) { display:none !important }
.ui-modal-surface::backdrop { background:rgb(15 23 42 / 40%) }
</style>
