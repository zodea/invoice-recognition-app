<script setup lang="ts">
import { actions } from '../store.ts'
import UiFileDropzone from './ui/UiFileDropzone.vue'
import { entriesFromFileList, entriesHaveFolders, partitionFiles, dragHasSupported, SUPPORTED_HINT } from '../lib/upload.ts'
import { toast, toastWarn } from '../lib/toast.ts'
defineProps<{ compact?: boolean }>()

function intake(files: File[]) {
  const { supported, ignored } = partitionFiles(files)
  if (!supported.length) { toastWarn('没有可识别的文件。\n' + SUPPORTED_HINT); return }
  const entries = entriesFromFileList(files)
  if (entriesHaveFolders(entries)) {
    actions.stageEntries(entries)
    toast('已读取文件夹结构（' + supported.length + ' 个文件），请在整理树里确认归属后导入。')
  } else { void actions.addFiles(supported) }
  if (ignored) toastWarn('忽略 ' + ignored + ' 个不支持的文件。\n' + SUPPORTED_HINT)
}
</script>

<template>
  <UiFileDropzone v-slot="{ over, rejected, reading, pickFiles, pickDirectory }" multiple folders accept=".pdf,image/*" :filter-accept="false"
    :can-drop="dragHasSupported" class="flex min-w-0 items-center data-[over]:border-brand data-[over]:bg-brand-soft data-[rejected]:border-danger data-[rejected]:bg-danger-soft"
    :class="compact ? 'gap-1.5 rounded-md' : 'min-h-35 justify-center gap-3 rounded-card border-2 border-dashed border-line-strong bg-panel px-4'"
    @files="intake" @invalid="toastWarn($event)">
    <span v-if="!compact || over" class="text-xs text-ink-secondary" role="status">{{ rejected ? '请拖入 PDF、图片或文件夹' : over ? '松开以导入' : '将 PDF、图片或文件夹拖到这里' }}</span>
    <button type="button" class="ui-btn-primary" :disabled="reading" @click="pickFiles">导入文件</button>
    <button type="button" class="ui-btn" :disabled="reading" @click="pickDirectory">选择文件夹</button>
  </UiFileDropzone>
</template>
