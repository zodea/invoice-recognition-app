<script setup lang="ts">
import { ref } from 'vue'
import UiDialog from './ui/UiDialog.vue'
import FileDropInput from './FileDropInput.vue'

const props = withDefaults(defineProps<{
  label?: string, accept?: string, multiple?: boolean, disabled?: boolean, primary?: boolean, compact?: boolean
}>(), { label: '导入文件' })
const emit = defineEmits<{ files: [files: File[]] }>()
const open = ref(false)
function selected(files: File[]) {
  open.value = false
  emit('files', files)
}
</script>

<template>
  <button type="button" :class="compact ? (primary ? 'ui-btn-primary' : 'ui-btn') : (primary ? 'btn-primary' : 'btn')"
    :disabled="disabled" aria-haspopup="dialog" @click="open = true">{{ label }}</button>
  <UiDialog v-model:open="open" :title="label" description="可从电脑拖入文件，也可以点击选择。" show-close>
    <FileDropInput :accept="props.accept" label="选择文件" :multiple="multiple" :disabled="disabled" @files="selected" />
  </UiDialog>
</template>
