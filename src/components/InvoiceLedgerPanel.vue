<script setup lang="ts">
import { UiModal } from './ui/modal';
import { Popover } from '@vuetify/v0';
import AppIcon from './AppIcon.vue';
import { errorText } from '../lib/invoice-ui-types.ts';
import { useConfirmation } from '../composables/useConfirmation.ts';
import { computed, ref } from 'vue';
import { invoiceStore, invoiceActions } from '../invoiceStore.ts';
import { currentInputReportName, historyReportName, ledgerStats } from '../lib/invoice-ledger-state.ts';
import { saveBytesToChosenDir } from '../lib/invoice-export-package';
import { downloadBytes } from '../lib/file-utils.ts';
import { toast, toastError, toastInfo, toastWarn } from '../lib/toast';

const { confirmation, requestConfirmation, answerConfirmation } = useConfirmation();
const manageOpen = ref(false);
const expenseImportOpen = ref(false);
const reconciliationOpen = ref(false);
const busy = ref(false);
const dragging = ref(false);
const msg = ref('');
const stats = computed(() => ledgerStats(invoiceStore.ledger));
const fileInput = ref<HTMLInputElement | null>(null);

async function importLedgerFiles(files: File[]) {
  const excel = Array.from(files || []).filter(f => /\.(xlsx|xls)$/i.test(f.name) && !f.name.startsWith('~$'));
  if (!excel.length) { toastWarn('没有找到可导入的 Excel 文件。'); return; }
  busy.value = true;
  let imported = 0; let added = 0; let updated = 0; let failed = 0;
  try {
    for (const [index, file] of excel.entries()) {
      msg.value = `正在导入 ${index + 1}/${excel.length}：${file.name}`;
      try { const r = await invoiceActions.importInputInvoiceReport(file); imported += r.imported; added += r.added; updated += r.updated; }
      catch (err) { failed++; console.error(file.name, err); }
    }
    if (failed) toastWarn(`导入完成：${excel.length - failed} 个文件成功，${failed} 个失败；识别 ${imported} 条。`);
    else toast(`已导入 ${excel.length} 个文件，识别 ${imported} 条，新增 ${added} 条，更新 ${updated} 条。`);
  } finally { busy.value = false; }
}

async function saveLedgerBytes(build: (workbook: typeof import('../lib/invoice-ledger.ts')) => Uint8Array<ArrayBuffer> | ArrayBuffer, name: string, okMsg: string, dlMsg: string) {
  if (busy.value) return;
  let bytes;
  busy.value = true;
  msg.value = '请选择保存目录…';
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  try {
    const workbook = await import('../lib/invoice-ledger.ts');
    bytes = build(workbook);
    const r = await saveBytesToChosenDir(bytes, name);
    if (r.canceled) toastInfo('已取消导出。');
    else if (r.fallbackDownload) { downloadBytes(bytes, name, mime); toastInfo(dlMsg); }
    else toast(`${okMsg}：${r.saved}`);
  } catch (err) {
    if (!bytes) toastError('生成工作簿失败：' + errorText(err));
    else if (err instanceof Error && err.name === 'AbortError') toastInfo('已取消导出。');
    else { downloadBytes(bytes, name, mime); toastWarn('保存目录失败，已改为下载。'); }
  } finally {
    busy.value = false;
  }
}

async function exportHistory() {
  if (!stats.value.total) { toastWarn('当前还没有历史进项发票台账。'); return; }
  await saveLedgerBytes(workbook => workbook.buildHistoryReportBytes(invoiceStore.ledger), historyReportName(), '已保存历史台账', '已导出历史台账。');
}

async function exportCurrentInputStatus() {
  if (!invoiceStore.invoices.length) { toastWarn('当前还没有导入发票。'); return; }
  await saveLedgerBytes(workbook => workbook.buildCurrentInputInvoiceReportBytes(invoiceStore.invoices, invoiceStore.ledger), currentInputReportName(), '已保存当前进项发票状态', '已导出当前进项发票状态。');
}

async function onDrop(e: DragEvent) {
  dragging.value = false;
  if (!busy.value) await importLedgerFiles(Array.from(e.dataTransfer?.files ?? []));
}

function onInputChange(e: Event) {
  const input = e.target as HTMLInputElement;
  const files = Array.from(input.files || []);
  input.value = '';
  if (files.length) void importLedgerFiles(files);
}

async function clearLedger() {
  if (!stats.value.total) return;
  const ok = await requestConfirmation(
    '清空历史台账',
    `确认清空历史进项台账吗？\n\n当前共有 ${stats.value.total} 张历史记录。这些记录将移入回收站，暂不参与汇总和查重；原件保留，可在发票列表的回收站中恢复。`
  );
  if (!ok) { toastInfo('已取消清空。'); return; }
  try { invoiceActions.clearLedger(); }
  catch (error) { toastError('清空失败，原记录仍保留：' + errorText(error)); }
}
</script>

<template>
  <ConfirmAction :request="confirmation" @answer="answerConfirmation" />
  <header
    class="ph"
    @dragenter.prevent="dragging = true"
    @dragover.stop.prevent="dragging = true"
    @dragleave.prevent="dragging = false"
    @drop.stop.prevent="onDrop"
  >
    <span class="hic"><AppIcon name="ledger" :size="22" /></span>
    <div>
      <h1>历史进项台账</h1>
      <p>已入账发票的长期档案：查重、抵扣、报销与付款状态一处查看</p>
    </div>
    <div class="sp1"></div>
    <div class="acts">
      <input ref="fileInput" type="file" accept=".xlsx,.xls" multiple class="sr-only" @change="onInputChange" />
      <button type="button" class="dz" :class="{ drag: dragging }" style="min-width:240px;height:44px" :disabled="busy" @click="fileInput?.click()">
        <span class="ic" style="width:28px;height:28px"><AppIcon name="upload" :size="16" /></span>
        <span style="text-align:left">
          <b>{{ dragging ? '松开即可导入进项 Excel' : busy ? msg : '导入进项 Excel' }}</b>
          <small>拖入或点击选择</small>
        </span>
      </button>

      <Popover.Root v-model="manageOpen" position-area="bottom span-left">
        <Popover.Activator class="v4-btn" v-bind="{ disabled: busy }">
          <AppIcon name="more" :size="16" />更多操作
        </Popover.Activator>
        <Popover.Content class="ui-popover min-w-44 p-1.5" style="z-index:60">
          <div class="grid gap-1">
            <ExpenseAssignmentImport compact />
            <button type="button" class="ui-btn-ghost justify-start" @click="manageOpen = false; expenseImportOpen = true">导入报销记录</button>
            <button type="button" class="ui-btn-ghost justify-start" :disabled="!stats.total" @click="manageOpen = false; reconciliationOpen = true">历史报销核对</button>
            <button type="button" class="ui-btn-ghost justify-start" :disabled="!stats.total" @click="manageOpen = false; exportHistory()">导出历史台账</button>
            <button type="button" class="ui-btn-ghost justify-start" :disabled="!invoiceStore.invoices.length" @click="manageOpen = false; exportCurrentInputStatus()">导出当前进项状态</button>
            <button type="button" class="ui-btn-ghost justify-start text-danger" :disabled="!stats.total" @click="manageOpen = false; clearLedger()">清空历史台账</button>
          </div>
        </Popover.Content>
      </Popover.Root>
    </div>
  </header>

  <InvoiceReconciliation v-model:open="reconciliationOpen" />
  <UiModal.Root v-model="expenseImportOpen">
    <UiModal.Content class="ui-dialog z-61 flex max-h-[84vh] w-[min(1000px,94vw)] flex-col overflow-hidden p-0">
      <header class="shrink-0 flex items-start justify-between gap-2 border-b border-line bg-panel px-4 py-3">
        <div>
          <UiModal.Title class="text-base font-semibold">导入报销记录</UiModal.Title>
          <UiModal.Description class="mt-0.5 text-xs text-ink-secondary">选择报销表，核对匹配结果后确认导入。</UiModal.Description>
        </div>
        <button class="ui-btn" @click="expenseImportOpen = false">关闭</button>
      </header>
      <div class="min-h-0 flex-1 overflow-y-auto p-4">
        <ExpenseImportReview standalone />
      </div>
    </UiModal.Content>
  </UiModal.Root>
</template>
