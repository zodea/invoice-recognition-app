<script setup>
import { computed, nextTick, reactive, shallowRef, useTemplateRef } from 'vue';
import AppIcon from '../components/AppIcon.vue';
import ConfirmAction from '../components/ConfirmAction.vue';
import ExpenseAssignmentImport from '../components/ExpenseAssignmentImport.vue';
import PaymentImportReview from '../components/PaymentImportReview.vue';
import BookkeepingDetailDrawer from '../components/bookkeeping/BookkeepingDetailDrawer.vue';
import BookkeepingSummaryStrip from '../components/bookkeeping/BookkeepingSummaryStrip.vue';
import DailyLedgerStream from '../components/bookkeeping/DailyLedgerStream.vue';
import QuickEntryForm from '../components/bookkeeping/QuickEntryForm.vue';
import { useConfirmation } from '../composables/useConfirmation.js';
import { useDebouncedFilter } from '../composables/useDebouncedFilter.js';
import { fileHash } from '../lib/file-utils.js';
import { formatMoney } from '../lib/format.js';
import { getLedgerAttachment } from '../lib/ledger-attachments.js';
import {
  activePaymentAttachments,
  linkPaymentFile,
  paymentAttachmentItems,
} from '../lib/payment-attachments.js';
import { pickPaymentExportWriter } from '../lib/payment-evidence-export.js';
import { exportPaymentList } from '../lib/payment-list-export.js';
import { paymentStore, savePayments } from '../lib/payment-store.js';
import {
  buildDailyBookkeepingRecord,
  computeBookkeepingSummary,
  entryCategoryOf,
  filterBookkeepingRecords,
  groupRecordsByDate,
  isInflowPayment,
  loadBookkeepingPrefs,
  recentProjectsList,
  recordDisplayProject,
  recordStatusCapsule,
  saveBookkeepingPrefs,
} from '../lib/bookkeeping.js';
import { directory } from '../lib/expense-directory.js';
import { toast, toastError, toastInfo, toastWarn } from '../lib/toast.js';

const props = defineProps({
  active: { type: Boolean, default: true },
});

const importReviewRef = useTemplateRef('importReview');
const { confirmation, requestConfirmation, answerConfirmation } = useConfirmation();

const prefs = reactive(loadBookkeepingPrefs());
const subMode = shallowRef('daily');
const statusFilter = shallowRef('all');
const selectedMonth = shallowRef('');
const searchQuery = shallowRef('');
const { applied: appliedSearch } = useDebouncedFilter(searchQuery);

const savingEntry = shallowRef(false);
const exporting = shallowRef(false);
const batchPeriod = shallowRef('');
const selectedBatchIds = shallowRef([]);
const batchTargetStatus = shallowRef('已报销');

const drawerOpen = shallowRef(false);
const activeRecordId = shallowRef('');

function todayIso() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
const today = todayIso();

const activeRecord = computed(() => paymentStore.rows.find(r => r.id === activeRecordId.value) || null);

const recentProjects = computed(() =>
  recentProjectsList(directory.projects, prefs.recentProjects, paymentStore.rows)
);

const historicalPayers = computed(() => [
  ...new Set(paymentStore.rows.map(r => r?.payer).filter(Boolean)),
]);

const monthLabel = computed(() => {
  if (!selectedMonth.value) return '累计';
  const [, m] = selectedMonth.value.split('-');
  return `${Number(m)}月`;
});

const summary = computed(() =>
  computeBookkeepingSummary(paymentStore.rows, { month: selectedMonth.value })
);

const filteredList = computed(() =>
  filterBookkeepingRecords(paymentStore.rows, {
    month: selectedMonth.value,
    filter: statusFilter.value,
    query: appliedSearch.value,
  })
);

const dateGroups = computed(() => groupRecordsByDate(filteredList.value));

const flatSheetRows = computed(() =>
  filteredList.value.flatMap(r => {
    const lines = r.lines?.length ? r.lines : [{ purpose: r.purpose || '', lineAmount: r.total }];
    return lines.map((line, idx) => ({
      rowKey: `${r.id}|${idx}`,
      isFirst: idx === 0,
      record: r,
      line,
    }));
  })
);

function persistPrefsPatch(patch) {
  const next = saveBookkeepingPrefs({ ...prefs, ...patch });
  Object.assign(prefs, next);
}

async function handleQuickSubmit({ draft, evidenceCandidate, onSuccess }) {
  savingEntry.value = true;
  try {
    const record = buildDailyBookkeepingRecord(draft);
    const nextRows = [record, ...paymentStore.rows];
    savePayments(nextRows);

    if (evidenceCandidate?.file) {
      try {
        const changes = await linkPaymentFile(record, evidenceCandidate, '付款凭证');
        savePayments(
          paymentStore.rows.map(r =>
            r.id === record.id ? { ...r, ...changes, evidenceConfirmed: true } : r
          )
        );
      } catch (attErr) {
        toastWarn('记录已保存，但凭证附件保存未完成：' + (attErr?.message || attErr));
      }
    }

    const updatedRecent =
      draft.kind === 'site_expense' && draft.project
        ? [draft.project, ...prefs.recentProjects.filter(p => p !== draft.project)].slice(0, 2)
        : prefs.recentProjects;
    persistPrefsPatch({
      recentProjects: updatedRecent,
      lastPayer: draft.payer || prefs.lastPayer,
      lastPaymentMethod: draft.paymentMethod || prefs.lastPaymentMethod,
    });

    activeRecordId.value = record.id;
    onSuccess?.();
    toast('已记一笔流水');
  } catch (err) {
    toastError(err?.message || String(err));
  } finally {
    savingEntry.value = false;
  }
}

function openRecordDrawer(record) {
  if (!record?.id) return;
  activeRecordId.value = record.id;
  drawerOpen.value = true;
}

function saveDrawerRecord(updated) {
  savePayments(paymentStore.rows.map(r => (r.id === updated.id ? { ...updated } : r)));
}

async function deleteDrawerRecord(record) {
  if (!record) return;
  const ok = await requestConfirmation(
    '删除记账记录',
    `确认删除「${record.date || ''} ${record.seller || ''} ¥${formatMoney(record.total)}」吗？`,
    '确认删除'
  );
  if (!ok) return;
  drawerOpen.value = false;
  savePayments(paymentStore.rows.filter(r => r.id !== record.id));
  toastInfo('已删除该笔记录');
}

async function handleBatchCommit(entries) {
  if (savingEntry.value) return;
  savingEntry.value = true;
  try {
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
      const merge = items => [...new Map([...(items || []), ...plan].map(p => [p.hash, p])).values()];
      const row = prior || record;
      next.set(record.id, plan.length ? { ...row, evidenceSelection: merge(row.evidenceSelection), pendingCopies: merge(row.pendingCopies) } : row);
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
        savePayments(paymentStore.rows.map(r => (r.id === job.id ? { ...r, ...changes } : r)));
      } catch {
        failed++;
      }
    }
    toast(`已保存清单：新增 ${additions} 笔，关联 ${jobs.length - failed} 份附件${failed ? `（${failed} 份待补存）` : ''}`);
  } catch (err) {
    toastError(err?.message || String(err));
  } finally {
    savingEntry.value = false;
  }
}

function applyBatchReimbursement() {
  const ids = new Set(selectedBatchIds.value);
  if (!ids.size) return;
  let changed = 0;
  savePayments(
    paymentStore.rows.map(r => {
      if (!ids.has(r.id) || isInflowPayment(r) || r.linkedLedgerKey) return r;
      changed++;
      return { ...r, reimbursement: batchTargetStatus.value };
    })
  );
  selectedBatchIds.value = [];
  toastInfo(`已将 ${changed} 笔记录设为${batchTargetStatus.value}`);
}

async function exportCurrentList() {
  if (exporting.value) return;
  const selectedSet = new Set(selectedBatchIds.value);
  const baseRecords = selectedSet.size
    ? filteredList.value.filter(r => selectedSet.has(r.id))
    : filteredList.value.filter(r => !isInflowPayment(r) && entryCategoryOf(r) !== 'personal_expense' || statusFilter.value === 'personal');
  if (!baseRecords.length) {
    toastWarn('当前筛选下没有可导出的支出记录');
    return;
  }
  exporting.value = true;
  try {
    const write = await pickPaymentExportWriter();
    if (!write) return;
    const result = await exportPaymentList(
      baseRecords,
      async record => {
        const items = paymentAttachmentItems(record, await getLedgerAttachment('payment:' + record.id));
        if (record.duplicateAttachmentHashes?.length) {
          for (const item of items) item.hash ||= await fileHash(item.blob);
        }
        return activePaymentAttachments(record, items);
      },
      write
    );
    toast(`已导出 ${result.filename}（共 ${baseRecords.length} 笔，${result.fileCount} 份凭证副本）`);
  } catch (err) {
    toastError('导出未完成：' + (err?.message || err));
  } finally {
    exporting.value = false;
  }
}

async function openExternalFilesOrRecord(files, id) {
  if (files?.length) {
    subMode.value = 'batch';
    await nextTick();
    return importReviewRef.value?.prepare(files);
  }
  if (id) {
    const found = paymentStore.rows.find(r => r.id === id);
    if (found) openRecordDrawer(found);
  }
}

defineExpose({ openExternalFilesOrRecord });
</script>

<template>
  <div class="bookkeeping-shell">
    <ConfirmAction v-if="confirmation" :request="confirmation" @answer="answerConfirmation" />

    <!-- 顶部统一极简工作栏 -->
    <header class="bk-topbar">
      <div class="topbar-left">
        <h1 class="topbar-title">记账与付款</h1>
        <div class="mode-pills" role="tablist" aria-label="视图模式">
          <button type="button" role="tab" :aria-selected="subMode === 'daily'" :class="{ active: subMode === 'daily' }" @click="subMode = 'daily'">按日流水</button>
          <button type="button" role="tab" :aria-selected="subMode === 'batch'" :class="{ active: subMode === 'batch' }" @click="subMode = 'batch'">清单与导表</button>
        </div>
      </div>

      <div class="topbar-right">
        <div class="month-box">
          <input v-model="selectedMonth" type="month" class="topbar-input ui-money w-34" aria-label="按月份筛选" />
          <button v-if="selectedMonth" type="button" class="clear-month" title="查看全部月份" @click="selectedMonth = ''">全部</button>
        </div>
        <div class="search-box">
          <input v-model="searchQuery" type="search" placeholder="搜索收款方、材料、付款人…" class="topbar-input w-54" aria-label="搜索记账流水" />
        </div>
        <button type="button" class="export-btn" :disabled="exporting || !filteredList.length" @click="exportCurrentList">
          {{ exporting ? '导出中…' : '导出清单' }}
        </button>
      </div>
    </header>

    <!-- 扁平留白统计与状态筛选胶囊条 -->
    <BookkeepingSummaryStrip
      v-model:filter="statusFilter"
      :summary="summary"
      :month-label="monthLabel"
    />

    <!-- 视图一：按日流水（舒展双栏：左快速记账 + 右按日流水） -->
    <div v-show="subMode === 'daily'" class="daily-workspace">
      <QuickEntryForm
        :active="active && subMode === 'daily' && !drawerOpen"
        :recent-projects="recentProjects"
        :default-payer="prefs.lastPayer"
        :default-payment-method="prefs.lastPaymentMethod"
        :historical-payers="historicalPayers"
        :saving="savingEntry"
        @submit="handleQuickSubmit"
      />
      <DailyLedgerStream
        :groups="dateGroups"
        :active-id="drawerOpen ? activeRecordId : ''"
        :today="today"
        :has-any-records="paymentStore.rows.length > 0"
        @select="openRecordDrawer"
        @reset-filter="statusFilter = 'all'; searchQuery = ''; selectedMonth = ''"
      />
    </div>

    <!-- 视图二：清单导表与批量核对（日期/表头/数字强制不换行，底部支持横向滑动条） -->
    <div v-if="subMode === 'batch'" class="batch-mode-pane">
      <PaymentImportReview
        ref="importReview"
        :existing-rows="paymentStore.rows"
        :period="batchPeriod"
        :saving="savingEntry"
        @commit="handleBatchCommit"
        @error="toastWarn($event)"
      >
        <template #tools>
          <label class="inline-period">
            <span>报销期间</span>
            <input v-model="batchPeriod" class="topbar-input w-36" placeholder="如：2026年四季度" />
          </label>
          <ExpenseAssignmentImport compact />
        </template>

        <template #records>
          <section class="batch-sheet-card" aria-label="全部记账与垫资明细表">
            <div class="batch-action-bar">
              <label class="batch-check">
                <input
                  type="checkbox"
                  :disabled="!filteredList.length"
                  :checked="filteredList.length > 0 && filteredList.every(r => selectedBatchIds.includes(r.id))"
                  @change="selectedBatchIds = $event.target.checked ? filteredList.map(r => r.id) : []"
                />
                <span>全选当前 {{ filteredList.length }} 笔</span>
              </label>
              <select v-model="batchTargetStatus" class="topbar-input w-26">
                <option>未报销</option>
                <option>已报销</option>
                <option>未核对</option>
              </select>
              <button type="button" class="export-btn" :disabled="!selectedBatchIds.length" @click="applyBatchReimbursement">
                批量设为{{ batchTargetStatus }} ({{ selectedBatchIds.length }})
              </button>
              <span class="batch-count ui-money">共 {{ filteredList.length }} 笔 · 展开 {{ flatSheetRows.length }} 行材料明细</span>
            </div>

            <div v-if="flatSheetRows.length" class="sheet-scroll-wrap" tabindex="0" aria-label="明细表格，底部可左右滑动">
              <table class="sheet-table">
                <thead>
                  <tr>
                    <th class="col-check">选</th>
                    <th class="col-nowrap">下单日期</th>
                    <th class="col-nowrap">付款人</th>
                    <th class="col-seller">收款名称</th>
                    <th class="col-project">使用工地</th>
                    <th class="col-purpose">材料或费用名称</th>
                    <th class="col-nowrap text-center">单位</th>
                    <th class="col-nowrap text-right">数量</th>
                    <th class="col-nowrap text-right">单价</th>
                    <th class="col-nowrap text-right">明细金额</th>
                    <th class="col-nowrap text-right">实付合计</th>
                    <th class="col-nowrap">状态</th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="row in flatSheetRows"
                    :key="row.rowKey"
                    class="sheet-row"
                    @click="openRecordDrawer(row.record)"
                  >
                    <td class="col-check" @click.stop>
                      <input
                        v-if="row.isFirst"
                        v-model="selectedBatchIds"
                        type="checkbox"
                        :value="row.record.id"
                        aria-label="选择此笔记录"
                      />
                    </td>
                    <td class="col-nowrap ui-money text-slate-600">
                      {{ row.isFirst ? (row.record.date || row.record.dateRange || '-') : '' }}
                    </td>
                    <td class="col-nowrap">
                      {{ row.isFirst ? (row.record.payer || '-') : '' }}
                    </td>
                    <td class="col-seller font-medium text-slate-800">
                      {{ row.isFirst ? (row.record.seller || '-') : '' }}
                    </td>
                    <td class="col-project text-slate-600">
                      {{ row.isFirst ? recordDisplayProject(row.record) : '' }}
                    </td>
                    <td class="col-purpose">
                      {{ row.line.purpose || '-' }}
                    </td>
                    <td class="col-nowrap text-center text-slate-500">
                      {{ row.line.unit || '-' }}
                    </td>
                    <td class="col-nowrap text-right ui-money text-slate-600">
                      {{ row.line.quantity !== '' && row.line.quantity != null ? row.line.quantity : '-' }}
                    </td>
                    <td class="col-nowrap text-right ui-money text-slate-600">
                      {{ row.line.unitPrice !== '' && row.line.unitPrice != null ? formatMoney(row.line.unitPrice) : '-' }}
                    </td>
                    <td class="col-nowrap text-right ui-money">
                      {{ row.line.lineAmount !== '' && row.line.lineAmount != null ? formatMoney(row.line.lineAmount) : '-' }}
                    </td>
                    <td class="col-nowrap text-right ui-money font-semibold" :class="{ 'text-emerald-700': isInflowPayment(row.record) }">
                      {{ row.isFirst ? ((isInflowPayment(row.record) ? '+' : '') + formatMoney(row.record.total)) : '' }}
                    </td>
                    <td class="col-nowrap">
                      <span
                        v-if="row.isFirst && recordStatusCapsule(row.record)"
                        class="table-capsule"
                        :class="'tone-' + recordStatusCapsule(row.record).tone"
                      >
                        {{ recordStatusCapsule(row.record).label }}
                      </span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div v-else class="py-16 text-center text-xs text-slate-400">暂无符合筛选条件的记录</div>
          </section>
        </template>
      </PaymentImportReview>
    </div>

    <!-- 右侧滑出式核对抽屉 -->
    <BookkeepingDetailDrawer
      v-model:open="drawerOpen"
      :record="activeRecord"
      @save="saveDrawerRecord"
      @delete="deleteDrawerRecord"
    />
  </div>
</template>

<style scoped>
.bookkeeping-shell {
  flex: 1;
  min-width: 0;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: #ffffff;
  overflow: hidden;
}
.bk-topbar {
  min-height: 54px;
  padding: 8px 24px;
  border-bottom: 1px solid #e2e8f0;
  background: #ffffff;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  flex-shrink: 0;
}
.topbar-left,
.topbar-right {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.topbar-title {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
  color: #0f172a;
  white-space: nowrap;
}
.mode-pills {
  display: inline-flex;
  padding: 3px;
  border-radius: 999px;
  background: #f1f5f9;
  border: 1px solid #e2e8f0;
}
.mode-pills button {
  height: 28px;
  padding: 0 13px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: #475569;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}
.mode-pills button.active {
  background: #eff6ff;
  color: #1d4ed8;
  font-weight: 600;
}
.month-box {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.clear-month {
  height: 32px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid #e2e8f0;
  background: #f8fafc;
  color: #475569;
  font-size: 12px;
  white-space: nowrap;
}
.topbar-input {
  height: 33px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid #cbd5e1;
  background: #ffffff;
  color: #0f172a;
  font-size: 12px;
}
.topbar-input:focus {
  outline: none;
  border-color: #2563eb;
}
.export-btn {
  height: 33px;
  padding: 0 13px;
  border-radius: 7px;
  border: 1px solid #cbd5e1;
  background: #ffffff;
  color: #1e293b;
  font-size: 12px;
  font-weight: 550;
  white-space: nowrap;
}
.export-btn:hover:not(:disabled) {
  background: #f8fafc;
  border-color: #94a3b8;
}
.export-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.daily-workspace {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}
.batch-mode-pane {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 24px 20px;
  display: flex;
  flex-direction: column;
}
.inline-period {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #475569;
  white-space: nowrap;
}
.batch-sheet-card {
  display: flex;
  flex-direction: column;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  background: #ffffff;
  overflow: hidden;
  min-height: 0;
}
.batch-action-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-bottom: 1px solid #e2e8f0;
  background: #fafbfd;
  flex-wrap: wrap;
}
.batch-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #334155;
  white-space: nowrap;
  cursor: pointer;
}
.batch-count {
  margin-left: auto;
  font-size: 12px;
  color: #64748b;
  white-space: nowrap;
}
.sheet-scroll-wrap {
  width: 100%;
  overflow-x: auto;
  overflow-y: auto;
  max-height: calc(100dvh - 280px);
  scrollbar-gutter: stable;
}
.sheet-table {
  width: max-content;
  min-width: 100%;
  border-collapse: collapse;
  font-size: 12px;
  text-align: left;
}
.sheet-table th {
  position: sticky;
  top: 0;
  z-index: 2;
  padding: 10px 12px;
  background: #f8fafc;
  border-bottom: 1px solid #e2e8f0;
  color: #64748b;
  font-weight: 550;
  white-space: nowrap;
}
.sheet-table td {
  padding: 10px 12px;
  border-bottom: 1px solid #f1f5f9;
  vertical-align: top;
}
.sheet-row {
  cursor: pointer;
}
.sheet-row:hover td {
  background: #f8fafc;
}
.col-check {
  width: 36px;
  white-space: nowrap;
}
.col-nowrap {
  white-space: nowrap;
}
.col-seller {
  min-width: 170px;
  max-width: 240px;
  white-space: normal;
  line-height: 1.45;
}
.col-project {
  min-width: 120px;
  max-width: 180px;
  white-space: normal;
  line-height: 1.45;
}
.col-purpose {
  min-width: 200px;
  max-width: 300px;
  white-space: normal;
  line-height: 1.45;
}
.table-capsule {
  display: inline-flex;
  align-items: center;
  height: 21px;
  padding: 0 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 550;
  white-space: nowrap;
}
.table-capsule.tone-warn { background: #fffbeb; color: #b45309; }
.table-capsule.tone-ok { background: #ecfdf5; color: #047857; }
.table-capsule.tone-brand { background: #eff6ff; color: #1d4ed8; }
.table-capsule.tone-danger { background: #fff1f2; color: #be123c; }
.table-capsule.tone-neutral { background: #f1f5f9; color: #475569; }
@media (max-width: 960px) {
  .bk-topbar { padding: 8px 14px; }
  .daily-workspace {
    flex-direction: column;
    overflow-y: auto;
  }
  .batch-mode-pane { padding: 10px 14px; }
}
</style>
