<script setup lang="ts">
import { defineAsyncComponent, computed, nextTick, shallowRef, useTemplateRef, watch } from 'vue';
import { UiTabsParts } from '../components/ui/tabs'
import PaymentPeriodFilter from '../components/bookkeeping/PaymentPeriodFilter.vue'
import PaymentLedgerEmpty from '../components/bookkeeping/PaymentLedgerEmpty.vue'
import ConfirmAction from '../components/ConfirmAction.vue';
import ExpenseAssignmentImport from '../components/ExpenseAssignmentImport.vue';
import BookkeepingDetailDrawer from '../components/bookkeeping/BookkeepingDetailDrawer.vue';
import PaymentImportWorkbench from '../components/bookkeeping/PaymentImportWorkbench.vue';
import { useConfirmation } from '../composables/useConfirmation.ts';
import { useDebouncedFilter } from '../composables/useDebouncedFilter.ts';
import { summarizePaymentWorkbench } from '../lib/ledger-metrics.ts';
import { directory, resolveArchiveName } from '../lib/expense-directory.ts';
import { fileHash } from '../lib/file-utils.ts';
import { formatMoney } from '../lib/format.ts';
import { flushLocalData } from '../lib/local-data.ts';
import { getLedgerAttachment } from '../lib/ledger-attachments.ts';
import {
  activePaymentAttachments,
  linkPaymentFile,
  paymentAttachmentItems,
} from '../lib/payment-attachments.ts';
import { pickPaymentExportWriter } from '../lib/payment-evidence-export.ts';
import { exportPaymentList } from '../lib/payment-list-export.ts';
import { paymentStore, savePayments } from '../lib/payment-store.ts';
import { hasPaymentInvoiceLink } from '../lib/payment-invoice-links.ts';
import {
  checkReimbursementEligibility,
  effectivePaymentMethod,
  filterBookkeepingRecords,
  isInflowPayment,
  paginateRecords,
  paymentSettlementStatus,
  planBatchReimbursement,
  recordDisplayProject,
  recordStatusCapsule,
} from '../lib/bookkeeping.ts';
import { toast, toastError, toastInfo, toastWarn } from '../lib/toast.ts';

import type { PaymentRow, PaymentSelection } from '../lib/payment-types.ts';
import type { PaymentBatchEntry } from '../composables/usePaymentBatch.ts';
const importStudioRef = useTemplateRef<InstanceType<typeof PaymentImportWorkbench>>('importStudio');
const { confirmation, requestConfirmation, answerConfirmation } = useConfirmation();

// 明确拆开两个工作界面：「付款与报销台账（已入库分页管理）」与「导入清单与配图核对（上传专场）」
const stageTab = shallowRef<'ledger'|'import'>('ledger');
function setStage(value: unknown) {
  if (value === 'ledger' || value === 'import') stageTab.value = value;
}

const reimbursementFilter = shallowRef('all'); // 'all' | 'unreimbursed' | 'reimbursed' | 'unchecked'
const statusFilter = shallowRef('all'); // 'all' | 'missing_evidence' | 'pending_invoice'
const projectFilter = shallowRef('');
const selectedMonth = shallowRef('');
const searchQuery = shallowRef('');
const { applied: appliedSearch } = useDebouncedFilter(searchQuery);

const page = shallowRef(1);
const pageSize = shallowRef(20);
const selectedIds = shallowRef<string[]>([]);
const batchPeriod = shallowRef('');
const savingImport = shallowRef(false);
const exporting = shallowRef(false);

const drawerOpen = shallowRef(false);
const activeRecordId = shallowRef('');

const activeRecord = computed(
  () => paymentStore.rows.find(r => r.id === activeRecordId.value) || null
);

const summary = computed(() =>
  summarizePaymentWorkbench(paymentStore.rows, selectedMonth.value)
);

const projectOptions = computed(() => [
  ...new Set([
    ...directory.projects,
    ...paymentStore.rows.map(r => resolveArchiveName('projects', recordDisplayProject(r))).filter(Boolean),
  ]),
]);

const filteredRecords = computed(() =>
  filterBookkeepingRecords(paymentStore.rows, {
    month: selectedMonth.value,
    filter: statusFilter.value,
    resolveProject: name => resolveArchiveName('projects', name),
    reimbursementFilter: reimbursementFilter.value,
    excludeLinkedFromUnreimbursed: true,
    projectFilter: projectFilter.value,
    query: appliedSearch.value,
  })
);

// 筛选条件改变时回到第1页，并剔除不在筛选结果内的勾选项（防止误改隐藏记录）
watch([reimbursementFilter, statusFilter, projectFilter, selectedMonth, appliedSearch], () => {
  page.value = 1;
  const visibleIds = new Set(filteredRecords.value.map(r => r.id));
  selectedIds.value = selectedIds.value.filter(id => visibleIds.has(id));
});

const paged = computed(() =>
  paginateRecords(filteredRecords.value, page.value, pageSize.value)
);

const pageRows = computed(() => paged.value.items);

const flatPageSheetRows = computed(() =>
  pageRows.value.flatMap(r => {
    const lines = r.lines?.length ? r.lines : [{ purpose: r.purpose || '', lineAmount: r.total }];
    const settlement = paymentSettlementStatus(r);
    const voucher = settlement
      ? (r.evidenceHash || r.evidenceName || r.evidenceConfirmed ? {label:'已有凭证',tone:'ok'} : {label:'暂无凭证',tone:'neutral'})
      : recordStatusCapsule(r);
    return lines.map((line, idx) => ({
      rowKey: `${r.id}|${idx}`,
      isFirst: idx === 0,
      record: r,
      voucher,
      settlement,
      line,
    }));
  })
);

const pageSelectableIds = computed(() =>
  pageRows.value.filter(r => !isInflowPayment(r) && !hasPaymentInvoiceLink(r)).map(r => r.id)
);

const isCurrentPageAllSelected = computed(
  () =>
    pageSelectableIds.value.length > 0 &&
    pageSelectableIds.value.every(id => selectedIds.value.includes(id))
);

function toggleSelectCurrentPage(checked:boolean) {
  const pageSet = new Set(pageSelectableIds.value);
  if (checked) {
    selectedIds.value = [...new Set([...selectedIds.value, ...pageSelectableIds.value])];
  } else {
    selectedIds.value = selectedIds.value.filter(id => !pageSet.has(id));
  }
}

const selectedTotalAmount = computed(() => {
  const set = new Set(selectedIds.value);
  return (
    paymentStore.rows
      .filter(r => set.has(r.id))
      .reduce((sum, r) => sum + Math.round((Number(r.total) || 0) * 100), 0) / 100
  );
});

async function executeBatchReimbursement(targetStatus:string) {
  if (!selectedIds.value.length) return;
  const plan = planBatchReimbursement(paymentStore.rows, selectedIds.value, targetStatus);

  if (!plan.eligible.length) {
    const firstReason = plan.blocked[0]?.reason || '所选记录不满足变更条件';
    toastWarn(`无法设为${targetStatus}：${firstReason}`);
    if (plan.blocked[0]?.record) openRecordDrawer(plan.blocked[0].record);
    return;
  }

  const blockedNote = plan.blocked.length
    ? `\n\n注意：另有 ${plan.blocked.length} 笔记录因缺少「付款人、使用工地或凭证」已自动排除，不会被标记为已报销。`
    : '';
  const ok = await requestConfirmation(
    `确认分批设为「${targetStatus}」`,
    `将当前勾选的 ${plan.eligible.length} 笔款项（合计 ¥${formatMoney(plan.totalAmount)}）设为「${targetStatus}」。${blockedNote}`,
    '确认执行'
  );
  if (!ok) return;

  const eligibleSet = new Set(plan.eligible.map(r => r.id));
  try {
    savePayments(paymentStore.rows.map(row => eligibleSet.has(row.id) ? {...row,reimbursement:targetStatus} : row));
    await flushLocalData();
  } catch (error) {
    toastError('报销状态尚未写入，请重试保存：'+(error instanceof Error ? error.message : String(error)));
    return;
  }
  // 保留被拦截未能报销的勾选项以便用户定位补全，清除已完成项
  selectedIds.value = plan.blocked.map(b => b.record.id);
  toastInfo(
    `已将 ${plan.eligible.length} 笔设为${targetStatus}` +
      (plan.blocked.length ? `；跳过 ${plan.blocked.length} 笔信息待补全记录` : '')
  );
}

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
  selectedIds.value = selectedIds.value.filter(id => id !== record.id);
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

const ReimbursementPanel = defineAsyncComponent(() => import('../components/reimbursement/ReimbursementPanel.vue'));
const templateOpen = shallowRef(false);
const reimbursementRows = computed(() => {
  const selected = new Set(selectedIds.value);
  return selected.size ? filteredRecords.value.filter(record => selected.has(record.id)) : filteredRecords.value;
});
async function exportRecords() {
  if (exporting.value) return;
  const selSet = new Set(selectedIds.value);
  const targets = selSet.size
    ? filteredRecords.value.filter(r => selSet.has(r.id))
    : filteredRecords.value.filter(r => !isInflowPayment(r));
  if (!targets.length) {
    toastWarn('没有可导出的付款记录');
    return;
  }
  exporting.value = true;
  try {
    const write = await pickPaymentExportWriter();
    if (!write) return;
    const result = await exportPaymentList(
      targets,
      async record => {
        const items = paymentAttachmentItems(record, await getLedgerAttachment('payment:' + record.id));
        if (record.duplicateAttachmentHashes?.length) {
          for (const item of items) item.hash ||= await fileHash(item.blob);
        }
        return activePaymentAttachments(record, items);
      },
      write
    );
    toast(`已导出 ${result.filename}（共 ${targets.length} 笔，${result.fileCount} 份凭证副本）`);
  } catch (err) {
    toastError('导出失败：' + (err instanceof Error ? err.message : err));
  } finally {
    exporting.value = false;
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
    if (found) openRecordDrawer(found);
  }
}

defineExpose({ openExternalFilesOrRecord });
</script>

<template>
  <div class="payment-workbench">
    <UiTabsParts.Root :model-value="stageTab" @update:model-value="setStage">
    <ConfirmAction v-if="confirmation" :request="confirmation" @answer="answerConfirmation" />

    <!-- 顶部一级切换：严格分离「已入库待报销台账」与「上传清单配图核对」 -->
    <header class="pw-topbar">
      <div class="pw-left">
        <h1 class="pw-title">付款与报销</h1>
        <UiTabsParts.List class="stage-segmented" label="工作阶段切换">
          <UiTabsParts.Item value="ledger">待报销与付款台账 <span class="seg-count ui-money">{{ paymentStore.rows.length }}</span></UiTabsParts.Item>
          <UiTabsParts.Item value="import">导入清单与配图核对</UiTabsParts.Item>
        </UiTabsParts.List>
      </div>

      <div v-if="stageTab === 'ledger'" class="pw-right">
        <ExpenseAssignmentImport compact />
        <button type="button" class="pw-btn" :disabled="!reimbursementRows.length" @click="templateOpen = true">报销模板导出</button>
        <button type="button" class="pw-btn" :disabled="exporting || !filteredRecords.length" @click="exportRecords">
          {{ exporting ? '正在导出…' : (selectedIds.length ? `导出已选 (${selectedIds.length})` : '导出清单与凭证') }}
        </button>
        <button type="button" class="pw-btn-primary" @click="stageTab = 'import'">
          + 导入清单 / 凭证
        </button>
      </div>
    </header>

    <!-- 界面一：已核对 / 待报销分页台账（单滚动条，按页安全报销） -->
    <UiTabsParts.Panel value="ledger" class="stage-panel">
      <section class="pw-filterbar">
        <div class="reimb-pills" role="group" aria-label="报销状态筛选">
          <button type="button" :class="{ active: reimbursementFilter === 'all' && statusFilter === 'all' }" @click="reimbursementFilter = 'all'; statusFilter = 'all'">
            全部
          </button>
          <button type="button" :class="{ active: reimbursementFilter === 'unreimbursed' }" @click="reimbursementFilter = 'unreimbursed'">
            未报销 <span class="ui-money">¥{{ formatMoney(summary.unreimbursedOut) }}</span>
          </button>
          <button type="button" :class="{ active: reimbursementFilter === 'reimbursed' }" @click="reimbursementFilter = 'reimbursed'">
            已报销
          </button>
          <button type="button" class="warn-pill" :class="{ active: statusFilter === 'missing_evidence' }" @click="statusFilter = statusFilter === 'missing_evidence' ? 'all' : 'missing_evidence'">
            待补截图 <span class="ui-money">{{ summary.missingEvidenceCount }}</span>
          </button>
          <button type="button" class="warn-pill" :class="{ active: statusFilter === 'pending_invoice' }" @click="statusFilter = statusFilter === 'pending_invoice' ? 'all' : 'pending_invoice'">
            待收发票 <span class="ui-money">{{ summary.pendingInvoiceCount }}</span>
          </button>
        </div>

        <div class="filter-inputs">
          <select v-model="projectFilter" class="pw-input w-38" aria-label="筛选工地">
            <option value="">全部工地</option>
            <option v-for="p in projectOptions" :key="p" :value="p">{{ p }}</option>
          </select>
          <PaymentPeriodFilter v-model:month="selectedMonth" v-model:search="searchQuery" month-label="筛选月份" search-label="搜索付款记录" />
        </div>
      </section>

      <!-- 单一表格滚动区（表头吸顶，日期/数字不换行，底部横向滑动条） -->
      <div class="pw-table-container" tabindex="0" aria-label="付款与报销分页表格">
        <table v-if="flatPageSheetRows.length" class="pw-table">
          <thead>
            <tr>
              <th class="col-check">
                <input
                  type="checkbox"
                  :disabled="!pageSelectableIds.length"
                  :checked="isCurrentPageAllSelected"
                  title="全选本页记录"
                  aria-label="全选本页记录"
                  @change="toggleSelectCurrentPage(($event.target as HTMLInputElement).checked)"
                />
              </th>
              <th class="col-nowrap">下单日期</th>
              <th class="col-nowrap">付款人 / 方式</th>
              <th class="col-seller">收款名称</th>
              <th class="col-project">使用工地</th>
              <th class="col-purpose">材料或费用名称</th>
              <th class="col-nowrap text-center">单位</th>
              <th class="col-nowrap text-right">数量</th>
              <th class="col-nowrap text-right">单价</th>
              <th class="col-nowrap text-right">明细金额</th>
              <th class="col-nowrap text-right">实付合计</th>
              <th class="col-nowrap">凭证状态</th>
              <th class="col-nowrap">报销 / 支付状态</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row in flatPageSheetRows"
              :key="row.rowKey"
              class="pw-row"
              :class="{ 'is-checked': selectedIds.includes(row.record.id) }"
              @click="openRecordDrawer(row.record)"
            >
              <td class="col-check" @click.stop>
                <input
                  v-if="row.isFirst"
                  v-model="selectedIds"
                  type="checkbox"
                  :value="row.record.id"
                  :disabled="isInflowPayment(row.record) || hasPaymentInvoiceLink(row.record)"
                  aria-label="勾选此笔款项"
                />
              </td>
              <td class="col-nowrap ui-money text-slate-600">
                {{ row.isFirst ? (row.record.date || row.record.dateRange || '-') : '' }}
              </td>
              <td class="col-nowrap">
                <template v-if="row.isFirst">
                  <span :class="!row.record.payer ? 'text-amber-700' : ''">{{ row.record.payer || '待补付款人' }}</span>
                  <span v-if="effectivePaymentMethod(row.record)" class="text-slate-400"> · {{ effectivePaymentMethod(row.record) }}</span>
                </template>
              </td>
              <td class="col-seller font-medium text-slate-800">
                {{ row.isFirst ? (row.record.seller || '-') : '' }}
              </td>
              <td class="col-project">
                <span
                  v-if="row.isFirst"
                  :class="(!row.record.project || row.record.project === '未指定工地') ? 'text-amber-700' : 'text-slate-600'"
                >
                  {{ recordDisplayProject(row.record) }}
                </span>
              </td>
              <td class="col-purpose">{{ row.line.purpose || '-' }}</td>
              <td class="col-nowrap text-center text-slate-500">{{ row.line.unit || '-' }}</td>
              <td class="col-nowrap text-right ui-money text-slate-600">{{ row.line.quantity !== '' && row.line.quantity != null ? row.line.quantity : '-' }}</td>
              <td class="col-nowrap text-right ui-money text-slate-600">{{ row.line.unitPrice !== '' && row.line.unitPrice != null ? formatMoney(row.line.unitPrice) : '-' }}</td>
              <td class="col-nowrap text-right ui-money">{{ row.line.lineAmount !== '' && row.line.lineAmount != null ? formatMoney(row.line.lineAmount) : '-' }}</td>
              <td class="col-nowrap text-right ui-money font-semibold">
                {{ row.isFirst ? formatMoney(row.record.total) : '' }}
              </td>
              <td class="col-nowrap">
                <span
                  v-if="row.isFirst && row.voucher"
                  class="pw-capsule"
                  :class="'tone-' + row.voucher.tone"
                >
                  {{ row.voucher.label }}
                </span>
              </td>
              <td class="col-nowrap">
                <span v-if="row.isFirst && row.settlement" class="pw-capsule" :class="'tone-' + row.settlement.tone">{{ row.settlement.label }}</span>
                <template v-else-if="row.isFirst">
                  <span
                    class="pw-capsule"
                    :class="row.record.reimbursement === '已报销' ? 'tone-ok' : 'tone-neutral'"
                  >
                    {{ row.record.reimbursement || '未报销' }}
                  </span>
                  <span
                    v-if="row.record.reimbursement !== '已报销' && !checkReimbursementEligibility(row.record).ok"
                    class="ml-1 text-[11px] text-amber-700"
                    :title="checkReimbursementEligibility(row.record).reason"
                  >
                    待补信息
                  </span>
                </template>
              </td>
            </tr>
          </tbody>
        </table>

        <PaymentLedgerEmpty v-else :title="paymentStore.rows.length ? '当前筛选下没有匹配的付款记录' : '暂无已入库的付款清单记录'" :description="paymentStore.rows.length ? '可清除筛选条件查看其他记录' : '点击右上角「+ 导入清单 / 凭证」批量核对入库，或从「每日记账」归档转入'">
          <button v-if="paymentStore.rows.length" type="button" class="ui-btn-sm" @click="reimbursementFilter = 'all'; statusFilter = 'all'; projectFilter = ''; selectedMonth = ''; searchQuery = ''">查看全部付款</button>
        </PaymentLedgerEmpty>
      </div>

      <!-- 底部栏：本页勾选批量报销操作 + 分页器（杜绝一下子把未看过的全部记录盲目报销） -->
      <footer class="pw-footer">
        <div class="batch-bar">
          <label class="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer whitespace-nowrap">
            <input
              type="checkbox"
              :disabled="!pageSelectableIds.length"
              :checked="isCurrentPageAllSelected"
              @change="toggleSelectCurrentPage(($event.target as HTMLInputElement).checked)"
            />
            <span>全选本页 ({{ pageSelectableIds.length }} 笔)</span>
          </label>

          <template v-if="selectedIds.length">
            <span class="text-xs text-slate-600 ui-money whitespace-nowrap">
              已勾选 <strong>{{ selectedIds.length }}</strong> 笔 · 合计 <strong>¥{{ formatMoney(selectedTotalAmount) }}</strong>
            </span>
            <button type="button" class="pw-btn-primary !h-7 !px-3" @click="executeBatchReimbursement('已报销')">
              所选设为已报销
            </button>
            <button type="button" class="pw-btn !h-7 !px-2.5" @click="executeBatchReimbursement('未报销')">
              设为未报销
            </button>
            <button type="button" class="text-xs text-slate-500 underline" @click="selectedIds = []">取消勾选</button>
          </template>
          <span v-else class="text-xs text-slate-400">逐页核对后勾选记录进行分批报销（需具备付款人、使用工地及凭证/现金免凭）</span>
        </div>

        <div class="pager-bar">
          <span class="ui-money text-xs text-slate-500 whitespace-nowrap">共 {{ paged.total }} 笔</span>
          <select v-model.number="pageSize" class="pw-select" aria-label="每页条数" @change="page = 1">
            <option :value="20">每页 20 笔</option>
            <option :value="50">每页 50 笔</option>
            <option :value="100">每页 100 笔</option>
          </select>
          <button type="button" class="pw-btn !h-7 !px-2.5" :disabled="paged.page <= 1" @click="page = paged.page - 1">上一页</button>
          <span class="ui-money text-xs text-slate-700 whitespace-nowrap">{{ paged.page }} / {{ paged.totalPages }}</span>
          <button type="button" class="pw-btn !h-7 !px-2.5" :disabled="paged.page >= paged.totalPages" @click="page = paged.page + 1">下一页</button>
        </div>
      </footer>
    </UiTabsParts.Panel>

    <!-- 界面二：独立的「导入清单与配图核对」专场工作台 -->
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
          <span>报销期间</span>
          <input v-model="batchPeriod" class="pw-input w-36" placeholder="如：2026年四季度" />
        </label>
      </template>
    </PaymentImportWorkbench>
    </UiTabsParts.Panel>
    </UiTabsParts.Root>

    <BookkeepingDetailDrawer
      v-model:open="drawerOpen"
      :record="activeRecord"
      @save="saveDrawerRecord"
      @delete="deleteDrawerRecord"
    />
  </div>
  <ReimbursementPanel v-if="templateOpen" kind="payment" :records="reimbursementRows" @close="templateOpen = false" />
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
.seg-count { padding: 0 6px; border-radius: 999px; background: rgba(37, 99, 235, 0.12); font-size: 11px; }
.pw-filterbar {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 10px 20px; border-bottom: 1px solid #e2e8f0; background: #fafbfd;
  flex-wrap: wrap; flex-shrink: 0;
}
.reimb-pills { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.reimb-pills button {
  height: 28px; padding: 0 11px; border-radius: 999px; border: 1px solid #e2e8f0;
  background: #ffffff; color: #475569; font-size: 12px; font-weight: 500; white-space: nowrap;
}
.reimb-pills button.active { border-color: #2563eb; background: #eff6ff; color: #1d4ed8; font-weight: 600; }
.reimb-pills button.warn-pill.active { border-color: #f59e0b; background: #fffbeb; color: #b45309; }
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
.pw-btn-primary {
  height: 33px; padding: 0 14px; border-radius: 7px; border: 0;
  background: #2563eb; color: #ffffff; font-size: 12px; font-weight: 600; white-space: nowrap;
}
.pw-btn-primary:hover:not(:disabled) { background: #1d4ed8; }
.pw-btn:disabled, .pw-btn-primary:disabled { opacity: 0.48; cursor: not-allowed; }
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
.pw-row.is-checked td { background: #f0f7ff; }
.col-check { width: 36px; white-space: nowrap; }
.col-nowrap { white-space: nowrap; }
.col-seller { min-width: 165px; max-width: 240px; white-space: normal; line-height: 1.45; }
.col-project { min-width: 110px; max-width: 170px; white-space: normal; line-height: 1.45; }
.col-purpose { min-width: 190px; max-width: 290px; white-space: normal; line-height: 1.45; }
.pw-capsule {
  display: inline-flex; align-items: center; height: 21px; padding: 0 8px;
  border-radius: 999px; font-size: 11px; font-weight: 550; white-space: nowrap;
}
.pw-capsule.tone-warn { background: #fffbeb; color: #b45309; }
.pw-capsule.tone-ok { background: #ecfdf5; color: #047857; }
.pw-capsule.tone-brand { background: #eff6ff; color: #1d4ed8; }
.pw-capsule.tone-danger { background: #fff1f2; color: #be123c; }
.pw-capsule.tone-neutral { background: #f1f5f9; color: #475569; }
.pw-footer {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 9px 20px; border-top: 1px solid #e2e8f0; background: #fafbfd;
  flex-wrap: wrap; flex-shrink: 0;
}
.batch-bar, .pager-bar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
</style>
