<script setup lang="ts">
import { errorText } from '../lib/invoice-ui-types.ts';
import type { InvoiceSourceWorkbook } from '../lib/invoice-ui-types.ts';
import { ref } from 'vue';
import AppIcon from './AppIcon.vue';
import { invoiceActions, invoiceStore } from '../invoiceStore.ts';
import { partitionFiles, SUPPORTED_HINT } from '../lib/upload';
import { toastWarn } from '../lib/toast';
import { intakeFile, isSystemFile, paymentEvidenceFolder, pickDesktopIntakeFolder } from '../lib/fileIntake.ts';
import { isTauri } from '../lib/platform.ts';

withDefaults(defineProps<{ dragging?: boolean }>(), { dragging: false });
const emit = defineEmits<{ 'payment-batch': [files: File[]]; 'invoice-workbooks': [books: InvoiceSourceWorkbook[]] }>();
const progress = ref<{ label: string; done?: number; total?: number } | null>(null);
function report(label: string, done: number | undefined = undefined, total: number | undefined = undefined) {
  progress.value = { label, done, total };
}

async function readDesktopFolder() {
  try {
    report('读取文件夹');
    const selection = await pickDesktopIntakeFolder((done, total) => report('读取文件夹', done, total));
    if (!selection) return null;
    if (selection.skipped) toastWarn(`已跳过 ${selection.skipped} 个无法读取、超出大小限制或指向其他目录的项目。`);
    if (!selection.files.length) toastWarn('所选目录没有可导入的文件。');
    return selection.files;
  } finally {
    progress.value = null;
  }
}

async function intake(source: File[] | (() => Promise<File[]>)) {
  if (invoiceStore.busy || progress.value) { toastWarn('请等待当前导入或识别完成。'); return; }
  report('读取导入文件');
  try {
    const files = typeof source === 'function' ? await source() : source;
    await importFiles(files);
  } catch (error) {
    toastWarn('导入失败：' + errorText(error));
  } finally {
    progress.value = null;
  }
}

async function importFiles(files: File[]) {
  files = Array.from(files).filter(file => !isSystemFile(file.name));
  const spreadsheets = files.filter(file => /\.xlsx?$/i.test(file.name));
  const documents = files.filter(file => !spreadsheets.includes(file));
  const paymentDocuments = documents.filter(paymentEvidenceFolder);
  const looseDocuments = documents.filter(file => !intakeFile(file).parentFolder);
  if (spreadsheets.length) {
    const invoiceBooks = [];
    const otherBooks = [];
    report('读取 Excel 清单', 0, spreadsheets.length);
    for (const [index, file] of spreadsheets.entries()) {
      try {
        const [{ readInvoiceSourceWorkbook }, { readPaymentBatch }] = await Promise.all([
          import('../lib/invoiceExcelImport.ts'),
          import('../lib/payment-records.ts'),
        ]);
        const bytes = await file.arrayBuffer();
        const source = intakeFile(file).relativePath;
        const invoiceBook = readInvoiceSourceWorkbook(bytes, source);
        if (invoiceBook.records.length) invoiceBooks.push(invoiceBook);
        if (!invoiceBook.records.length || readPaymentBatch(bytes, source).records.length) otherBooks.push(file);
      } catch {
        otherBooks.push(file);
      }
      report('读取 Excel 清单', index + 1, spreadsheets.length);
    }
    if (invoiceBooks.length) emit('invoice-workbooks', invoiceBooks);
    if (otherBooks.length) emit('payment-batch', [...otherBooks, ...(invoiceBooks.length ? [...paymentDocuments, ...looseDocuments] : documents)]);
    if (!invoiceBooks.length) return;
  }
  if (!spreadsheets.length && paymentDocuments.length) emit('payment-batch', paymentDocuments);
  files = documents.filter(file => !paymentDocuments.includes(file));
  const { supported, ignored } = partitionFiles(files);
  if (supported.length) {
    report('导入票据', 0, supported.length);
    await invoiceActions.addFiles(supported, (done, total) => report('导入票据', done, total));
    if (ignored > 0) toastWarn(`已添加 ${supported.length} 个，忽略 ${ignored} 个不支持的文件。\n${SUPPORTED_HINT}`);
    await invoiceActions.recognizeAll();
  } else if ((files || []).length) {
    toastWarn(`没有可识别的文件。\n${SUPPORTED_HINT}`);
  }
}

defineExpose({ intake, progress });
</script>

<template>
  <UiFileDropzone
    folders
    multiple
    accept=".pdf,image/*,.xlsx,.xls"
    class="invoice-upload-actions"
    :disabled="invoiceStore.busy || !!progress"
    :pick-folder="isTauri() ? readDesktopFolder : undefined"
    @files="intake"
    @invalid="toastWarn($event)"
  >
    <template #default="{ pickFiles, pickDirectory, reading }">
      <button
        type="button"
        class="dz rel"
        :class="{ drag: dragging }"
        :disabled="invoiceStore.busy || !!progress || reading"
        @click="pickFiles"
      >
        <span class="ic"><AppIcon name="upload" :size="16" /></span>
        <span style="text-align:left">
          <b>{{ dragging ? '松开即可导入文件' : '拖入文件或文件夹到这里' }}</b>
          <small>或点击选择 · 支持 PDF、图片、Excel、文件夹</small>
        </span>
      </button>
      <button
        type="button"
        class="v4-btn"
        :disabled="invoiceStore.busy || !!progress || reading"
        @click="pickDirectory"
      >
        <AppIcon name="folder" :size="16" />导入文件夹
      </button>
    </template>
  </UiFileDropzone>
</template>

<style scoped>
.invoice-upload-actions {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex: none;
  flex-wrap: nowrap;
}
</style>
