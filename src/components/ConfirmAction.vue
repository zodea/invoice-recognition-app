<script setup lang="ts">
import UiDialog from './ui/UiDialog.vue'
import type { ConfirmationRequest } from '../types/domain'

defineProps<{ request?: ConfirmationRequest | null }>()
const emit = defineEmits<{ answer: [accepted: boolean] }>()
</script>

<template>
  <UiDialog :open="!!request" role="alertdialog"
    :title="request?.title ?? ''" :description="request?.message ?? ''"
    @update:open="value => { if (!value && request) emit('answer', false) }">
    <footer class="flex justify-end gap-3">
      <button type="button" class="ui-btn" autofocus @click="emit('answer', false)">取消</button>
      <button type="button" class="ui-btn-danger" @click="emit('answer', true)">{{ request?.confirmLabel || '确认删除' }}</button>
    </footer>
  </UiDialog>
</template>
