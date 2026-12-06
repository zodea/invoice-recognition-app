<script setup lang="ts">
import { computed, nextTick, shallowRef, useTemplateRef, watch } from 'vue';
import { UiTabsParts } from '../components/ui/tabs'
import PaymentPeriodFilter from '../components/bookkeeping/PaymentPeriodFilter.vue'
import PaymentLedgerEmpty from '../components/bookkeeping/PaymentLedgerEmpty.vue'
import ConfirmAction from '../components/ConfirmAction.vue';
import InvoiceLedgerDetail from '../components/InvoiceLedgerDetail.vue';
import { UiModal } from '../components/ui/modal';
import { invoiceStore, invoiceBookState } from '../invoiceStore.ts';
import { inferPaymentAccountBook, invoiceSettlementBadge } from '../lib/account-book.ts';
import { projectExpenseRows, projectNames } from '../lib/invoice-allocation.ts';
import BookkeepingDetailDrawer from '../components/bookkeeping/BookkeepingDetailDrawer.vue';
import PaymentImportWorkbench from '../components/bookkeeping/PaymentImportWorkbench.vue';
import { useConfirmation } from '../composables/useConfirmation.ts';
import { useDebouncedFilter } from '../composables/useDebouncedFilter.ts';
import { directory, resolveArchiveName } from '../lib/expense-directory.ts';
import { formatMoney } from '../lib/format.ts';
import { flushLocalData } from '../lib/local-data.ts';
import { linkPaymentFile } from '../lib/payment-attachments.ts';
import { paymentStore, savePayments } from '../lib/payment-store.ts';
import { hasPaymentInvoiceLink, paymentInvoiceLinkStore, paymentReconciliationStats, type PaymentInvoiceLink } from '../lib/payment-invoice-links.ts';
import { effectivePaymentMethod, filterBookkeepingRecords, isCashExemptRecord, isInflowPayment, paginateRecords, recordDisplayProject } from '../lib/bookkeeping.ts';
import { toast, toastError, toastInfo, toastWarn } from '../lib/toast.ts';

import type { PaymentRow, PaymentSelection } from '../lib/payment-types.ts';
import type { PaymentBatchEntry } from '../composables/usePaymentBatch.ts';
const importStudioRef = useTemplateRef<InstanceType<typeof PaymentImportWorkbench>>('importStudio');
const { confirmation, requestConfirmation, answerConfirmation } = useConfirmation();

const stageTab = shallowRef<'invoices'|'ledger'|'import'>('invoices');
function setStage(value: unknown) {
  if (value === 'invoices' || value === 'ledger' || value === 'import') stageTab.value = value;
}
const allBooks = shallowRef(false);
const statusFilter = shallowRef('全部');
const projectFilter = shallowRef('');
const selectedMonth = shallowRef('');
const searchQuery = shallowRef('');
const { applied: appliedSearch } = useDebouncedFilter(searchQuery);

const page = shallowRef(1);
const pageSize = shallowRef(20);
const batchPeriod = shallowRef('');
const savingImport = shallowRef(false);

const drawerOpen = shallowRef(false);
const activeRecordId = shallowRef('');

const activeRecord = computed(
  () => paymentStore.rows.find(r => r.id === activeRecordId.value) || null
);

function paymentBook(row: PaymentRow) {
  return inferPaymentAccountBook(row, { hasInvoiceLinks: hasPaymentInvoiceLink(row), buyerArchive: directory.buyers });
}
const projectPayments = computed(() => filterBookkeepingRecords(paymentStore.rows).filter(row =>
  !isInflowPayment(row) && !row.transferredPaymentId && (allBooks.value || paymentBook(row) === 'project')));
const projectOptions = computed(() => [...new Set(projectPayments.value.map(row => resolveArchiveName('projects', recordDisplayProject(row))))].sort());
const paymentRows = computed(() => {
  const groups = new Map<string, PaymentInvoiceLink[]>();
  for (const link of paymentInvoiceLinkStore.rows) {
    const list = groups.get(link.paymentId);
    if (list) list.push(link); else groups.set(link.paymentId, [link]);
  }
  return filterBookkeepingRecords(projectPayments.value, {
    month: selectedMonth.value, projectFilter: projectFilter.value, query: appliedSearch.value,
    resolveProject: name => resolveArchiveName('projects', name),
  }).map(record => {
    const stats = paymentReconciliationStats(record, groups.get(record.id) ?? [], invoiceStore.ledger);
    const badge = invoiceSettlementBadge({}, {
      invoiceTotal: stats.paymentTotal, paidAllocatedTotal: stats.allocatedTotal, unpaidBalance: stats.remainingPayment,
    }, 'project');
    const status = badge.label === '未支付' ? '待核销' : badge.label;
    const voucher = isCashExemptRecord(record) ? '现金免凭'
      : record.evidenceConfirmed || record.evidenceHash || record.evidenceName ? '已有凭证' : '待补凭证';
    return { record, stats, status, voucher };
  }).filter(row => statusFilter.value === '全部' || row.status === statusFilter.value || row.voucher === statusFilter.value);
});
const paged = computed(() => paginateRecords(paymentRows.value, page.value, pageSize.value));
watch([statusFilter, projectFilter, selectedMonth, appliedSearch, allBooks, pageSize], () => { page.value = 1; });

const invoiceProject = shallowRef(''), invoiceSeller = shallowRef(''), invoiceStatus = shallowRef('全部');
const invoicePage = shallowRef(1), invoicePageSize = shallowRef(20);
const selectedInvoiceKey = shallowRef('');
const selectedInvoice = computed(() => {
  const key = selectedInvoiceKey.value, entry = invoiceStore.ledger[key];
  return key && entry ? { ...entry, key } : null;
});
const projectInvoices = computed(() => Object.entries(invoiceStore.ledger).flatMap(([key, entry]) => {
  const state = invoiceBookState(key, entry);
  if (state.book !== 'project') return [];
  const projects = projectExpenseRows(entry).map(part => resolveArchiveName('projects', part.project || ''));
  return [{ key, entry, state, projects }];
}).sort((a,b) => (b.entry.date || '').localeCompare(a.entry.date || '')));
const invoiceProjects = computed(() => [...new Set(projectInvoices.value.flatMap(row => row.projects).filter(Boolean))].sort());
const invoiceSellers = computed(() => [...new Set(projectInvoices.value.map(row => row.entry.seller || '').filter(Boolean))].sort());
const filteredInvoices = computed(() => projectInvoices.value.filter(({ entry, state, projects }) =>
  (!invoiceProject.value || projects.includes(invoiceProject.value)) && (!invoiceSeller.value || entry.seller === invoiceSeller.value) &&
  (invoiceStatus.value === '全部' || state.badge.label === invoiceStatus.value)));
const invoicePaged = computed(() => paginateRecords(filteredInvoices.value, invoicePage.value, invoicePageSize.value));
watch([invoiceProject, invoiceSeller, invoiceStatus, invoicePageSize], () => { invoicePage.value = 1; });

function openRecordDrawer(record:PaymentRow) {
  if (!record?.id) return;
  activeRecordId.value = record.id;
  drawerOpen.value = true;
}

function saveDrawerRecord(updated:PaymentRow, onError: (message:string) => void) {
  try {
    savePayments(paymentStore.rows.map(r => (r.id === updated.id ? { ...updated } : r)));
  } catch (error) {
    onError('保存失败：' + (error instanceof Error ? error.message : String(error)));
  }
}

async function deleteDrawerRecord(record:PaymentRow) {
  if (!record) return;
  const ok = await requestConfirmation(
    '删除付款记录',
    `确认删除「${record.date || ''} ${record.seller || ''} ¥${formatMoney(record.total)}」吗？`,
    '确认删除'
  );
  if (!ok) return;
  drawerOpen.value = false;
  savePayments(paymentStore.rows.filter(r => r.id !== record.id));
  toastInfo('已删除该笔付款记录');
}

async function handleImportCommit(entries:PaymentBatchEntry[]) {
  if (savingImport.value) return;
  savingImport.value = true;
  try {
    const keepDrafts = importStudioRef.value?.hasRemainingDrafts(new Set(entries.map(e => e.record.id)));
    const next = new Map(paymentStore.rows.map(r => [r.id, r]));
    let additions = 0;
    const jobs = [];
    for (const { record, attachments, existing } of entries) {
      const prior = next.get(record.id);
      if (Boolean(prior) !== existing || prior?.linkedLedgerKey || prior?.duplicateOf || prior?.supplementOnly) {
        throw new Error('付款记录有变动，请重新核对');
      }
      const plan = attachments.map(({ candidate, kind, omit }) => ({
        hash: candidate.hash,
        name: candidate.file.name,
        kind,
        omit,
      }));
      const merge = (items?:PaymentSelection[]) => [...new Map([...(items || []), ...plan].map(p => [p.hash, p])).values()];
      const row = prior || record;
      next.set(
        record.id,
        plan.length
          ? { ...row, evidenceConfirmed: prior?.evidenceConfirmed ?? false, evidenceSelection: merge(row.evidenceSelection), pendingCopies: merge(row.pendingCopies) }
          : row
      );
      if (!prior) additions++;
      jobs.push(...attachments.map(a => ({ ...a, id: record.id })));
    }
    savePayments([...next.values()]);
    let failed = 0;
    for (const job of jobs) {
      try {
        const current = paymentStore.rows.find(r => r.id === job.id);
        if (!current) continue;
        const changes = await linkPaymentFile(current, job.candidate, job.kind);
        const hasVoucher = job.kind === '付款凭证' || Boolean(changes.evidenceHash);
        savePayments(
          paymentStore.rows.map(r =>
            r.id === job.id ? { ...r, ...changes, pendingCopies: r.pendingCopies?.filter(p => p.hash !== job.candidate.hash),
              evidenceConfirmed: hasVoucher ? true : r.evidenceConfirmed } : r
          )
        );
      } catch {
        failed++;
      }
    }
    await flushLocalData();
    if (!keepDrafts && !failed) {
      importStudioRef.value?.reset();
      stageTab.value = 'ledger';
    }
    toast(
      `入库完成：新增 ${additions} 笔，关联 ${jobs.length - failed} 份凭证。` +
      (failed ? `${failed} 份原件待补存，可再次确认入库。` : keepDrafts ? '其余凭证草稿可继续核对。' : '已切回付款台账。')
    );
  } catch (err) {
    toastError(err instanceof Error ? err.message : String(err));
  } finally {
    savingImport.value = false;
  }
}

async function openExternalFilesOrRecord(files?:File[], id?:string) {
  if (files?.length) {
    stageTab.value = 'import';
    await nextTick();
    return importStudioRef.value?.prepare(files);
  }
  if (id) {
    stageTab.value = 'ledger';
    const found = paymentStore.rows.find(r => r.id === id);
    if (found) {
      if (paymentBook(found) !== 'project') allBooks.value = true;
      openRecordDrawer(found);
    }
  }
}

defineExpose({ openExternalFilesOrRecord });
</script>

<template>
  <div class="payment-workbench">
    <UiTabsParts.Root :model-value="stageTab" @update:model-value="setStage">
    <ConfirmAction v-if="confirmation" :request="confirmation" @answer="answerConfirmation" />

    <header class="pw-topbar">
      <div class="pw-left">
        <h1 class="pw-title">工程付款管理</h1>
        <UiTabsParts.List class="stage-segmented" label="工作阶段切换">
          <UiTabsParts.Item value="invoices">收票登记</UiTabsParts.Item>
          <UiTabsParts.Item value="ledger">付款管理</UiTabsParts.Item>
          <UiTabsParts.Item value="import">导入清单与配图核对</UiTabsParts.Item>
        </UiTabsParts.List>
      </div>
    </header>

    <UiTabsParts.Panel value="invoices" class="stage-panel">
      <section class="pw-filterbar" aria-label="收票登记筛选">
        <div class="filter-inputs">
          <select v-model="invoiceProject" class="pw-select" aria-label="筛选收票工地"><option value="">全部工地</option><option v-for="name in invoiceProjects" :key="name">{{ name }}</option></select>
          <select v-model="invoiceSeller" class="pw-select" aria-label="筛选分供方"><option value="">全部分供方</option><option v-for="name in invoiceSellers" :key="name">{{ name }}</option></select>
          <select v-model="invoiceStatus" class="pw-select" aria-label="筛选支付状态"><option value="全部">全部支付状态</option><option>未支付</option><option>部分支付</option><option>已支付</option></select>
        </div>
      </section>
      <div class="pw-table-container">
        <table v-if="invoicePaged.total" class="pw-table">
          <thead><tr><th>票号</th><th>开票日期</th><th>分供方</th><th>使用工地</th><th class="text-right">价税合计</th><th class="text-right">已付金额</th><th class="text-right">未付余额</th><th>支付状态</th></tr></thead>
          <tbody><tr v-for="{ key, entry, state } in invoicePaged.items" :key="key" class="pw-row" @click="selectedInvoiceKey = key">
            <td><button type="button" class="ui-focus text-brand" @click.stop="selectedInvoiceKey = key">{{ entry.number || key }}</button></td>
            <td>{{ entry.date || '—' }}</td><td>{{ entry.seller || '—' }}</td><td>{{ projectNames(entry) || '未指定工地' }}</td>
            <td class="text-right ui-money">{{ formatMoney(entry.total) }}</td><td class="text-right ui-money">{{ formatMoney(state.paid) }}</td><td class="text-right ui-money">{{ formatMoney(state.balance) }}</td>
            <td><span class="status-pill" :class="state.badge.tone">{{ state.badge.label }}</span></td>
          </tr></tbody>
        </table>
        <PaymentLedgerEmpty v-else title="当前没有匹配的工程发票" description="工程公账的发票可在历史进项台账中导入或划分。" />
      </div>
      <footer class="pw-footer">
        <span>共 {{ invoicePaged.total }} 张</span>
        <div class="pager-bar">
          <select v-model.number="invoicePageSize" class="pw-select" aria-label="每页发票数"><option v-for="size in [20,50,100]" :key="size" :value="size">{{ size }}</option></select>
          <button class="pw-btn" :disabled="invoicePaged.page <= 1" @click="invoicePage = invoicePaged.page - 1">上一页</button>
          <span>{{ invoicePaged.page }} / {{ invoicePaged.totalPages }}</span>
          <button class="pw-btn" :disabled="invoicePaged.page >= invoicePaged.totalPages" @click="invoicePage = invoicePaged.page + 1">下一页</button>
        </div>
      </footer>
    </UiTabsParts.Panel>

    <UiTabsParts.Panel value="ledger" class="stage-panel">
      <section class="pw-filterbar" aria-label="付款管理筛选">
        <div class="filter-inputs">
          <select v-model="statusFilter" class="pw-select" aria-label="核销状态"><option v-for="status in ['全部','待核销','部分支付','已支付','待补凭证']" :key="status">{{ status }}</option></select>
          <select v-model="projectFilter" class="pw-select" aria-label="筛选付款工地"><option value="">全部工地</option><option v-for="name in projectOptions" :key="name">{{ name }}</option></select>
          <PaymentPeriodFilter v-model:month="selectedMonth" v-model:search="searchQuery" month-label="筛选月份" search-label="搜索付款记录" />
          <label class="text-xs"><input v-model="allBooks" type="checkbox" /> 查看全部账本</label>
        </div>
      </section>
      <div class="pw-table-container">
        <table v-if="paged.total" class="pw-table">
          <thead><tr><th>付款日期</th><th>付款人 / 方式</th><th>分供方</th><th>使用工地</th><th class="text-right">实付合计</th><th class="text-right">已核销</th><th class="text-right">待核销金额</th><th>凭证状态</th><th>核销状态</th></tr></thead>
          <tbody><tr v-for="{ record, stats, voucher, status } in paged.items" :key="record.id" class="pw-row" @click="openRecordDrawer(record)">
            <td><button class="ui-focus text-brand" @click.stop="openRecordDrawer(record)">{{ record.date || record.dateRange || '查看明细' }}</button></td>
            <td>{{ [record.payer, effectivePaymentMethod(record)].filter(Boolean).join(' · ') || '—' }}</td>
            <td>{{ record.seller || '—' }}</td><td>{{ recordDisplayProject(record) }}</td>
            <td class="text-right ui-money">{{ formatMoney(record.total) }}</td><td class="text-right ui-money">{{ formatMoney(stats.allocatedTotal) }}</td>
            <td class="text-right ui-money">{{ formatMoney(stats.remainingPayment) }}</td><td>{{ voucher }}</td>
            <td><span class="status-pill" :class="status === '已支付' ? 'success' : status === '部分支付' ? 'warning' : 'neutral'">{{ status }}</span></td>
          </tr></tbody>
        </table>
        <PaymentLedgerEmpty v-else title="当前没有匹配的付款记录" description="可调整筛选条件，或在「导入清单与配图核对」中登记付款。" />
      </div>
      <footer class="pw-footer">
        <span>共 {{ paged.total }} 笔</span>
        <div class="pager-bar">
          <select v-model.number="pageSize" class="pw-select" aria-label="每页付款数"><option v-for="size in [20,50,100]" :key="size" :value="size">{{ size }}</option></select>
          <button class="pw-btn" :disabled="paged.page <= 1" @click="page = paged.page - 1">上一页</button>
          <span>{{ paged.page }} / {{ paged.totalPages }}</span>
          <button class="pw-btn" :disabled="paged.page >= paged.totalPages" @click="page = paged.page + 1">下一页</button>
        </div>
      </footer>
    </UiTabsParts.Panel>

    <UiTabsParts.Panel value="import" class="stage-panel">
    <PaymentImportWorkbench
      v-if="stageTab === 'import'"
      ref="importStudio"
      :existing-rows="paymentStore.rows"
      :period="batchPeriod"
      :saving="savingImport"
      @commit="handleImportCommit"
      @error="toastWarn($event)"
    >
      <template #tools>
        <label class="inline-flex items-center gap-1.5 text-xs text-slate-600 whitespace-nowrap">
          <span>清单期间</span>
          <input v-model="batchPeriod" class="pw-input w-36" placeholder="如：2026年四季度" />
        </label>
      </template>
    </PaymentImportWorkbench>
    </UiTabsParts.Panel>
    </UiTabsParts.Root>

    <UiModal.Root :model-value="!!selectedInvoice" @update:model-value="value => { if (!value) selectedInvoiceKey = '' }">
      <UiModal.Content class="ui-dialog ledger-detail-dialog z-51 flex flex-col overflow-hidden w-[92vw] max-w-[1280px] h-[86vh]">
        <UiModal.Title class="sr-only">发票详情</UiModal.Title>
        <InvoiceLedgerDetail v-if="selectedInvoice" :key="selectedInvoice.key" :entry="selectedInvoice" :version="invoiceStore.attachmentVersion"
          @select-entry="selectedInvoiceKey = $event" @close="selectedInvoiceKey = ''" />
      </UiModal.Content>
    </UiModal.Root>
    <BookkeepingDetailDrawer
      v-model:open="drawerOpen"
      :record="activeRecord"
      @save="saveDrawerRecord"
      @delete="deleteDrawerRecord"
    />
  </div>
</template>

<style scoped>
.stage-panel:not([hidden]) { display:flex; flex-direction:column; flex:1; min-height:0; }
.payment-workbench {
  flex: 1; min-width: 0; min-height: 0; height: 100%;
  display: flex; flex-direction: column; background: #ffffff; overflow: hidden;
}
.pw-topbar {
  min-height: 54px; padding: 8px 20px; border-bottom: 1px solid #e2e8f0;
  background: #ffffff; display: flex; align-items: center; justify-content: space-between;
  gap: 12px; flex-wrap: wrap; flex-shrink: 0;
}
.pw-left, .pw-right { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.pw-title { margin: 0; font-size: 16px; font-weight: 650; color: #0f172a; white-space: nowrap; }
.stage-segmented {
  display: inline-flex; padding: 3px; border-radius: 999px;
  background: #f1f5f9; border: 1px solid #e2e8f0;
}
.stage-segmented :deep(button) {
  height: 30px; padding: 0 14px; border: 0; border-radius: 999px;
  background: transparent; color: #475569; font-size: 12px; font-weight: 500;
  display: inline-flex; align-items: center; gap: 6px; white-space: nowrap;
}
.stage-segmented :deep([aria-selected="true"]) {
  background: #eff6ff; color: #1d4ed8; font-weight: 600;
}
.pw-filterbar {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 10px 20px; border-bottom: 1px solid #e2e8f0; background: #fafbfd;
  flex-wrap: wrap; flex-shrink: 0;
}
.filter-inputs { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.pw-input, .pw-select {
  height: 32px; padding: 0 9px; border-radius: 7px; border: 1px solid #cbd5e1;
  background: #ffffff; color: #0f172a; font-size: 12px;
}
.pw-input:focus { outline: none; border-color: #2563eb; }
.pw-btn {
  height: 33px; padding: 0 12px; border-radius: 7px; border: 1px solid #cbd5e1;
  background: #ffffff; color: #1e293b; font-size: 12px; font-weight: 550; white-space: nowrap;
}
.pw-btn:hover:not(:disabled) { background: #f8fafc; }
.pw-btn:disabled { opacity: 0.48; cursor: not-allowed; }
.pw-table-container {
  flex: 1; min-height: 0; width: 100%; overflow: auto;
  scrollbar-gutter: stable;
}
.pw-table {
  width: max-content; min-width: 100%; border-collapse: collapse;
  font-size: 12px; text-align: left;
}
.pw-table th {
  position: sticky; top: 0; z-index: 2; padding: 10px 12px;
  background: #f8fafc; border-bottom: 1px solid #e2e8f0;
  color: #64748b; font-weight: 550; white-space: nowrap;
}
.pw-table td {
  padding: 10px 12px; border-bottom: 1px solid #f1f5f9; vertical-align: top;
}
.pw-row { cursor: pointer; }
.pw-row:hover td { background: #f8fafc; }
.pw-footer {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 9px 20px; border-top: 1px solid #e2e8f0; background: #fafbfd;
  flex-wrap: wrap; flex-shrink: 0;
}
.pager-bar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
</style>
