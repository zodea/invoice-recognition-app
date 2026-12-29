<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { UiTabsParts } from '../components/ui/tabs.ts';
import { UiModal } from '../components/ui/modal.ts';
import AppIcon from '../components/AppIcon.vue';
import ConfirmAction from '../components/ConfirmAction.vue';
import InvoiceLedgerDetail from '../components/InvoiceLedgerDetail.vue';
import BookkeepingDetailDrawer from '../components/bookkeeping/BookkeepingDetailDrawer.vue';
import PaymentImportWorkbench from '../components/bookkeeping/PaymentImportWorkbench.vue';
import PaymentInvoicesStage from '../components/payments/PaymentInvoicesStage.vue';
import PaymentLedgerStage, { type ProjectPaymentViewRow } from '../components/payments/PaymentLedgerStage.vue';
import PaymentQuickRegisterModal from '../components/payments/PaymentQuickRegisterModal.vue';
import type { DrillMode } from '../components/payments/payment-workbench-helpers.ts';
import { invoiceStore } from '../invoiceStore.ts';
import { inferPaymentAccountBook, invoiceSettlementBadge } from '../lib/account-book.ts';
import { useConfirmation } from '../composables/useConfirmation.ts';
import { directory } from '../lib/expense-directory.ts';
import { formatMoney } from '../lib/format.ts';
import { flushLocalData } from '../lib/local-data.ts';
import { listLedgerAttachmentMetadata } from '../lib/ledger-attachments.ts';
import { linkPaymentFile } from '../lib/payment-attachments.ts';
import { paymentStore, savePayments } from '../lib/payment-store.ts';
import {
  hasPaymentInvoiceLink,
  paymentInvoiceLinkStore,
  paymentReconciliationStats,
  type PaymentInvoiceLink,
} from '../lib/payment-invoice-links.ts';
import { filterBookkeepingRecords, isCashExemptRecord, isInflowPayment } from '../lib/bookkeeping.ts';
import { supplierStore } from '../lib/supplier-directory.ts';
import { findSupplierByName } from '../lib/v4-analytics.ts';
import { toast, toastError, toastInfo, toastWarn } from '../lib/toast.ts';
import type { PaymentRow, PaymentSelection } from '../lib/payment-types.ts';
import type { PaymentBatchEntry } from '../composables/usePaymentBatch.ts';

const emit = defineEmits<{
  'open-archive-site': [project: string];
  'open-supplier': [nameOrId: string];
}>();

const importStudioRef = useTemplateRef<InstanceType<typeof PaymentImportWorkbench>>('importStudio');
const invoicesStageRef = useTemplateRef<InstanceType<typeof PaymentInvoicesStage>>('invoicesStage');
const { confirmation, requestConfirmation, answerConfirmation } = useConfirmation();

const stageTab = shallowRef<'invoices' | 'ledger' | 'import'>('invoices');
function setStage(value: unknown) {
  if (value === 'invoices' || value === 'ledger' || value === 'import') stageTab.value = value;
}

const drillMode = shallowRef<DrillMode>('time');
const activeSiteName = shallowRef('');
const activeSupplierName = shallowRef('');
const activeSupplierProfile = computed(() => findSupplierByName(supplierStore.list, activeSupplierName.value) || null);

const attachmentKeys = ref<Set<string>>(new Set());
async function refreshAttachments() {
  try {
    const rows = await listLedgerAttachmentMetadata();
    attachmentKeys.value = new Set(rows.filter(r => r.hasOriginal).map(r => r.key));
  } catch { /* ignore */ }
}
onMounted(refreshAttachments);
watch(() => invoiceStore.attachmentVersion, refreshAttachments);

const stageDesc = computed(() => ({
  invoices: '按工地、分供方、年份查看工程发票的收票与付款情况',
  ledger: '登记和核销每一笔工程付款，追踪凭证是否补齐',
  import: '导入付款清单与截图，逐笔配图、平账后入库',
}[stageTab.value]));

const allBooks = shallowRef(false);
const batchPeriod = shallowRef('');
const savingImport = shallowRef(false);
const regPayOpen = shallowRef(false);
const drawerOpen = shallowRef(false);
const activeRecordId = shallowRef('');
const activeRecord = computed(() => paymentStore.rows.find(r => r.id === activeRecordId.value) || null);

const selectedInvoiceKey = shallowRef('');
const selectedInvoice = computed(() => {
  const key = selectedInvoiceKey.value;
  const entry = invoiceStore.ledger[key];
  return key && entry ? { ...entry, key } : null;
});

function paymentBook(row: PaymentRow) {
  return inferPaymentAccountBook(row, { hasInvoiceLinks: hasPaymentInvoiceLink(row), buyerArchive: directory.buyers });
}

const projectPayments = computed(() =>
  filterBookkeepingRecords(paymentStore.rows).filter(
    row => !isInflowPayment(row) && !row.transferredPaymentId && (allBooks.value || paymentBook(row) === 'project')
  )
);

const allProjectPaymentRows = computed<ProjectPaymentViewRow[]>(() => {
  const groups = new Map<string, PaymentInvoiceLink[]>();
  for (const link of paymentInvoiceLinkStore.rows) {
    const list = groups.get(link.paymentId);
    if (list) list.push(link);
    else groups.set(link.paymentId, [link]);
  }
  return projectPayments.value.map(record => {
    const stats = paymentReconciliationStats(record, groups.get(record.id) ?? [], invoiceStore.ledger);
    const badge = invoiceSettlementBadge({}, {
      invoiceTotal: stats.paymentTotal,
      paidAllocatedTotal: stats.allocatedTotal,
      unpaidBalance: stats.remainingPayment,
    }, 'project');
    const status = badge.label === '未支付' ? '待核销' : badge.label;
    const voucher = isCashExemptRecord(record)
      ? '现金免凭'
      : record.evidenceConfirmed || record.evidenceHash || record.evidenceName
        ? '已有凭证'
        : '待补凭证';
    return { record, stats, status, voucher };
  });
});

const pendingPayCount = computed(() => allProjectPaymentRows.value.filter(r => r.status === '待核销' || r.voucher === '待补凭证').length);
const pendingVerifyCount = computed(() => allProjectPaymentRows.value.filter(r => r.status === '待核销').length);
const pendingVoucherCount = computed(() => allProjectPaymentRows.value.filter(r => r.voucher === '待补凭证').length);

function openRecordDrawer(record: PaymentRow) {
  if (!record?.id) return;
  activeRecordId.value = record.id;
  drawerOpen.value = true;
}

function openSupplierFromLedger(seller: string) {
  stageTab.value = 'invoices';
  activeSupplierName.value = seller;
  drillMode.value = 'supplier-detail';
  invoicesStageRef.value?.openSupplierDetail(seller);
}

function saveDrawerRecord(updated: PaymentRow, onError: (message: string) => void) {
  try {
    savePayments(paymentStore.rows.map(r => (r.id === updated.id ? { ...updated } : r)));
  } catch (error) {
    onError('保存失败：' + (error instanceof Error ? error.message : String(error)));
  }
}

async function deleteDrawerRecord(record: PaymentRow) {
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

async function handleImportCommit(entries: PaymentBatchEntry[]) {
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
      const merge = (items?: PaymentSelection[]) => [...new Map([...(items || []), ...plan].map(p => [p.hash, p])).values()];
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
            r.id === job.id
              ? {
                  ...r,
                  ...changes,
                  pendingCopies: r.pendingCopies?.filter(p => p.hash !== job.candidate.hash),
                  evidenceConfirmed: hasVoucher ? true : r.evidenceConfirmed,
                }
              : r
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

async function openExternalFilesOrRecord(files?: File[], id?: string) {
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
  <div class="v4-page" :class="{ fill: stageTab === 'import' }">
    <ConfirmAction v-if="confirmation" :request="confirmation" @answer="answerConfirmation" />

    <UiTabsParts.Root :model-value="stageTab" class="flex min-h-0 flex-1 flex-col" style="gap:var(--gap)" @update:model-value="setStage">
      <header class="ph">
        <span class="hic"><AppIcon name="payment" :size="22" /></span>
        <div>
          <h1>工程付款管理</h1>
          <p>{{ stageDesc }}</p>
        </div>
        <UiTabsParts.List class="ptabs" label="工作阶段切换">
          <UiTabsParts.Item value="invoices">收票登记</UiTabsParts.Item>
          <UiTabsParts.Item value="ledger">
            付款管理<b v-if="pendingPayCount">{{ pendingPayCount }}</b>
          </UiTabsParts.Item>
          <UiTabsParts.Item value="import">导入清单与配图核对</UiTabsParts.Item>
        </UiTabsParts.List>
        <div class="sp1"></div>
        <div class="acts">
          <button
            v-if="stageTab === 'invoices' && drillMode === 'site-detail'"
            type="button"
            class="v4-btn"
            @click="emit('open-archive-site', activeSiteName)"
          >
            <AppIcon name="external" :size="16" />在费用汇总中查看
          </button>
          <button
            v-if="stageTab === 'invoices' && drillMode === 'supplier-detail' && activeSupplierProfile"
            type="button"
            class="v4-btn"
            @click="emit('open-supplier', activeSupplierProfile.id)"
          >
            <AppIcon name="edit" :size="16" />编辑档案
          </button>
          <button v-if="stageTab !== 'import'" type="button" class="v4-btn p" @click="regPayOpen = true">
            <AppIcon name="plus" :size="16" />登记付款
          </button>
        </div>
      </header>

      <!-- Tab 1: 收票登记 -->
      <UiTabsParts.Panel value="invoices" class="stage-panel" style="gap:var(--gap)">
        <PaymentInvoicesStage
          ref="invoicesStage"
          v-model:drill-mode="drillMode"
          v-model:active-site-name="activeSiteName"
          v-model:active-supplier-name="activeSupplierName"
          :attachment-keys="attachmentKeys"
          @select-invoice="selectedInvoiceKey = $event"
          @open-payment-record="openRecordDrawer"
          @open-supplier-library="emit('open-supplier', $event)"
        />
      </UiTabsParts.Panel>

      <!-- Tab 2: 付款管理 -->
      <UiTabsParts.Panel value="ledger" class="stage-panel" style="gap:var(--gap)">
        <PaymentLedgerStage
          v-model:all-books="allBooks"
          :project-payments="projectPayments"
          :all-project-payment-rows="allProjectPaymentRows"
          :pending-verify-count="pendingVerifyCount"
          :pending-voucher-count="pendingVoucherCount"
          @open-record="openRecordDrawer"
          @open-supplier-detail="openSupplierFromLedger"
        />
      </UiTabsParts.Panel>

      <!-- Tab 3: 导入清单与配图核对 -->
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
            <label class="row fs12 soft nowrap">
              <span>清单期间</span>
              <input v-model="batchPeriod" class="in" style="width:150px;height:34px" placeholder="如：2026年四季度" />
            </label>
          </template>
        </PaymentImportWorkbench>
      </UiTabsParts.Panel>
    </UiTabsParts.Root>

    <PaymentQuickRegisterModal v-model:open="regPayOpen" />

    <UiModal.Root :model-value="!!selectedInvoice" @update:model-value="value => { if (!value) selectedInvoiceKey = '' }">
      <UiModal.Content class="ui-dialog ledger-detail-dialog z-51 flex flex-col overflow-hidden w-[92vw] max-w-[1280px] h-[86vh]">
        <UiModal.Title class="sr-only">发票详情</UiModal.Title>
        <InvoiceLedgerDetail
          v-if="selectedInvoice"
          :key="selectedInvoice.key"
          :entry="selectedInvoice"
          :version="invoiceStore.attachmentVersion"
          @select-entry="selectedInvoiceKey = $event"
          @close="selectedInvoiceKey = ''"
        />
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
.stage-panel:not([hidden]) {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
</style>
