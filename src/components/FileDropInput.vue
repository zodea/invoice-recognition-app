<script setup lang="ts">
import UiFileDropzone from './ui/UiFileDropzone.vue'
import { toastWarn } from '../lib/toast.ts'

const props = withDefaults(defineProps<{ accept?: string, label?: string, multiple?: boolean, folders?: boolean, disabled?: boolean }>(), {
  accept: '.xlsx,.xls', label: '选择 Excel',
})
const emit = defineEmits<{ files: [files: File[]] }>()
</script>

<template>
  <UiFileDropzone v-bind="props" class="flex min-w-0 flex-wrap items-center justify-center gap-2 rounded-md border border-dashed border-line-strong bg-surface px-3 py-2 data-[over]:border-brand data-[over]:bg-brand-soft"
    @files="emit('files', $event)" @invalid="toastWarn($event)" />
</template>
