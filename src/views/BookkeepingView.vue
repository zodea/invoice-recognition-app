<script setup lang="ts">
import { computed, defineAsyncComponent, shallowRef, watch } from 'vue';
import { UiTabsParts } from '../components/ui/tabs';
import AppIcon from '../components/AppIcon.vue';
import ConfirmAction from '../components/ConfirmAction.vue';
import DailyLedgerStream from '../components/bookkeeping/DailyLedgerStream.vue';
import QuickEntryForm from '../components/bookkeeping/QuickEntryForm.vue';
import { inferPaymentAccountBook } from '../lib/account-book.ts';
import { normalizeEntityName } from '../lib/entity-resolver.ts';
import { addPaymentInvoiceLink, hasPaymentInvoiceLink } from '../lib/payment-invoice-links.ts';
import { isExpenseRow, reimbursementReceiptStore } from '../lib/reimbursement-receipts.ts';
import { reimbursementBatchStore } from '../lib/reimbursement-batches.ts';
import { commitChanges, type StoreChange } from '../lib/app-storage.ts';
import { useConfirmation } from '../composables/useConfirmation.ts';
import { useDebouncedFilter } from '../composables/useDebouncedFilter.ts';
import {
  dailyJournalStore,
  saveDailyJournal,
  transferJournalRecordsToPayments,
} from '../lib/daily-journal-store.ts';
import { summarizeDailyJournal } from '../lib/ledger-metrics.ts';
import { directory, resolveArchiveName } from '../lib/expense-directory.ts';
import { downloadBytes, fileHash } from '../lib/file-utils.ts';
import { formatMoney } from '../lib/format.ts';
import { flushLocalData } from '../lib/local-data.ts';
import { getLedgerAttachment, saveLedgerAttachment, saveLedgerAttachmentIfMissing } from '../lib/ledger-attachments.ts';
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
  effectivePaymentMethod,
  planBatchReimbursement,
  recordDisplayProject,
  checkReimbursementEligibility,
  isInflowPayment,
  bookkeepingPrefs as prefs,
  paginateRecords,
  recentProjectsList,
  saveBookkeepingPrefs,
} from '../lib/bookkeeping.ts';
import { toast, toastError, toastInfo, toastWarn } from '../lib/toast.ts';
import type { PaymentRow, QuickEntrySubmission } from '../lib/payment-types.ts';

const props = withDefaults(defineProps<{ active?: boolean; initialSite?: string }>(), { active: true, initialSite: '' });
defineEmits<{ openPaymentsTab: [] }>();

const { confirmation, requestConfirmation, answerConfirmation } = useConfirmation();

const tabs = [
  { value: 'journal', label: '每日记账' },
  { value: 'reimburse', label: '个人报销明细' },
  { value: 'receipts', label: '收款登记' },
] as const;
type Stage = typeof tabs[number]['value'];
const stage = shallowRef<Stage>('journal');
function setStage(value: unknown) {
  const tab = tabs.find(item => item.value === value);
  if (tab) stage.value = tab.value;
}

const stageSubtitle = computed(() => ({
  journal: '随手记一笔：贴图识别付款凭证或发票，按年 / 月 / 日归档',
  reimburse: '个人垫付费用的报销核对与导出',
  receipts: '公司打回的报销款与备用金登记，对冲个人垫资',
}[stage.value]));

const statusFilter = shallowRef('all');
const searchQuery = shallowRef('');
const { applied: appliedSearch } = useDebouncedFilter(searchQuery);

watch(() => props.initialSite, site => {
  if (site) {
    searchQuery.value = site;
    stage.value = 'journal';
  }
});

function todayIso() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
const today = todayIso();

const savingEntry = shallowRef(false);
const exporting = shallowRef(false);
const drawerOpen = shallowRef(false);
const activeRecordId = shallowRef('');
const drawerSource = shallowRef<'journal' | 'payment'>('journal');
const drawerStore = computed(() => (drawerSource.value === 'journal' ? dailyJournalStore : paymentStore));
const activeRecord = computed(() => drawerStore.value.rows.find(r => r.id === activeRecordId.value) || null);

const recentProjects = computed(() =>
  recentProjectsList(directory.projects, prefs.recentProjects, [...dailyJournalStore.rows, ...paymentStore.rows])
);

const historicalPayers = computed(() => [
  ...new Set(
    [...dailyJournalStore.rows, ...paymentStore.rows].map(r => r?.payer).filter((payer): payer is string => Boolean(payer))
  ),
]);

const summary = computed(() => summarizeDailyJournal(dailyJournalStore.rows, ''));

const filteredList = computed(() =>
  filterBookkeepingRecords(dailyJournalStore.rows, {
    month: '',
    filter: statusFilter.value,
    resolveProject: name => resolveArchiveName('projects', name),
    query: appliedSearch.value,
  })
);

const untransferredExpenseRows = computed(() =>
  filteredList.value.filter(r => !isInflowPayment(r) && !r.transferredPaymentId)
);

function persistPrefsPatch(patch: Parameters<typeof saveBookkeepingPrefs>[0]) {
  saveBookkeepingPrefs({ ...prefs, ...patch });
}

async function handleQuickSubmit({ draft, evidenceCandidate, extraEvidenceCandidates, onSuccess }: QuickEntrySubmission) {
  savingEntry.value = true;
  try {
    const base = buildDailyBookkeepingRecord(draft);
    const record: PaymentRow = {
      ...base,
      voucherType: draft.voucherType,
      voucherSubType: draft.voucherSubType,
      team: draft.team || undefined,
      deliveryNumber: draft.deliveryNumber || undefined,
      refund: draft.refund || undefined,
      invoiceNumber: draft.invoiceNumber || undefined,
      invoiceTax: draft.invoiceTax || undefined,
      invoiceRate: draft.invoiceRate || undefined,
    };
    saveDailyJournal([record, ...dailyJournalStore.rows]);

    const allCandidates = [evidenceCandidate, ...(extraEvidenceCandidates || [])].filter((c): c is NonNullable<typeof c> => Boolean(c?.file));
    for (const [idx, cand] of allCandidates.entries()) {
      try {
        const current = dailyJournalStore.rows.find(r => r.id === record.id) || record;
        const changes = await linkPaymentFile(current, cand, idx === 0 ? '付款凭证' : '其他附件');
        saveDailyJournal(
          dailyJournalStore.rows.map(r =>
            r.id === record.id ? { ...r, ...changes, evidenceConfirmed: true } : r
          )
        );
      } catch (attErr) {
        toastWarn('速记已保存，但原件保存未完成：' + (attErr instanceof Error ? attErr.message : attErr));
      }
    }

    // 发票类凭证：同时写入历史进项台账并自动建立 M:N 核销关联
    if (draft.voucherType === 'invoice' && !isInflowPayment(record)) {
      try {
        const [{ invoiceActions, invoiceStore }, { ledgerKey, saveLedger }] = await Promise.all([
          import('../invoiceStore.ts'),
          import('../lib/invoice-ledger-state.ts'),
        ]);
        const totalNum = Number(record.total) || 0;
        const taxNum = Number(draft.invoiceTax) || 0;
        const amountNum = Math.round((totalNum - taxNum) * 100) / 100;
        const invEntry = {
          number: draft.invoiceNumber?.trim() || `BK-${record.id.slice(-8)}`,
          date: record.date || today,
          seller: record.seller || '',
          buyer: record.buyer || '',
          type: draft.voucherSubType || '普通发票',
          docType: draft.voucherSubType === '医疗票据' ? '医疗票据' : '增值税发票',
          total: totalNum,
          tax: taxNum,
          amount: amountNum,
          rate: draft.invoiceRate || '',
          project: record.project || '',
          allocation: record.project && record.project !== '个人' ? '指定工地' : '个人报账',
          payer: record.payer || '',
          paymentDate: record.date || '',
          payment: record.paymentMethod || '',
          remark: record.note || '',
          reimbursement: '未核对',
        };
        const key = ledgerKey(invEntry);
        const nextLedger = { ...invoiceStore.ledger, [key]: { ...(invoiceStore.ledger[key] || {}), ...invEntry } };
        saveLedger(nextLedger);
        invoiceStore.ledger = nextLedger;
        invoiceActions.refreshHistory();
        if (evidenceCandidate?.file) {
          await saveLedgerAttachment(key, evidenceCandidate.file);
          invoiceStore.attachmentVersion++;
        }
        addPaymentInvoiceLink({
          paymentId: record.id,
          ledgerKey: key,
          allocatedAmount: totalNum,
        });
        saveDailyJournal(
          dailyJournalStore.rows.map(r => (r.id === record.id ? { ...r, linkedLedgerKey: key } : r))
        );
      } catch (invErr) {
        toastWarn('流水已记，但同步写入进项台账未完成：' + (invErr instanceof Error ? invErr.message : invErr));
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
    await flushLocalData();
    onSuccess?.();
    toast(draft.voucherType === 'invoice' ? '已记录流水并写入历史进项台账' : '已记录今日流水');
  } catch (err) {
    toastError(err instanceof Error ? err.message : String(err));
  } finally {
    savingEntry.value = false;
  }
}

function openRecordDrawer(record: PaymentRow) {
  if (!record?.id) return;
  drawerSource.value = paymentRows.value.has(record) ? 'payment' : 'journal';
  activeRecordId.value = record.id;
  drawerOpen.value = true;
}

function saveDrawerRecord(updated: PaymentRow, onError: (message: string) => void) {
  try {
    const save = drawerSource.value === 'journal' ? saveDailyJournal : savePayments;
    save(drawerStore.value.rows.map(row => (row.id === updated.id ? { ...updated } : row)));
  } catch (error) {
    onError(error instanceof Error ? error.message : String(error));
  }
}

async function deleteDrawerRecord(record: PaymentRow) {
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

async function transferToPayments(targetRecords: PaymentRow[]) {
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
    toastError('转入结果尚未保存：' + (error instanceof Error ? error.message : String(error)));
    return;
  }
  drawerOpen.value = false;
  toast(`已转入 ${transferred.length} 笔至付款台账`);
}

/* ==================== 个人报销明细 ==================== */
const ReimbursementPanel = defineAsyncComponent(() => import('../components/reimbursement/ReimbursementPanel.vue'));
const ReimbursementReceiptPanel = defineAsyncComponent(() => import('../components/bookkeeping/ReimbursementReceiptPanel.vue'));
const ReimbursementBatchModal = defineAsyncComponent(() => import('../components/bookkeeping/ReimbursementBatchModal.vue'));
const ReimbursementBatchListModal = defineAsyncComponent(() => import('../components/bookkeeping/ReimbursementBatchListModal.vue'));
const BookkeepingDetailDrawer = defineAsyncComponent(() => import('../components/bookkeeping/BookkeepingDetailDrawer.vue'));
const templateOpen = shallowRef(false);
const batchModalOpen = shallowRef(false);
const batchListOpen = shallowRef(false);

const normalizedBuyerSet = computed(() => {
  const set = new Set<string>();
  for (const buyer of directory.buyers) {
    const norm = normalizeEntityName(buyer);
    if (norm) set.add(norm);
  }
  return set;
});

function compareDesc(a: string, b: string) {
  return a === b ? 0 : b > a ? 1 : -1;
}

const paymentRows = computed(() => new Set(paymentStore.rows));
const personalRecords = computed(() => {
  const buyers = normalizedBuyerSet.value;
  return [...paymentStore.rows, ...dailyJournalStore.rows].filter(row =>
    isExpenseRow(row) &&
    inferPaymentAccountBook(row, {
      hasInvoiceLinks: hasPaymentInvoiceLink(row),
      buyerArchive: buyers,
    }) === 'personal'
  );
});

const personalMonth = shallowRef('');
const personalQuery = shallowRef('');
const personalProject = shallowRef('');
const personalVoucher = shallowRef('');
const personalStatus = shallowRef('unreimbursed');
const personalPage = shallowRef(1);
const personalPageSize = shallowRef(50);

const personalProjects = computed(() => [...new Set(personalRecords.value.map(recordDisplayProject))]);

const personalFiltered = computed(() =>
  filterBookkeepingRecords(personalRecords.value, {
    month: personalMonth.value,
    query: personalQuery.value,
    reimbursementFilter: personalStatus.value,
    projectFilter: personalProject.value,
    excludeLinkedFromUnreimbursed: true,
  })
    .filter(row => {
      if (!personalVoucher.value) return true;
      if (personalVoucher.value === 'invoice') return row.voucherType === 'invoice';
      if (personalVoucher.value === 'payment') return row.voucherType !== 'invoice';
      return true;
    })
    .sort((a, b) => compareDesc(a.date || '', b.date || ''))
);

const personalPaged = computed(() => paginateRecords(personalFiltered.value, personalPage.value, personalPageSize.value));

const personalMonthGroups = computed(() => {
  const map = new Map<string, PaymentRow[]>();
  for (const row of personalPaged.value.items) {
    const m = (row.date || '').slice(0, 7) || '未填日期';
    const list = map.get(m) || [];
    list.push(row);
    map.set(m, list);
  }
  return [...map.entries()].map(([month, rows]) => {
    const cents = rows.reduce((s, r) => s + Math.round((Number(r.total) || 0) * 100), 0);
    const label = /^\d{4}-\d{2}$/.test(month) ? `${month.slice(0, 4)} 年 ${Number(month.slice(5, 7))} 月` : month;
    return { month, label, rows, total: cents / 100 };
  });
});

const personalKpis = computed(() => {
  let unreimbCents = 0;
  let unreimbEligibleCount = 0;
  let reimbursedYearCents = 0;
  let uncheckedCount = 0;
  let missingEv = 0;
  let missingSite = 0;
  const ineligible: { record: PaymentRow; reason: string }[] = [];
  const thisYear = String(new Date().getFullYear());

  for (const r of personalRecords.value) {
    const cents = Math.round((Number(r.total) || 0) * 100);
    if (r.reimbursement === '已报销') {
      if ((r.date || '').startsWith(thisYear)) reimbursedYearCents += cents;
    } else {
      if (!r.reimbursement || r.reimbursement === '未核对') uncheckedCount++;
      const check = checkReimbursementEligibility(r);
      if (check.ok) {
        unreimbCents += cents;
        unreimbEligibleCount++;
      } else {
        ineligible.push({ record: r, reason: check.reason || '信息不全' });
        if (/凭证/.test(check.reason || '')) missingEv++;
        else missingSite++;
      }
    }
  }
  return {
    unreimbTotal: unreimbCents / 100,
    unreimbEligibleCount,
    reimbursedYearTotal: reimbursedYearCents / 100,
    uncheckedCount,
    ineligible,
    missingEv,
    missingSite,
  };
});

const selectedKeys = shallowRef<string[]>([]);
const keyFor = (row: PaymentRow) => (paymentRows.value.has(row) ? 'payment:' : 'journal:') + row.id;
const selectedPersonal = computed(() => {
  const keys = new Set(selectedKeys.value);
  return personalFiltered.value.filter(row => keys.has(keyFor(row)));
});
const selectedTotal = computed(() =>
  selectedPersonal.value.reduce((s, r) => s + Math.round((Number(r.total) || 0) * 100), 0) / 100
);
const exportTargets = computed(() => (selectedKeys.value.length ? selectedPersonal.value : personalFiltered.value));
const selectablePage = computed(() =>
  personalPaged.value.items.filter(row => !hasPaymentInvoiceLink(row) && checkReimbursementEligibility(row).ok).map(keyFor)
);
const pageSelected = computed(() => selectablePage.value.length > 0 && selectablePage.value.every(key => selectedKeys.value.includes(key)));

function selectPage(checked: boolean) {
  const keys = new Set(selectedKeys.value);
  for (const key of selectablePage.value) {
    if (checked) keys.add(key);
    else keys.delete(key);
  }
  selectedKeys.value = [...keys];
}

watch([personalMonth, personalQuery, personalProject, personalStatus, personalVoucher, personalPageSize], () => {
  personalPage.value = 1;
});
watch(personalFiltered, rows => {
  const visible = new Set(rows.map(keyFor));
  selectedKeys.value = selectedKeys.value.filter(key => visible.has(key));
});

async function markPersonal(status: string, skipConfirm = false) {
  const sources = [
    { key: 'paymentRecords.v1', store: paymentStore, save: savePayments },
    { key: 'dailyJournal.v1', store: dailyJournalStore, save: saveDailyJournal },
  ];
  const plans = sources.map(source => {
    const selected = selectedPersonal.value.filter(
      row => source.key === (paymentRows.value.has(row) ? 'paymentRecords.v1' : 'dailyJournal.v1')
    );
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
  if (!skipConfirm && !await requestConfirmation('批量标记' + status, `将 ${eligible.length} 笔（¥${formatMoney(total)}）设为${status}${note}`, '确认执行')) return;
  try {
    const current = new Set(selectedPersonal.value);
    const changes: StoreChange[] = [];
    for (const { key, store, save, plan } of plans) {
      if (!plan.eligible.length) continue;
      if (plan.eligible.some(row => !current.has(row) || hasPaymentInvoiceLink(row))) throw Error('所选记录已变更，请重新核对');
      const previous = store.rows;
      const targets = new Set(plan.eligible);
      changes.push({
        key,
        write: () => save(previous.map(row => (targets.has(row) ? { ...row, reimbursement: status } : row))),
        restoreState: () => { store.rows = previous; },
      });
    }
    commitChanges(changes);
    selectedKeys.value = blocked.map(item => keyFor(item.record));
    await flushLocalData();
    toast(`已将 ${eligible.length} 笔设为${status}`);
  } catch (err) {
    toastError(err instanceof Error ? err.message : String(err));
  }
}

async function onBatchCreated(payload: { markReimbursed: boolean; exportPackage: boolean }) {
  if (payload.markReimbursed && selectedPersonal.value.length) {
    await markPersonal('已报销', true);
  }
  if (payload.exportPackage) {
    templateOpen.value = true;
  }
}

function onRevokeBatchRecords(recordKeys: string[]) {
  const keySet = new Set(recordKeys);
  savePayments(paymentStore.rows.map(r => (keySet.has('payment:' + r.id) ? { ...r, reimbursement: '未报销' } : r)));
  saveDailyJournal(dailyJournalStore.rows.map(r => (keySet.has('journal:' + r.id) ? { ...r, reimbursement: '未报销' } : r)));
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

function exportReceiptsCsv() {
  const rows = reimbursementReceiptStore.rows;
  if (!rows.length) { toastWarn('暂无收款记录可导出'); return; }
  const header = ['收款日期', '实收金额', '打款方', '收款人', '工地', '方式', '备注'].join(',');
  const body = rows.map(r => [r.date, r.amount, r.payer, r.receiver, r.project, r.method, r.note].map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
  const bytes = new TextEncoder().encode('\uFEFF' + header + '\n' + body);
  downloadBytes(bytes, `收款登记_${today}.csv`, 'text/csv;charset=utf-8');
  toast('已导出收款记录');
}

function voucherTag(row: PaymentRow): { cls: string; icon: string; label: string } {
  if (row.voucherType === 'invoice') return { cls: 'inv', icon: 'receipt', label: row.voucherSubType || '电子发票' };
  if (row.voucherSubType === '医疗票据') return { cls: 'med', icon: 'medical', label: '医疗票据' };
  if (!row.evidenceHash && !row.evidenceName && !row.evidenceConfirmed && !row.cashWithoutEvidence) {
    return { cls: 'none', icon: 'close', label: '无凭证' };
  }
  return { cls: 'pay', icon: 'wallet', label: row.voucherSubType || '转账截图' };
}
</script>

<template>
  <div class="v4-page fill">
    <ConfirmAction v-if="confirmation" :request="confirmation" @answer="answerConfirmation" />

    <UiTabsParts.Root :model-value="stage" class="flex min-h-0 flex-1 flex-col" style="gap:var(--gap)" @update:model-value="setStage">
      <header class="ph">
        <span class="hic"><AppIcon name="book" :size="22" /></span>
        <div>
          <h1>工人费用报销</h1>
          <p>{{ stageSubtitle }}</p>
        </div>
        <UiTabsParts.List label="工人费用报销工作区" class="ptabs">
          <UiTabsParts.Item value="journal">每日记账</UiTabsParts.Item>
          <UiTabsParts.Item value="reimburse">
            个人报销明细<b v-if="personalKpis.unreimbEligibleCount">{{ personalKpis.unreimbEligibleCount }}</b>
          </UiTabsParts.Item>
          <UiTabsParts.Item value="receipts">收款登记</UiTabsParts.Item>
        </UiTabsParts.List>
        <div class="sp1"></div>
        <div class="acts">
          <template v-if="stage === 'journal'">
            <button
              v-if="untransferredExpenseRows.length"
              type="button"
              class="v4-btn"
              @click="transferToPayments(untransferredExpenseRows)"
            >
              <AppIcon name="transfer" :size="16" />归档转入付款台账
              <span class="pill a" style="height:20px">{{ untransferredExpenseRows.length }}</span>
            </button>
            <button
              type="button"
              class="v4-btn"
              :disabled="exporting || !filteredList.length"
              @click="exportRecords(filteredList.filter(row => !isInflowPayment(row)))"
            >
              <AppIcon name="download" :size="16" />{{ exporting ? '导出中…' : '导出速记账单' }}
            </button>
          </template>
          <template v-else-if="stage === 'reimburse'">
            <button type="button" class="v4-btn" :disabled="exporting || !exportTargets.length" @click="exportRecords(exportTargets)">
              <AppIcon name="download" :size="16" />导出清单与凭证
            </button>
            <button type="button" class="v4-btn" @click="batchListOpen = true">
              <AppIcon name="archive" :size="16" />报销批次
              <span v-if="reimbursementBatchStore.rows.length" class="pill a" style="height:20px">{{ reimbursementBatchStore.rows.length }}</span>
            </button>
            <button type="button" class="v4-btn p" :disabled="!exportTargets.length" @click="batchModalOpen = true">
              <AppIcon name="plus" :size="16" />生成报销批次
            </button>
          </template>
          <template v-else>
            <button type="button" class="v4-btn" @click="exportReceiptsCsv">
              <AppIcon name="download" :size="16" />导出收款记录
            </button>
          </template>
        </div>
      </header>

      <!-- Tab 1: 每日记账 -->
      <UiTabsParts.Panel value="journal" class="worker-panel">
        <div class="bk2">
          <QuickEntryForm
            :active="active && stage === 'journal' && !drawerOpen"
            :recent-projects="recentProjects"
            :default-payer="prefs.lastPayer"
            :default-payment-method="prefs.lastPaymentMethod"
            :historical-payers="historicalPayers"
            :saving="savingEntry"
            @submit="handleQuickSubmit"
          />

          <DailyLedgerStream
            :records="filteredList"
            :active-id="drawerOpen ? activeRecordId : ''"
            :today="today"
            :has-any-records="dailyJournalStore.rows.length > 0"
            :status-filter="statusFilter"
            :search-query="searchQuery"
            :counts="{ pendingInvoice: summary.pendingInvoiceCount, missingEvidence: summary.missingEvidenceCount }"
            @update:status-filter="statusFilter = $event"
            @update:search-query="searchQuery = $event"
            @select="openRecordDrawer"
            @reset-filter="statusFilter = 'all'; searchQuery = ''"
          />
        </div>
      </UiTabsParts.Panel>

      <!-- Tab 2: 个人报销明细 -->
      <UiTabsParts.Panel value="reimburse" class="worker-panel" style="gap:var(--gap)">
        <template v-if="stage === 'reimburse'">
        <div class="kpis">
          <div class="kpi sm hl">
            <div class="lb">未报销 · 可报</div>
            <div class="v">¥{{ formatMoney(personalKpis.unreimbTotal) }}</div>
            <div class="sub">{{ personalKpis.unreimbEligibleCount }} 笔，已勾选 {{ selectedPersonal.length }} 笔</div>
          </div>
          <div class="kpi sm">
            <div class="lb">不满足报销条件</div>
            <div class="v" style="color:var(--wn)">{{ personalKpis.ineligible.length }} 笔</div>
            <div class="sub">缺凭证 {{ personalKpis.missingEv }} · 缺工地 {{ personalKpis.missingSite }}</div>
          </div>
          <div class="kpi sm">
            <div class="lb">已报销（本年）</div>
            <div class="v">¥{{ formatMoney(personalKpis.reimbursedYearTotal) }}</div>
          </div>
          <div class="kpi sm">
            <div class="lb">未核对</div>
            <div class="v">{{ personalKpis.uncheckedCount }} 笔</div>
          </div>
        </div>

        <section class="card" style="flex:1;min-height:0">
          <div class="ch" style="gap:10px;flex-wrap:wrap">
            <div class="segline" style="width:320px">
              <button type="button" :class="{ on: personalStatus === 'all' }" @click="personalStatus = 'all'">全部</button>
              <button type="button" :class="{ on: personalStatus === 'unreimbursed' }" @click="personalStatus = 'unreimbursed'">未报销</button>
              <button type="button" :class="{ on: personalStatus === 'reimbursed' }" @click="personalStatus = 'reimbursed'">已报销</button>
              <button type="button" :class="{ on: personalStatus === 'unchecked' }" @click="personalStatus = 'unchecked'">未核对</button>
            </div>
            <select v-model="personalProject" class="sel" style="width:140px;height:34px" aria-label="使用工地">
              <option value="">全部工地</option>
              <option v-for="project in personalProjects" :key="project" :value="project">{{ project }}</option>
            </select>
            <input v-model="personalMonth" type="month" class="in mono" style="width:145px;height:34px" aria-label="筛选月份" />
            <select v-model="personalVoucher" class="sel" style="width:130px;height:34px" aria-label="凭证类型">
              <option value="">全部凭证类型</option>
              <option value="payment">付款凭证</option>
              <option value="invoice">发票</option>
            </select>
            <input v-model="personalQuery" type="search" class="in sr" style="width:190px;height:34px" placeholder="搜索收款方、材料" aria-label="搜索个人费用" />
            <span class="sp1"></span>
            <span class="fs12 muted">按月份分组</span>
          </div>

          <div style="flex:1;overflow:auto">
            <table class="v4-table ptable">
              <thead>
                <tr>
                  <th style="width:40px">
                    <input type="checkbox" aria-label="全选本页" :checked="pageSelected" :disabled="!selectablePage.length" @change="selectPage(($event.target as HTMLInputElement).checked)" />
                  </th>
                  <th>日期 / 付款</th>
                  <th>收款方 / 凭证</th>
                  <th>使用工地</th>
                  <th>材料或费用明细</th>
                  <th class="n">垫资合计</th>
                  <th>报销状态</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                <template v-for="grp in personalMonthGroups" :key="grp.month">
                  <tr class="grp">
                    <td colspan="8">
                      {{ grp.label }}
                      <span class="muted fs12" style="font-weight:400;margin-left:8px">{{ grp.rows.length }} 笔 · ¥{{ formatMoney(grp.total) }}</span>
                    </td>
                  </tr>
                  <tr v-for="row in grp.rows" :key="keyFor(row)" @click="openRecordDrawer(row)">
                    <td @click.stop>
                      <input
                        v-model="selectedKeys"
                        type="checkbox"
                        :value="keyFor(row)"
                        :disabled="hasPaymentInvoiceLink(row) || !checkReimbursementEligibility(row).ok"
                        :aria-label="'选择 ' + row.seller + ' ' + row.date"
                      />
                    </td>
                    <td>
                      <b>{{ (row.date || '').slice(5, 10) || row.date || '—' }}</b>
                      <span class="ln2">{{ [row.payer, effectivePaymentMethod(row)].filter(Boolean).join(' · ') || '待补付款人' }}</span>
                    </td>
                    <td>
                      <b>{{ row.seller || '未填收款方' }}</b>
                      <span class="ln2">
                        <span class="vk" :class="voucherTag(row).cls" style="height:20px;font-size:11px">
                          <AppIcon :name="voucherTag(row).icon" :size="12" />{{ voucherTag(row).label }}
                        </span>
                      </span>
                    </td>
                    <td>
                      <span class="cap site"><AppIcon name="map" :size="12" />{{ recordDisplayProject(row) }}</span>
                    </td>
                    <td style="white-space:normal;min-width:220px">
                      <div v-for="(line, idx) in (row.lines?.length ? row.lines : [row])" :key="idx" class="row" style="justify-content:space-between;gap:12px">
                        <span>{{ line.purpose || '—' }}</span>
                        <span class="mono muted fs12">{{ line.quantity ?? '—' }} {{ line.unit || '' }} × {{ line.unitPrice ? formatMoney(line.unitPrice) : '—' }}</span>
                        <span class="mono" style="min-width:60px;text-align:right">{{ formatMoney(line.lineAmount ?? (row.lines?.length ? undefined : row.total)) }}</span>
                      </div>
                    </td>
                    <td class="n">¥{{ formatMoney(row.total) }}</td>
                    <td>
                      <span class="pill" :class="row.reimbursement === '已报销' ? 'o' : row.reimbursement === '未报销' ? 'w' : 'n'">
                        {{ row.reimbursement || '未报销' }}
                      </span>
                      <span v-if="row.reimbursement !== '已报销' && !checkReimbursementEligibility(row).ok" class="why">
                        {{ checkReimbursementEligibility(row).reason }}
                      </span>
                    </td>
                    <td @click.stop>
                      <button type="button" class="v4-btn s g" aria-label="查看详情" @click="openRecordDrawer(row)">
                        <AppIcon name="eye" :size="14" />
                      </button>
                    </td>
                  </tr>
                </template>
                <tr v-if="!personalPaged.items.length">
                  <td colspan="8" class="empty">当前筛选下没有个人费用</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div class="pager2">
            <span>已选 <b class="mono" style="color:var(--tx)">{{ selectedPersonal.length }}</b> 笔</span>
            <button type="button" class="v4-btn s p" :disabled="!selectedPersonal.length" @click="batchModalOpen = true">所选生成批次</button>
            <button type="button" class="v4-btn s" :disabled="!selectedPersonal.length" @click="markPersonal('已报销')">设为已报销</button>
            <button type="button" class="v4-btn s" :disabled="!selectedPersonal.length" @click="markPersonal('未报销')">设为未报销</button>
            <button type="button" class="v4-btn s" :disabled="!exportTargets.length" @click="templateOpen = true">报销模板导出</button>
            <span class="tot">
              <span>已选合计<b>¥{{ formatMoney(selectedTotal) }}</b></span>
              <span v-if="personalKpis.ineligible.length" class="w">不可报<b>{{ personalKpis.ineligible.length }} 笔</b></span>
            </span>
            <span class="pgn">
              每页
              <select v-model.number="personalPageSize" class="sel" style="width:74px;height:30px" aria-label="每页条数">
                <option v-for="size in [20, 50, 100]" :key="size" :value="size">{{ size }}</option>
              </select>
              <button type="button" class="v4-btn s" :disabled="personalPaged.page <= 1" @click="personalPage = personalPaged.page - 1">上一页</button>
              <span class="mono">{{ personalPaged.page }} / {{ personalPaged.totalPages }}</span>
              <button type="button" class="v4-btn s" :disabled="personalPaged.page >= personalPaged.totalPages" @click="personalPage = personalPaged.page + 1">下一页</button>
            </span>
          </div>
        </section>
        </template>
      </UiTabsParts.Panel>

      <!-- Tab 3: 收款登记 -->
      <UiTabsParts.Panel value="receipts" class="worker-panel">
        <ReimbursementReceiptPanel v-if="stage === 'receipts'" :personal-payments="personalRecords" />
      </UiTabsParts.Panel>
    </UiTabsParts.Root>

    <ReimbursementBatchModal
      v-if="batchModalOpen"
      v-model:open="batchModalOpen"
      :selected-records="selectedPersonal.length ? selectedPersonal : personalFiltered"
      :ineligible-records="personalKpis.ineligible"
      :key-for="keyFor"
      @created="onBatchCreated"
      @fix-ineligible="personalStatus = 'unreimbursed'"
    />
    <ReimbursementBatchListModal v-if="batchListOpen" v-model:open="batchListOpen" @revoke-records="onRevokeBatchRecords" />
    <ReimbursementPanel v-if="templateOpen" kind="payment" :records="exportTargets" @close="templateOpen = false" />
    <BookkeepingDetailDrawer
      v-if="drawerOpen"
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
.worker-panel:not([hidden]) {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.bk2 {
  display: grid;
  grid-template-columns: 404px minmax(0, 1fr);
  gap: var(--gap);
  flex: 1;
  min-height: 0;
}
.ptable td {
  height: auto;
  padding: 11px 14px;
  vertical-align: top;
}
.ptable th {
  padding: 0 14px;
}
.ptable tr.grp td {
  background: #f1f5f9;
  font-weight: 600;
  padding: 10px 14px;
}
.ptable .ln2 {
  display: block;
  font-size: 12px;
  color: var(--tx3);
  margin-top: 3px;
}
.ptable .why {
  display: block;
  font-size: 11.5px;
  color: #b45309;
  margin-top: 4px;
}
@media (max-width: 1080px) {
  .bk2 {
    grid-template-columns: 1fr;
    overflow: auto;
  }
}
</style>
