<script setup lang="ts">
import { UiModal } from "./ui/modal";
import { computed, ref, shallowRef } from 'vue';
import { directory, saveDirectory } from '../lib/expense-directory.ts';
import { mergeDirectoryWorkbook } from '../lib/directory-merge.ts';
import { saveBytesToChosenDir } from '../lib/invoice-export-package.ts';
import { downloadBytes } from '../lib/file-utils.ts';
import { toast, toastError } from '../lib/toast.ts';

defineProps<{compact?:boolean}>();
const open = ref(false), busy = ref(false), source = shallowRef<import('../lib/directory-merge').DirectoryImport|null>(null), filename = ref(''), message = ref('');
const plan = computed(() => source.value && mergeDirectoryWorkbook(directory, source.value));
const labels = { added: '新增档案', restored: '恢复档案', rules: '新增厂家归属', trash: '新增回收站条目', skipped: '已有或重复' };
let generation = 0;
function toggle(value:boolean) {
  generation++;
  open.value = value; source.value = null; message.value = ''; filename.value = ''; busy.value = false;
}
async function read([file]:File[]) {
  if (!file) return;
  const version = ++generation;
  busy.value = true; source.value = null; message.value = ''; filename.value = file.name;
  try { const { readDirectoryWorkbook } = await import('../lib/directory-workbook.ts');
    const data = readDirectoryWorkbook(await file.arrayBuffer()); if (generation === version) source.value = data; }
  catch (error) { if (generation === version) message.value = (error instanceof Error ? error.message : String(error)); }
  finally { if (generation === version) busy.value = false; }
}
function confirm() {
  if (!plan.value?.changed) return;
  try { const { next, changed } = plan.value; saveDirectory(next); toggle(false); toast('已合并基础档案，共 ' + changed + ' 项变更。'); }
  catch (error) { message.value = (error instanceof Error ? error.message : String(error)); }
}
async function download() {
  try {
    const { exportDirectoryWorkbook } = await import('../lib/directory-workbook.ts');
    const bytes = exportDirectoryWorkbook(directory);
    const name = '基础档案.xlsx';
    const result = await saveBytesToChosenDir(bytes, name);
    if (result.canceled) return;
    if (result.fallbackDownload) downloadBytes(bytes, name, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    toast(result.saved ? '基础档案已保存：' + result.saved : '已导出基础档案');
  } catch (error) { toastError('导出失败：' + (error instanceof Error ? error.message : String(error))); }
}
</script>

<template>
  <UiModal.Root :model-value="open" @update:model-value="toggle">
    <UiModal.Activator :class="compact ? 'ui-btn' : 'btn'">导入基础档案</UiModal.Activator>
    <UiModal.Content class="file-import-dialog flex max-h-[86dvh] flex-col overflow-hidden">
      <header class="shrink-0 flex items-center justify-between gap-2 pb-2.5 border-b border-line"><UiModal.Title>导入基础档案</UiModal.Title><UiModal.Close class="btn">关闭</UiModal.Close></header>
      <div class="min-h-0 flex-1 overflow-y-auto pt-2.5 flex flex-col gap-2.5">
        <UiModal.Description>使用本页导出的 Excel，可只保留需要导入的工作表。</UiModal.Description>
        <FileDropInput :disabled="busy" @files="read" />
        <p v-if="filename">{{ filename }}</p>
        <p v-if="message" role="alert">{{ message }}</p>
        <template v-if="plan">
          <dl class="directory-counts"><template v-for="(label, key) in labels" :key="key"><dt>{{ label }}</dt><dd>{{ plan.counts[key] }}</dd></template></dl>
          <p>同名有效档案优先保留。导入的有效档案如在本机回收站，将恢复使用。</p>
          <button type="button" class="btn-primary self-start" :disabled="busy || !plan.changed" @click="confirm">确认合并 {{ plan.changed }} 项</button>
        </template>
      </div>
    </UiModal.Content>
  </UiModal.Root>
  <button type="button" :class="compact ? 'ui-btn' : 'btn'" @click="download">导出基础档案</button>
</template>
<style scoped>
.directory-counts { display:grid; grid-template-columns:1fr auto; gap:6px; margin:0; font-size:13px; }
.directory-counts dd { margin:0; font-weight:600; font-variant-numeric:tabular-nums; }
</style>
