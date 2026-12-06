<script setup lang="ts">
import { computed, defineAsyncComponent, shallowRef, watch } from 'vue';
import { UiTabsParts } from '../components/ui/tabs'
import ReimbursementReceiptPanel from '../components/bookkeeping/ReimbursementReceiptPanel.vue'
import { inferPaymentAccountBook } from '../lib/account-book.ts'
import { hasPaymentInvoiceLink } from '../lib/payment-invoice-links.ts'
import { isExpenseRow } from '../lib/reimbursement-receipts.ts'
import { commitChanges, type StoreChange } from '../lib/app-storage.ts'
import PaymentPeriodFilter from '../components/bookkeeping/PaymentPeriodFilter.vue'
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
import { summarizeDailyJournal } from '../lib/ledger-metrics.ts';
import { directory, resolveArchiveName } from '../lib/expense-directory.ts';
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
  filterBookkeepingRecords,
  effectivePaymentMethod, planBatchReimbursement, recordDisplayProject, checkReimbursementEligibility,
  groupRecordsByDate,
  isInflowPayment,
  bookkeepingPrefs as prefs,
  paginateRecords,
  recentProjectsList,
  saveBookkeepingPrefs,
} from '../lib/bookkeeping.ts';
import { toast, toastError, toastInfo, toastWarn } from '../lib/toast.ts';

import type { PaymentRow, QuickEntrySubmission } from '../lib/payment-types.ts';
withDefaults(defineProps<{active?:boolean}>(),{active:true});
defineEmits<{openPaymentsTab:[]}>();

const { confirmation, requestConfirmation, answerConfirmation } = useConfirmation();

const tabs = [
  { value: 'journal', label: '每日记账' }, { value: 'reimburse', label: '个人报销明细' }, { value: 'receipts', label: '收款登记' },
] as const;
type Stage = typeof tabs[number]['value'];
const stage = shallowRef<Stage>('journal');
function setStage(value: unknown) {
  const tab = tabs.find(item => item.value === value);
  if (tab) stage.value = tab.value;
}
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
watch([selectedMonth, searchQuery], () => { page.value = 1 });
const savingEntry = shallowRef(false);
const exporting = shallowRef(false);

const drawerOpen = shallowRef(false);
const activeRecordId = shallowRef('');

const drawerSource = shallowRef<'journal' | 'payment'>('journal');
const drawerStore = computed(() => drawerSource.value === 'journal' ? dailyJournalStore : paymentStore);
const activeRecord = computed(
  () => drawerStore.value.rows.find(r => r.id === activeRecordId.value) || null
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
  summarizeDailyJournal(dailyJournalStore.rows, selectedMonth.value)
);

const filteredList = computed(() =>
  filterBookkeepingRecords(dailyJournalStore.rows, {
    month: selectedMonth.value,
    filter: statusFilter.value,
    resolveProject: name => resolveArchiveName('projects', name),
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
  saveBookkeepingPrefs({ ...prefs, ...patch });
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
  drawerSource.value = paymentRows.value.has(record) ? 'payment' : 'journal';
  activeRecordId.value = record.id;
  drawerOpen.value = true;
}

function saveDrawerRecord(updated:PaymentRow, onError:(message:string) => void) {
  try {
    const save = drawerSource.value === 'journal' ? saveDailyJournal : savePayments;
    save(drawerStore.value.rows.map(row => row.id === updated.id ? { ...updated } : row));
  } catch (error) { onError(error instanceof Error ? error.message : String(error)); }
}

async function deleteDrawerRecord(record:PaymentRow) {
  if (!record) return;
  const ok = await requestConfirmation(
    '删除费用记录',
    `确认删除「${record.date || ''} ${record.seller || ''} ¥${formatMoney(record.total)}」吗？`,
    '确认删除'
  );
  if (!ok) return;
  drawerOpen.value = false;
  const save = drawerSource.value === 'journal' ? saveDailyJournal : savePayments;
  save(drawerStore.value.rows.filter(r => r.id !== record.id));
  toastInfo('已删除该笔记录');
}

async function transferToPayments(targetRecords:PaymentRow[]) {
  const ids = targetRecords.map(r => r.id);
  if (!ids.length) return;
  const ok = await requestConfirmation(
    '归档到付款台账',
    `将 ${ids.length} 笔日常记账归档至付款台账？原件会自动保留且不会重复计算工地费用。`,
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
  toast(`已转入 ${transferred.length} 笔至付款台账`);
}

const ReimbursementPanel = defineAsyncComponent(() => import('../components/reimbursement/ReimbursementPanel.vue'));
const templateOpen = shallowRef(false);
const paymentRows = computed(() => new Set(paymentStore.rows));
const personalRecords = computed(() => [...paymentStore.rows, ...dailyJournalStore.rows].filter(row =>
  isExpenseRow(row) && inferPaymentAccountBook(row, {
    hasInvoiceLinks: hasPaymentInvoiceLink(row), buyerArchive: directory.buyers,
  }) === 'personal'));
const personalMonth = shallowRef(''), personalQuery = shallowRef(''), personalProject = shallowRef('');
const personalStatus = shallowRef('all'), personalPage = shallowRef(1), personalPageSize = shallowRef(20);
const personalProjects = computed(() => [...new Set(personalRecords.value.map(recordDisplayProject))]);
const personalFiltered = computed(() => filterBookkeepingRecords(personalRecords.value, {
  month: personalMonth.value, query: personalQuery.value, reimbursementFilter: personalStatus.value,
  projectFilter: personalProject.value, excludeLinkedFromUnreimbursed: true,
}).sort((a, b) => (b.date || '').localeCompare(a.date || '')));
const personalPaged = computed(() => paginateRecords(personalFiltered.value, personalPage.value, personalPageSize.value));
const selectedKeys = shallowRef<string[]>([]);
const keyFor = (row: PaymentRow) => (paymentRows.value.has(row) ? 'payment:' : 'journal:') + row.id;
const selectedPersonal = computed(() => {
  const keys = new Set(selectedKeys.value);
  return personalFiltered.value.filter(row => keys.has(keyFor(row)));
});
const exportTargets = computed(() => selectedKeys.value.length ? selectedPersonal.value : personalFiltered.value);
const selectablePage = computed(() => personalPaged.value.items.filter(row => !hasPaymentInvoiceLink(row)).map(keyFor));
const pageSelected = computed(() => selectablePage.value.length > 0 && selectablePage.value.every(key => selectedKeys.value.includes(key)));
function selectPage(checked: boolean) {
  const keys = new Set(selectedKeys.value);
  for (const key of selectablePage.value) { if (checked) keys.add(key); else keys.delete(key); }
  selectedKeys.value = [...keys];
}
watch([personalMonth, personalQuery, personalProject, personalStatus, personalPageSize], () => { personalPage.value = 1; });
watch(personalFiltered, rows => {
  const visible = new Set(rows.map(keyFor));
  selectedKeys.value = selectedKeys.value.filter(key => visible.has(key));
});
async function markPersonal(status: string) {
  // 转账时两个来源可以使用相同的原始 ID。分别规划并一次提交两个来源。
  const sources = [
    { key: 'paymentRecords.v1', store: paymentStore, save: savePayments },
    { key: 'dailyJournal.v1', store: dailyJournalStore, save: saveDailyJournal },
  ];
  const plans = sources.map(source => {
    const selected = selectedPersonal.value.filter(row => source.key === (paymentRows.value.has(row) ? 'paymentRecords.v1' : 'dailyJournal.v1'));
    return { ...source, plan: planBatchReimbursement(selected, selected.map(row => row.id), status) };
  });
  const eligible = plans.flatMap(source => source.plan.eligible);
  const blocked = plans.flatMap(source => source.plan.blocked);
  if (!eligible.length) {
    toastWarn(blocked[0]?.reason || '请选择可更新的个人费用');
    if (blocked[0]) openRecordDrawer(blocked[0].record);
    return;
  }
  const total = plans.reduce((sum, source) => sum + Math.round(source.plan.totalAmount * 100), 0) / 100;
  const note = blocked.length ? '，跳过 ' + blocked.length + ' 笔待补全记录' : '';
  if (!await requestConfirmation('批量标记' + status, '将 ' + eligible.length + ' 笔（¥' + formatMoney(total) + '）设为' + status + note, '确认执行')) return;
  try {
    const current = new Set(selectedPersonal.value);
    const changes: StoreChange[] = [];
    for (const { key, store, save, plan } of plans) {
      if (!plan.eligible.length) continue;
      if (plan.eligible.some(row => !current.has(row) || hasPaymentInvoiceLink(row))) throw Error('所选记录已变更，请重新核对');
      const previous = store.rows, targets = new Set(plan.eligible);
      changes.push({ key, write: () => save(previous.map(row => targets.has(row) ? { ...row, reimbursement: status } : row)),
        restoreState: () => { store.rows = previous; } });
    }
    commitChanges(changes);
    selectedKeys.value = blocked.map(item => keyFor(item.record));
    await flushLocalData();
    toast('已更新 ' + eligible.length + ' 笔个人费用');
  } catch (err) { toastError(err instanceof Error ? err.message : String(err)); }
}

async function exportRecords(rows: PaymentRow[]) {
  if (exporting.value) return;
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
    toast(`已导出清单与凭证：${result.filename}`);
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

    <UiTabsParts.Root :model-value="stage" @update:model-value="setStage">
    <header class="journal-topbar">
      <div class="topbar-left">
        <h1 class="topbar-title">工人费用报销</h1>
        <UiTabsParts.List label="工人费用报销工作区" class="worker-tabs">
          <UiTabsParts.Item v-for="tab in tabs" :key="tab.value" :value="tab.value">{{ tab.label }}</UiTabsParts.Item>
        </UiTabsParts.List>
      </div>
    </header>
    <UiTabsParts.Panel value="journal" class="worker-panel">
      <div class="journal-topbar">
        <PaymentPeriodFilter v-model:month="selectedMonth" v-model:search="searchQuery" month-label="按月份查看" search-label="搜索每日记账" />
        <button
          v-if="untransferredExpenseRows.length"
          type="button"
          class="topbar-btn"
          @click="transferToPayments(untransferredExpenseRows)"
        >
          归档转入付款台账 ({{ untransferredExpenseRows.length }})
        </button>
        <button type="button" class="topbar-btn" :disabled="exporting || !filteredList.length" @click="exportRecords(filteredList.filter(row => !isInflowPayment(row)))">
          {{ exporting ? '导出中…' : '导出速记账单' }}
        </button>
      </div>

    <BookkeepingSummaryStrip
      :filter="statusFilter"
      :summary="summary"
      :month-label="monthLabel"
      @update:filter="statusFilter = $event; page = 1"
    />

    <div class="journal-workspace">
      <QuickEntryForm
        :active="active && stage === 'journal' && !drawerOpen"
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

    </UiTabsParts.Panel>
    <UiTabsParts.Panel value="reimburse" class="worker-panel">
      <div class="journal-topbar">
        <div class="topbar-left">
          <select v-model="personalStatus" class="ui-input" aria-label="报销状态">
            <option value="all">全部报销状态</option><option value="unreimbursed">未报销</option><option value="reimbursed">已报销</option><option value="unchecked">未核对</option>
          </select>
          <select v-model="personalProject" class="ui-input" aria-label="使用工地">
            <option value="">全部工地</option><option v-for="project in personalProjects" :key="project">{{ project }}</option>
          </select>
          <PaymentPeriodFilter v-model:month="personalMonth" v-model:search="personalQuery" month-label="筛选月份" search-label="搜索个人费用" />
        </div>
        <div class="topbar-right">
          <button class="ui-btn" :disabled="!exportTargets.length" @click="templateOpen = true">报销模板导出</button>
          <button class="ui-btn" :disabled="exporting || !exportTargets.length" @click="exportRecords(exportTargets)">导出清单与凭证</button>
        </div>
      </div>
      <div class="personal-table-wrap">
        <table class="personal-table">
          <thead><tr>
            <th><input type="checkbox" aria-label="全选本页" :checked="pageSelected" :disabled="!selectablePage.length" @change="selectPage(($event.target as HTMLInputElement).checked)" /></th>
            <th>日期</th><th>付款人 / 方式</th><th>收款名称</th><th>使用工地</th><th>材料或费用名称</th><th>单位</th><th>数量</th><th>单价</th><th>明细金额</th><th>垫资合计</th><th>报销状态</th>
          </tr></thead>
          <tbody v-for="row in personalPaged.items" :key="keyFor(row)">
            <tr v-for="(line, index) in row.lines?.length ? row.lines : [row]" :key="index" @click="openRecordDrawer(row)">
              <td @click.stop><input v-if="index === 0" v-model="selectedKeys" type="checkbox" :value="keyFor(row)" :disabled="hasPaymentInvoiceLink(row)" :aria-label="'选择 ' + row.seller + ' ' + row.date" /></td>
              <td><button v-if="index === 0" class="detail-link" @click.stop="openRecordDrawer(row)">{{ row.date || row.dateRange || '查看明细' }}</button></td>
              <td>{{ index === 0 ? [row.payer, effectivePaymentMethod(row)].filter(Boolean).join(' · ') || '待补付款人' : '' }}</td>
              <td>{{ index === 0 ? row.seller : '' }}</td><td>{{ index === 0 ? recordDisplayProject(row) : '' }}</td>
              <td>{{ line.purpose || '—' }}</td><td>{{ line.unit || '—' }}</td><td>{{ line.quantity ?? '—' }}</td>
              <td class="ui-money">{{ formatMoney(line.unitPrice) }}</td><td class="ui-money">{{ formatMoney(line.lineAmount ?? (row.lines?.length ? undefined : row.total)) }}</td>
              <td class="ui-money">{{ index === 0 ? formatMoney(row.total) : '' }}</td>
              <td v-if="index === 0">{{ row.reimbursement || '未报销' }}<small v-if="row.reimbursement !== '已报销' && !checkReimbursementEligibility(row).ok" class="block text-amber-700">{{ checkReimbursementEligibility(row).reason }}</small></td><td v-else></td>
            </tr>
          </tbody>
          <tbody v-if="!personalPaged.items.length"><tr><td colspan="12" class="text-center text-ink-soft">当前筛选下没有个人费用</td></tr></tbody>
        </table>
      </div>
      <footer class="journal-pager">
        <div class="pager-controls">
          <span>已选 {{ selectedPersonal.length }} 笔</span>
          <button class="ui-btn" :disabled="!selectedPersonal.length" @click="markPersonal('已报销')">所选设为已报销</button>
          <button class="ui-btn" :disabled="!selectedPersonal.length" @click="markPersonal('未报销')">设为未报销</button>
        </div>
        <div class="pager-controls">
          <span>共 {{ personalPaged.total }} 笔</span>
          <select v-model.number="personalPageSize" class="pager-select" aria-label="每页条数"><option v-for="size in [20,50,100]" :key="size" :value="size">{{ size }}</option></select>
          <button class="pager-btn" :disabled="personalPaged.page <= 1" @click="personalPage = personalPaged.page - 1">上一页</button>
          <span>{{ personalPaged.page }} / {{ personalPaged.totalPages }}</span>
          <button class="pager-btn" :disabled="personalPaged.page >= personalPaged.totalPages" @click="personalPage = personalPaged.page + 1">下一页</button>
        </div>
      </footer>
    </UiTabsParts.Panel>
    <UiTabsParts.Panel value="receipts" class="worker-panel"><ReimbursementReceiptPanel :personal-payments="personalRecords" /></UiTabsParts.Panel>
    </UiTabsParts.Root>
    <ReimbursementPanel v-if="templateOpen" kind="payment" :records="exportTargets" @close="templateOpen = false" />
    <BookkeepingDetailDrawer
      v-model:open="drawerOpen"
      :record="activeRecord"
      :allow-transfer-to-payment="drawerSource === 'journal' && !activeRecord?.transferredPaymentId"
      @save="saveDrawerRecord"
      @delete="deleteDrawerRecord"
      @transfer-to-payment="transferToPayments([$event])"
    />
  </div>
</template>

<style scoped>
.worker-panel:not([hidden]) { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.worker-tabs { display: flex; gap: 4px; flex-wrap: wrap; }
.worker-tabs :deep(button) { border-radius: 6px; padding: 6px 12px; color: #475569; font-size: 13px; }
.worker-tabs :deep([aria-selected="true"]) { background: #eff6ff; color: #1d4ed8; }
.personal-table-wrap { flex: 1; overflow: auto; }
.personal-table { width: 100%; border-collapse: collapse; white-space: nowrap; text-align: left; font-size: 12px; }
.personal-table th,.personal-table td { padding: 9px 12px; border-bottom: 1px solid #e2e8f0; }
.personal-table th { position: sticky; top: 0; background: #f8fafc; }
.personal-table tbody tr { cursor: pointer; }
.personal-table tbody tr:hover { background: #f8fafc; }
.detail-link { color: #1d4ed8; }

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
