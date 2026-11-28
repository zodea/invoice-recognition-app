<script setup lang="ts">
import { computed, reactive, shallowRef } from 'vue';
import ConfirmAction from '../components/ConfirmAction.vue';
import BookkeepingDetailDrawer from '../components/bookkeeping/BookkeepingDetailDrawer.vue';
import BookkeepingSummaryStrip from '../components/bookkeeping/BookkeepingSummaryStrip.vue';
import DailyLedgerStream from '../components/bookkeeping/DailyLedgerStream.vue';
import QuickEntryForm from '../components/bookkeeping/QuickEntryForm.vue';
import { useConfirmation } from '../composables/useConfirmation.ts';
import { useDebouncedFilter } from '../composables/useDebouncedFilter.ts';
import {
  dailyJournalStore,
  saveDailyJournal,
  transferJournalRecordsToPayments,
} from '../lib/daily-journal-store.ts';
import { directory } from '../lib/expense-directory.ts';
import { fileHash } from '../lib/file-utils.ts';
import { formatMoney } from '../lib/format.ts';
import { flushLocalData } from '../lib/local-data.ts';
import { getLedgerAttachment, saveLedgerAttachmentIfMissing } from '../lib/ledger-attachments.ts';
import {
  activePaymentAttachments,
  linkPaymentFile,
  paymentAttachmentItems,
} from '../lib/payment-attachments.ts';
import { pickPaymentExportWriter } from '../lib/payment-evidence-export.ts';
import { exportPaymentList } from '../lib/payment-list-export.ts';
import { paymentStore, savePayments } from '../lib/payment-store.ts';
import {
  buildDailyBookkeepingRecord,
  computeBookkeepingSummary,
  filterBookkeepingRecords,
  groupRecordsByDate,
  isInflowPayment,
  loadBookkeepingPrefs,
  paginateRecords,
  recentProjectsList,
  saveBookkeepingPrefs,
} from '../lib/bookkeeping.ts';
import { toast, toastError, toastInfo, toastWarn } from '../lib/toast.ts';

import type { PaymentRow, QuickEntrySubmission } from '../lib/payment-types.ts';
withDefaults(defineProps<{active?:boolean}>(),{active:true});
defineEmits<{openPaymentsTab:[]}>();

const { confirmation, requestConfirmation, answerConfirmation } = useConfirmation();

const prefs = reactive(loadBookkeepingPrefs());
const statusFilter = shallowRef('all');

function currentMonthIso() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}
function todayIso() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

const today = todayIso();
const selectedMonth = shallowRef(currentMonthIso()); // 每日记账默认聚焦本月，清爽不杂乱
const searchQuery = shallowRef('');
const { applied: appliedSearch } = useDebouncedFilter(searchQuery);

const page = shallowRef(1);
const pageSize = shallowRef(20);
const savingEntry = shallowRef(false);
const exporting = shallowRef(false);

const drawerOpen = shallowRef(false);
const activeRecordId = shallowRef('');

const activeRecord = computed(
  () => dailyJournalStore.rows.find(r => r.id === activeRecordId.value) || null
);

const recentProjects = computed(() =>
  recentProjectsList(directory.projects, prefs.recentProjects, [
    ...dailyJournalStore.rows,
    ...paymentStore.rows,
  ])
);

const historicalPayers = computed(() => [
  ...new Set(
    [...dailyJournalStore.rows, ...paymentStore.rows].map(r => r?.payer).filter((payer):payer is string => Boolean(payer))
  ),
]);

const monthLabel = computed(() => {
  if (!selectedMonth.value) return '累计';
  const [, m] = selectedMonth.value.split('-');
  return `${Number(m)}月`;
});

const summary = computed(() =>
  computeBookkeepingSummary(dailyJournalStore.rows, { month: selectedMonth.value })
);

const filteredList = computed(() =>
  filterBookkeepingRecords(dailyJournalStore.rows, {
    month: selectedMonth.value,
    filter: statusFilter.value,
    query: appliedSearch.value,
  })
);

const paged = computed(() =>
  paginateRecords(filteredList.value, page.value, pageSize.value)
);

const dateGroups = computed(() => groupRecordsByDate(paged.value.items));

const untransferredExpenseRows = computed(() =>
  filteredList.value.filter(r => !isInflowPayment(r) && !r.transferredPaymentId)
);

function persistPrefsPatch(patch:Parameters<typeof saveBookkeepingPrefs>[0]) {
  const next = saveBookkeepingPrefs({ ...prefs, ...patch });
  Object.assign(prefs, next);
}

async function handleQuickSubmit({ draft, evidenceCandidate, onSuccess }:QuickEntrySubmission) {
  savingEntry.value = true;
  try {
    const record = buildDailyBookkeepingRecord(draft);
    saveDailyJournal([record, ...dailyJournalStore.rows]);

    if (evidenceCandidate?.file) {
      try {
        const changes = await linkPaymentFile(record, evidenceCandidate, '付款凭证');
        saveDailyJournal(
          dailyJournalStore.rows.map(r =>
            r.id === record.id ? { ...r, ...changes, evidenceConfirmed: true } : r
          )
        );
      } catch (attErr) {
        toastWarn('速记已保存，但原件保存未完成：' + (attErr instanceof Error ? attErr.message : attErr));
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

    page.value = 1;
    activeRecordId.value = record.id;
    await flushLocalData();
    onSuccess?.();
    toast('已记录今日流水');
  } catch (err) {
    toastError(err instanceof Error ? err.message : String(err));
  } finally {
    savingEntry.value = false;
  }
}

function openRecordDrawer(record:PaymentRow) {
  if (!record?.id) return;
  activeRecordId.value = record.id;
  drawerOpen.value = true;
}

function saveDrawerRecord(updated:PaymentRow) {
  saveDailyJournal(dailyJournalStore.rows.map(r => (r.id === updated.id ? { ...updated } : r)));
}

async function deleteDrawerRecord(record:PaymentRow) {
  if (!record) return;
  const ok = await requestConfirmation(
    '删除每日记账',
    `确认删除「${record.date || ''} ${record.seller || ''} ¥${formatMoney(record.total)}」吗？`,
    '确认删除'
  );
  if (!ok) return;
  drawerOpen.value = false;
  saveDailyJournal(dailyJournalStore.rows.filter(r => r.id !== record.id));
  toastInfo('已删除该笔记录');
}

async function transferToPayments(targetRecords:PaymentRow[]) {
  const ids = targetRecords.map(r => r.id);
  if (!ids.length) return;
  const ok = await requestConfirmation(
    '转入付款与报销台账',
    `将 ${ids.length} 笔日常记账归档转入「付款与报销」等待报销核对？原件会自动保留且不会重复计算工地费用。`,
    '确认转入'
  );
  if (!ok) return;

  const { nextJournal, nextPayments, transferred } = transferJournalRecordsToPayments(
    ids,
    dailyJournalStore.rows,
    paymentStore.rows
  );

  // 若 ID 发生重映射，同步原件引用
  for (const item of transferred) {
    const originId = ids.find(orig => `from_${orig}` === item.id);
    if (originId) {
      const att = await getLedgerAttachment('payment:' + originId);
      if (att?.blob) {
        await saveLedgerAttachmentIfMissing('payment:' + item.id, att.blob, {
          hash: att.hash,
          kind: att.kind || '付款凭证',
        });
      }
    }
  }

  try {
    savePayments(nextPayments);
    saveDailyJournal(nextJournal);
    await flushLocalData();
  } catch (error) {
    toastError('转入结果尚未保存：'+(error instanceof Error ? error.message : String(error)));
    return;
  }
  drawerOpen.value = false;
  toast(`已转入 ${transferred.length} 笔至「付款与报销」`);
}

async function exportJournal() {
  if (exporting.value) return;
  const rows = filteredList.value.filter(r => !isInflowPayment(r));
  if (!rows.length) {
    toastWarn('当前筛选下没有可导出的支出流水');
    return;
  }
  exporting.value = true;
  try {
    const write = await pickPaymentExportWriter();
    if (!write) return;
    const result = await exportPaymentList(
      rows,
      async record => {
        const items = paymentAttachmentItems(record, await getLedgerAttachment('payment:' + record.id));
        if (record.duplicateAttachmentHashes?.length) {
          for (const item of items) item.hash ||= await fileHash(item.blob);
        }
        return activePaymentAttachments(record, items);
      },
      write
    );
    toast(`已导出每日记账清单：${result.filename}`);
  } catch (err) {
    toastError('导出失败：' + (err instanceof Error ? err.message : err));
  } finally {
    exporting.value = false;
  }
}
</script>

<template>
  <div class="journal-shell">
    <ConfirmAction v-if="confirmation" :request="confirmation" @answer="answerConfirmation" />

    <!-- 顶部栏：专注每日随手记，与历史 Excel 清单彻底分开 -->
    <header class="journal-topbar">
      <div class="topbar-left">
        <h1 class="topbar-title">每日记账</h1>
        <span class="topbar-sub">随手记当日开支与备用金 · 独立于批量导入的报销清单</span>
      </div>

      <div class="topbar-right">
        <div class="month-box">
          <input v-model="selectedMonth" type="month" class="topbar-input ui-money w-34" aria-label="按月份查看" @change="page = 1" />
          <button v-if="selectedMonth" type="button" class="clear-btn" @click="selectedMonth = ''; page = 1">全部月份</button>
        </div>
        <input
          v-model="searchQuery"
          type="search"
          placeholder="搜索收款方、材料、付款人…"
          class="topbar-input w-50"
          aria-label="搜索每日记账"
          @input="page = 1"
        />
        <button
          v-if="untransferredExpenseRows.length"
          type="button"
          class="topbar-btn"
          @click="transferToPayments(untransferredExpenseRows)"
        >
          归档转入付款台账 ({{ untransferredExpenseRows.length }})
        </button>
        <button type="button" class="topbar-btn" :disabled="exporting || !filteredList.length" @click="exportJournal">
          {{ exporting ? '导出中…' : '导出速记账单' }}
        </button>
      </div>
    </header>

    <BookkeepingSummaryStrip
      :filter="statusFilter"
      :summary="summary"
      :month-label="monthLabel"
      @update:filter="statusFilter = $event; page = 1"
    />

    <div class="journal-workspace">
      <QuickEntryForm
        :active="active && !drawerOpen"
        :recent-projects="recentProjects"
        :default-payer="prefs.lastPayer"
        :default-payment-method="prefs.lastPaymentMethod"
        :historical-payers="historicalPayers"
        :saving="savingEntry"
        @submit="handleQuickSubmit"
      />

      <div class="stream-column">
        <DailyLedgerStream
          :groups="dateGroups"
          :active-id="drawerOpen ? activeRecordId : ''"
          :today="today"
          :has-any-records="dailyJournalStore.rows.length > 0"
          @select="openRecordDrawer"
          @reset-filter="statusFilter = 'all'; searchQuery = ''; selectedMonth = ''; page = 1"
        />

        <!-- 底部分页条 -->
        <footer v-if="filteredList.length > 0" class="journal-pager">
          <span class="ui-money text-xs text-slate-500">共 {{ paged.total }} 笔流水</span>
          <div class="pager-controls">
            <label class="text-xs text-slate-500 flex items-center gap-1.5">
              <span>每页</span>
              <select v-model.number="pageSize" class="pager-select" @change="page = 1">
                <option :value="20">20</option>
                <option :value="50">50</option>
                <option :value="100">100</option>
              </select>
            </label>
            <button type="button" class="pager-btn" :disabled="paged.page <= 1" @click="page = paged.page - 1">上一页</button>
            <span class="ui-money text-xs text-slate-600">{{ paged.page }} / {{ paged.totalPages }}</span>
            <button type="button" class="pager-btn" :disabled="paged.page >= paged.totalPages" @click="page = paged.page + 1">下一页</button>
          </div>
        </footer>
      </div>
    </div>

    <BookkeepingDetailDrawer
      v-model:open="drawerOpen"
      :record="activeRecord"
      allow-transfer-to-payment
      @save="saveDrawerRecord"
      @delete="deleteDrawerRecord"
      @transfer-to-payment="transferToPayments([$event])"
    />
  </div>
</template>

<style scoped>
.journal-shell {
  flex: 1; min-width: 0; min-height: 0; height: 100%;
  display: flex; flex-direction: column; background: #ffffff; overflow: hidden;
}
.journal-topbar {
  min-height: 54px; padding: 8px 24px; border-bottom: 1px solid #e2e8f0;
  background: #ffffff; display: flex; align-items: center; justify-content: space-between;
  gap: 12px; flex-wrap: wrap; flex-shrink: 0;
}
.topbar-left, .topbar-right { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.topbar-title { margin: 0; font-size: 16px; font-weight: 650; color: #0f172a; white-space: nowrap; }
.topbar-sub { font-size: 12px; color: #64748b; }
.month-box { display: inline-flex; align-items: center; gap: 4px; }
.clear-btn { height: 32px; padding: 0 9px; border-radius: 6px; border: 1px solid #e2e8f0; background: #f8fafc; color: #475569; font-size: 12px; white-space: nowrap; }
.topbar-input { height: 33px; padding: 0 10px; border-radius: 7px; border: 1px solid #cbd5e1; background: #ffffff; color: #0f172a; font-size: 12px; }
.topbar-input:focus { outline: none; border-color: #2563eb; }
.topbar-btn { height: 33px; padding: 0 12px; border-radius: 7px; border: 1px solid #cbd5e1; background: #ffffff; color: #1e293b; font-size: 12px; font-weight: 550; white-space: nowrap; }
.topbar-btn:hover:not(:disabled) { background: #f8fafc; border-color: #94a3b8; }
.topbar-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.journal-workspace { flex: 1; min-height: 0; display: flex; overflow: hidden; }
.stream-column { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
.journal-pager {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 8px 24px; border-top: 1px solid #e2e8f0; background: #fafbfd; flex-shrink: 0;
}
.pager-controls { display: flex; align-items: center; gap: 8px; }
.pager-select { height: 28px; padding: 0 6px; border-radius: 6px; border: 1px solid #cbd5e1; background: #ffffff; font-size: 12px; }
.pager-btn { height: 28px; padding: 0 10px; border-radius: 6px; border: 1px solid #cbd5e1; background: #ffffff; color: #334155; font-size: 12px; white-space: nowrap; }
.pager-btn:disabled { opacity: 0.45; cursor: not-allowed; }
@media (max-width: 960px) {
  .journal-workspace { flex-direction: column; overflow-y: auto; }
}
</style>
