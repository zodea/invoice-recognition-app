<script setup lang="ts">
import type { InvoiceFact } from '../lib/invoice-domain.ts'
import { errorText } from '../lib/invoice-ui-types.ts'
import type { KeyedInvoice } from '../lib/invoice-ui-types.ts'
defineSlots<{navigation():import('vue').VNode[]}>()
function optionName(name = '') {
  const chars = Array.from(name);
  return chars.length > 38 ? chars.slice(0, 21).join('') + '…' + chars.slice(-14).join('') : name;
}
import { formatMoney as money } from "../lib/format.ts";
import { isMultiProject, projectNames, projectExpenseRows, projectAllocationState } from '../lib/invoice-allocation.ts';
import { useExpenseOptions } from "../composables/useExpenseOptions";
const expenseChoices = useExpenseOptions();
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { UiModal } from './ui/modal';
import EvidenceDocument from './EvidenceDocument.vue';
import EvidenceThumbnail from './EvidenceThumbnail.vue';
import DocumentImage from './DocumentImage.vue';
import { activePaymentAttachments, paymentAttachmentItems } from '../lib/payment-attachments.ts';
import type { PaymentEvidenceItem } from '../lib/payment-types.ts';
import { extractRedFlushRefs, findRedBlueCounterparts } from '../lib/invoice-red-flush.ts';
import { invoiceStatusTags } from '../lib/invoice-status-display.ts';
import { invoiceActions, invoiceStore } from "../invoiceStore.ts";
import { dailyJournalStore } from '../lib/daily-journal-store.ts';
import { paymentStore } from '../lib/payment-store.ts';
import { invoicePaymentStats, paymentInvoiceLinkStore, removePaymentInvoiceLink } from '../lib/payment-invoice-links.ts';
import { supplementLedgerKeys, supplementType, unlinkInvoiceSupplement, writeInvoiceSupplements } from '../lib/invoice-supplements.ts';
import { toastError } from '../lib/toast.ts';
import { deductionStatus, missingReimbursementFields } from "../lib/invoice-ledger-state.ts";
import { getLedgerAttachment, saveLedgerAttachment } from "../lib/ledger-attachments";
import { rotateImageUrl } from '../lib/image-utils.ts';
import { isPdf } from '../lib/file-utils.ts';

import { invoiceProblems } from "../lib/invoice-review";
const editing = ref(false);
const allocationOpen = ref(false);
const detailTab = ref<'face' | 'pay' | 'alloc' | 'print'>('face');
const props = withDefaults(defineProps<{entry:KeyedInvoice;version?:number;editInitially?:boolean;initialSupplement?:string}>(),{version:0,initialSupplement:''});
const emit = defineEmits<{close:[];'attachment-change':[];'select-entry':[key:string]}>();
const counterparts = computed(() => findRedBlueCounterparts(props.entry, invoiceStore.ledger));
const remarkRefs = computed(() => extractRedFlushRefs(props.entry.remark || ''));
const paymentStats = computed(() => invoicePaymentStats(props.entry.key, props.entry, paymentInvoiceLinkStore.rows, paymentStore.rows, dailyJournalStore.rows));
const settlement = computed(() => {
  const { paidAllocatedTotal, unpaidBalance } = paymentStats.value;
  if (paidAllocatedTotal <= 0) return { label: '未支付', tone: 'neutral' } as const;
  return unpaidBalance <= 0.01 ? { label: '已支付', tone: 'ok' } as const : { label: '部分支付', tone: 'brand' } as const;
});
type VoucherResult = { receipts: PaymentEvidenceItem[]; error?: string };
const paymentVoucherMap = shallowRef(new Map<string, VoucherResult>());
const openVoucher = shallowRef<PaymentEvidenceItem | null>(null);
const fullPdfUrl = shallowRef('');
const showFullPdf = shallowRef(false);
watch(openVoucher, (voucher, _, onCleanup) => {
  showFullPdf.value = false;
  fullPdfUrl.value = '';
  if (!voucher || !isPdf(voucher)) return;
  const url = URL.createObjectURL(voucher.blob.slice(0, voucher.blob.size, 'application/pdf'));
  fullPdfUrl.value = url;
  onCleanup(() => URL.revokeObjectURL(url));
});
watch([() => props.entry.key, () => paymentStats.value.links, () => props.version], async ([, links], _, onCleanup) => {
  let active = true;
  onCleanup(() => { active = false; });
  openVoucher.value = null;
  paymentVoucherMap.value = new Map();
  const items = await Promise.all(links.map(async ({ paymentId, payment }): Promise<[string, VoucherResult]> => {
    try {
      const stored = await getLedgerAttachment('payment:' + paymentId);
      const attachments = activePaymentAttachments(payment || {}, paymentAttachmentItems(payment || {}, stored));
      const receipts = attachments.filter(item => item.kind === '付款凭证' || (item.hash && item.hash === payment?.evidenceHash));
      return [paymentId, { receipts }];
    } catch (error) {
      return [paymentId, { receipts: [], error: '回单读取失败：' + errorText(error) }];
    }
  }));
  if (active) paymentVoucherMap.value = new Map(items);
}, { immediate: true });
function unlinkPayment(id: string) {
  try { removePaymentInvoiceLink(id); }
  catch (error) { toastError(errorText(error)); }
}
const availableVouchers = computed(() => invoiceStore.supplements.filter(record =>
  supplementType(record.fields) === '付款凭证附件' && !supplementLedgerKeys(record).includes(props.entry.key)));
const voucherHash = ref('');
watch(() => props.entry.key, () => { voucherHash.value = ''; });
async function attachVoucher() {
  if (!voucherHash.value) return;
  try {
    await invoiceActions.confirmSupplementLink(voucherHash.value, props.entry.key);
    voucherHash.value = '';
    await loadAttachment();
    emit('attachment-change');
  } catch (error) { toastError(errorText(error)); }
}
watch(() => props.entry.key, () => { editing.value = props.editInitially; }, { immediate: true });

const attachment = ref<import('../lib/legacy-ledger-attachments.ts').Supplement|import('../lib/legacy-ledger-attachments.ts').Attachment|null>(null);
const attachmentBundle = ref<import('../lib/legacy-ledger-attachments.ts').Attachment|null>(null), selectedAttachment = ref(props.initialSupplement);
const attachmentTab = ref(props.initialSupplement ? 'supplements' : 'original');
const isTrip = (item:import('../lib/legacy-ledger-attachments.ts').FileMetadata) => /行程单/.test([item.type, item.name].filter(Boolean).join(' '));
const trips = computed(() => (attachmentBundle.value?.supplements || []).filter(isTrip));
const others = computed(() => (attachmentBundle.value?.supplements || []).filter(item => !isTrip(item)));
const attachmentTabs = computed(() => [
  {value:'original',label:'主发票原件'},
  ...(trips.value.length ? [{value:'supplements',label:'行程单附件 (' + trips.value.length + ')'}] : []),
  ...(others.value.length ? [{value:'others',label:'其他附件 (' + others.value.length + ')'}] : []),
]);
watch(attachmentTabs, tabs => {
  if (!tabs.some(item => item.value === attachmentTab.value)) attachmentTab.value = 'original';
});
function unlinkSelectedSupplement() {
  const hash = selectedAttachment.value;
  if (!hash) return;
  try {
    const record = invoiceStore.supplements.find(item => item.hash === hash);
    if (!record || record.ledgerKey === props.entry.key) invoiceActions.unlinkSupplement(hash);
    else {
      if (invoiceStore.savingIntake) throw Error('正在保存，请稍候');
      unlinkInvoiceSupplement(record, {
        getLedger: () => invoiceStore.ledger, saveLedger: ledger => invoiceActions.applyExpensePreview({ ledger }),
        getRecords: () => invoiceStore.supplements,
        saveRecords: rows => { writeInvoiceSupplements(rows); invoiceStore.supplements = rows; },
      }, props.entry.key);
      invoiceStore.attachmentVersion++;
    }
    selectedAttachment.value = '';
    void loadAttachment();
    emit('attachment-change');
  } catch (err) {
    message.value = `取消关联失败：${errorText(err)}`;
  }
}
const rotation = ref(0);
watch(attachmentTab, value => {
  const files = value === 'original' ? [] : value === 'supplements' ? trips.value : others.value;
  if (!files.some(file => file.hash === selectedAttachment.value)) selectedAttachment.value = files[0]?.hash || '';
  rotation.value = 0;
  zoom.value = 100;
});
const images = ref<(string|null)[]>([]);
const message = ref("");
const formMessage = ref("");
const zoom = ref(100);
const loading = ref(true);
let displayedSource = '';
let displayedSlot = '';
let generation = 0;
const isPdfAttachment = computed(() => isPdf(attachment.value));
const missing = computed(() => missingReimbursementFields(props.entry));
const detailTotals = computed(() => {
  const lines = props.entry.details || [];
  const sum = (key:'amount'|'total'|'tax') => {
    if (!lines.length || lines.some(line => line[key] === "" || line[key] == null || !Number.isFinite(Number(line[key])))) return "";
    return Math.round(lines.reduce((sum, line) => sum + Number(line[key]), 0) * 100) / 100;
  };
  const total = props.entry.total === "" || props.entry.total == null ? sum("total") : props.entry.total;
  return { amount: sum("amount"), tax: sum("tax"), total };
});
function clearImages() { for (const url of images.value) if (url?.startsWith("blob:")) URL.revokeObjectURL(url); images.value = []; }
async function imagePreviewUrl(blob:Blob, angle:number) {
  const original = URL.createObjectURL(blob);
  let result;
  try { result = await rotateImageUrl(original, angle); return result; }
  finally { if (result !== original) URL.revokeObjectURL(original); }
}
async function loadAttachment() {
  const current = ++generation;
  const angle = rotation.value;
  const slot = JSON.stringify([props.entry.key, attachmentTab.value, selectedAttachment.value, angle]);
  if (displayedSlot && slot !== displayedSlot) { clearImages(); attachment.value = null; displayedSource = ''; displayedSlot = ''; }
  loading.value = true; message.value = "";
  try {
    const found = await getLedgerAttachment(props.entry.key);
    if (current !== generation) return;
    attachmentBundle.value = found || null;
    if (selectedAttachment.value === 'first') {
      const initial = found?.supplements?.[0];
      if (initial) {
        attachmentTab.value = isTrip(initial) ? 'supplements' : 'others';
        selectedAttachment.value = initial.hash ?? '';
        return;
      }
    }
    if (attachmentTab.value !== 'original' && !selectedAttachment.value) {
      const first = (attachmentTab.value === 'supplements' ? trips.value : others.value)[0];
      if (first) { selectedAttachment.value = first.hash ?? ''; return; }
    }
    const source = attachmentTab.value === 'original' ? (found?.blob ? found : null)
      : found?.supplements?.find(item => item.hash === selectedAttachment.value);
    if (!source?.blob) { clearImages(); attachment.value = null; displayedSource = ''; return; }
    const identity = JSON.stringify([slot, source.hash, source.savedAt, source.linkedAt, source.name, source.blob.size, source.blob.type]);
    // 台账状态刷新也会触发附件检查；原件未变时保留已经显示的图片。
    if (identity === displayedSource && images.value.length) return;
    let result;
    if (isPdf(source)) {
      const { renderPdfPages } = await import('../lib/pdftext.ts');
      result = await renderPdfPages(source.blob, { maxPages: 20, scale: 2, rotation: angle, maxPixels: 360000 });
    } else {
      result = [await imagePreviewUrl(source.blob, angle)];
    }
    if (result[0]) await new Promise(resolve => {
      const image = new Image();
      image.onload = image.onerror = resolve;
      if (result[0]) image.src = result[0];
    });
    if (current !== generation) { result.forEach(url => url && URL.revokeObjectURL(url)); return; }
    clearImages();
    attachment.value = source;
    images.value = result;
    displayedSource = identity;
    displayedSlot = slot;
    message.value = result.some(Boolean) ? "" : "无法生成预览，请检查原件。";
  } catch (err) { if (current === generation) message.value = `原件读取失败：${errorText(err)}`; }
  finally { if (current === generation) loading.value = false; }
}
watch(() => props.entry.key, () => { selectedAttachment.value=props.initialSupplement; attachmentBundle.value=null; });
watch([() => props.entry.key, () => props.version, attachmentTab, selectedAttachment, rotation], loadAttachment, { immediate: true });
watch(() => props.entry.key, () => { formMessage.value = ""; zoom.value = 100; });
onBeforeUnmount(() => { generation++; clearImages(); });
async function attach([file]:File[]) {
  if (!file) return;
  const key = props.entry.key;
  try { await saveLedgerAttachment(key, file); emit("attachment-change"); }
  catch (err) { message.value = `保存失败：${errorText(err)}`; }
}
function updateValue(key:string, value:string) {
  try { const r=invoiceActions.updateReconciliation(props.entry.key,{[key]:value});formMessage.value=r.ok?"":r.message ?? ""; } catch(error) { formMessage.value="保存失败："+errorText(error); }
}
function update(key:keyof InvoiceFact, event:Event) {
  if (!(event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement)) return;
  try {
    const result = invoiceActions.updateReconciliation(props.entry.key, { [key]: event.target.value });
    if (!result.ok) { event.target.value = String(props.entry[key] || (key === "reimbursement" ? "未核对" : "")); formMessage.value = result.message ?? ""; }
    else formMessage.value = "";
  } catch (err) { formMessage.value = `保存失败：${errorText(err)}`; }
}
</script>

<template>
  <section class="detail-pane" aria-label="发票对照详情">
    <header class="detail-heading">
      <strong class="ui-money">发票 {{ entry.number || '无号码' }}</strong>
      <slot name="navigation" />
      <div class="ml-auto flex flex-wrap gap-2">
        <button v-if="!editing" type="button" class="ui-btn-primary" @click="editing = true">进入编辑</button>
        <button v-else type="button" class="ui-btn" @click="editing = false">返回查看</button>
        <button type="button" class="ui-btn" aria-label="关闭详情" @click="emit('close')">关闭</button>
      </div>
    </header>
    <div class="comparison-body">
      <section :aria-busy="loading" class="preview-pane" aria-label="发票原件预览">
        <div v-if="attachmentTabs.length > 1" class="border-b border-line bg-panel px-3 py-2">
          <UiTabs v-model="attachmentTab" label="选择原件类型" :items="attachmentTabs">
            <template #default="{item}"><template v-if="item.value === 'supplements'">
              <div v-if="trips.length" class="mt-2 flex items-center gap-2">
                <select v-model="selectedAttachment" class="ui-input min-w-0 flex-1" aria-label="选择行程单附件">
                  <option v-for="file in trips" :key="file.hash" :value="file.hash" :title="file.name">{{ optionName(file.name) }}</option>
                </select>
                <button v-if="selectedAttachment" type="button" class="ui-btn-sm text-danger shrink-0" @click="unlinkSelectedSupplement">取消关联</button>
              </div>
            </template>
            <template v-else-if="item.value === 'others'">
              <div class="mt-2 flex items-center gap-2">
                <select v-model="selectedAttachment" class="ui-input min-w-0 flex-1" aria-label="选择其他附件">
                  <option v-for="file in others" :key="file.hash" :value="file.hash" :title="file.name">{{ file.type }} · {{ optionName(file.name) }}</option>
                </select>
                <button v-if="selectedAttachment" type="button" class="ui-btn-sm text-danger shrink-0" @click="unlinkSelectedSupplement">取消关联</button>
              </div>
            </template></template>
          </UiTabs>
        </div>
        <UiDocumentViewport v-model:zoom="zoom" class="flex-1" :ready="!!images.length" :min-zoom="75"
          :reset-zoom-key="entry.key + ':' + attachmentTab" :reset-key="selectedAttachment + ':' + rotation"
          canvas-class="preview-scroll" label="票面预览，拖动平移，Ctrl 加滚轮缩放">
          <template #toolbar="{changeZoom,resetZoom}">
        <div class="preview-toolbar">
          <MiddleEllipsis class="min-w-0 flex-1 text-xs text-ink-secondary" :text="attachment?.name || (attachmentTab === 'original' ? '尚未关联原件' : '未选择附件')" :tail="14" />
          <div class="preview-actions shrink-0">
            <button class="ui-btn-sm" :disabled="zoom <= 75" aria-label="缩小发票" @click="changeZoom(-25)">−</button>
            <button class="ui-btn-sm ui-money" aria-label="重置发票缩放" @click="resetZoom">{{ zoom }}%</button>
            <button class="ui-btn-sm" :disabled="zoom >= 400" aria-label="放大发票" @click="changeZoom(25)">＋</button>
            <button class="ui-btn-sm" :disabled="!attachment" aria-label="旋转发票 90 度" @click="rotation = (rotation + 90) % 360">旋转</button>
            <ImportFileDialog v-if="attachmentTab === 'original'" compact :label="attachmentBundle?.blob ? '更换原件' : '关联原件'" accept=".pdf,.png,.jpg,.jpeg,.webp,.gif,.bmp" @files="attach" />
          </div>
        </div>
          </template>
          <template #empty>
          <div v-if="!loading && !attachment && !message && attachmentTab === 'original'" class="preview-empty"><strong>还没有关联发票原件</strong><p>识别发票后可自动匹配，也可手动关联 PDF 或图片。</p></div>
          <p v-if="loading || message" class="preview-loading" role="status">{{ message || '正在加载预览…' }}</p>
          </template>
          <template #default><div v-for="(url, index) in images" :key="index" class="preview-page">
            <DocumentImage :file="attachment?.blob" :name="attachment?.name" :src="url ?? undefined" :page-number="index + 1" :rotation="rotation" :alt="`发票原件第 ${index + 1} 页`" draggable="false" />
          </div>
          <p v-if="isPdfAttachment && images.length === 20" class="preview-note">预览最多显示前 20 页。</p>
          </template>
        </UiDocumentViewport>

      </section>
      <aside class="detail-scroll v4-scope" aria-label="票面和报销信息" tabindex="0">
        <div class="hero" style="margin-bottom:10px">
          <div class="row" style="align-items:flex-start">
            <div style="min-width:0">
              <div class="lb truncate">{{ entry.seller || '—' }} → {{ entry.buyer || '—' }}</div>
              <div class="big"><small>¥</small>{{ money(entry.total) }}</div>
            </div>
            <span class="sp1"></span>
            <InvoiceTypeTags :entry="entry" />
          </div>
          <div class="ln">
            <span>开票<b>{{ entry.date || '—' }}</b></span>
            <span>不含税<b>¥{{ money(entry.amount) }}</b></span>
            <span>税额<b>¥{{ money(entry.tax) }}</b></span>
            <span>工地<b>{{ isMultiProject(entry) ? `${(entry.projectAllocations || []).length} 个分摊` : (entry.project || entry.allocation || '待确认') }}</b></span>
          </div>
        </div>

        <div class="detail-status mb-2"><UiTag :tone="settlement.tone">{{ settlement.label }}</UiTag><span :class="{ deducted: deductionStatus(entry) === '已抵税' }">抵税：{{ deductionStatus(entry) }}</span><span>报销：{{ entry.reimbursement || '未核对' }}</span><UiTag v-for="tag in invoiceStatusTags(entry, true)" :key="tag.label" :tone="tag.tone">{{ tag.label }}</UiTag></div>

        <p v-if="invoiceProblems(entry).length" class="form-notice mb-2">待复核：{{ invoiceProblems(entry).join("、") }}</p>
        <InvoiceReviewEditor v-if="editing" :entry="entry" @close="editing=false" />

        <div class="v4-mtabs">
          <button type="button" :class="{ on: detailTab === 'face' }" @click="detailTab = 'face'">票面信息</button>
          <button type="button" :class="{ on: detailTab === 'pay' }" @click="detailTab = 'pay'">付款核销<b v-if="paymentStats.links.length">{{ paymentStats.links.length }}</b></button>
          <button type="button" :class="{ on: detailTab === 'alloc' }" @click="detailTab = 'alloc'">归属与报销</button>
          <button type="button" :class="{ on: detailTab === 'print' }" @click="detailTab = 'print'">打印与批次</button>
        </div>

        <div v-show="detailTab === 'face'">
          <p v-if="entry.reviewedAt" class="fs12 muted mt-2">已人工复核</p>
          <p v-if="entry.reimbursementPeriod" class="fs12 muted mt-1">报销期间：{{ entry.reimbursementPeriod }}（具体日期以原记录为准）</p>
          <h3>票面信息</h3>
          <dl class="detail-grid">
            <div><dt>开票日期</dt><dd>{{ entry.date || '—' }}</dd></div><div><dt>票种</dt><dd><InvoiceTypeTags :entry="entry" /></dd></div>
            <div class="wide"><dt>销售方</dt><dd>{{ entry.seller || '—' }}</dd></div><div class="wide"><dt>购买方</dt><dd>{{ entry.buyer || '—' }}</dd></div>
            <div v-if="entry.service" class="wide"><dt>费用名称</dt><dd>{{ entry.service }}</dd></div>
            <div v-if="entry.remark" class="wide"><dt>票面备注</dt><dd>{{ entry.remark }}</dd></div>
            <div><dt>金额</dt><dd>{{ money(entry.amount) }}</dd></div><div><dt>税额</dt><dd>{{ money(entry.tax) }}</dd></div>
            <div><dt>价税合计</dt><dd>{{ money(entry.total) }}</dd></div><div><dt>有效抵扣税额</dt><dd>{{ money(entry.validTax) }}</dd></div>
            <div><dt>票种标签</dt><dd>{{ entry.typeLabel || '—' }}</dd></div><div><dt>勾选时间</dt><dd>{{ entry.selectionTime || '—' }}</dd></div>
            <div><dt>官方勾选状态</dt><dd>{{ entry.officialSelection || '—' }}</dd></div><div><dt>发票状态</dt><dd>{{ entry.invoiceStatus || '—' }}</dd></div>
            <div v-if="entry.invoiceSource"><dt>发票来源</dt><dd>{{ entry.invoiceSource }}</dd></div>
            <div v-if="entry.redLockFlag"><dt>红字锁定标志</dt><dd>{{ entry.redLockFlag }}</dd></div>
            <div v-if="entry.redConfirmNo || remarkRefs.redConfirmNo"><dt>红字确认单号</dt><dd>{{ entry.redConfirmNo || remarkRefs.redConfirmNo }}</dd></div>
            <div v-if="counterparts.blueTarget || entry.redOffsetTargetNumber || remarkRefs.redOffsetTargetNumber" class="wide">
              <dt>对应蓝字原票</dt><dd><button v-if="counterparts.blueTarget" class="ui-btn-sm" @click="emit('select-entry', counterparts.blueTarget.key)">{{ counterparts.blueTarget.number || counterparts.blueTarget.key }}</button>
              <span v-else>{{ entry.redOffsetTargetNumber || remarkRefs.redOffsetTargetNumber }}（台账未收录）</span></dd>
            </div>
            <div v-if="counterparts.redOffsets.length" class="wide"><dt>关联红字冲红票</dt><dd class="flex flex-wrap gap-1">
              <button v-for="red in counterparts.redOffsets" :key="red.key" class="ui-btn-sm" @click="emit('select-entry', red.key)">{{ red.number || red.key }}</button>
            </dd></div>
            <div><dt>红字蓝字 / 正数</dt><dd>{{ entry.redBlue || '—' }}</dd></div>
          </dl>
          <template v-if="entry.details?.length">
            <h3>发票明细 · {{ entry.details.length }} 行</h3>
            <div class="detail-lines"><table><thead><tr><th>项目</th><th>数量 / 单位</th><th>税率</th><th>金额</th><th>税额</th></tr></thead><tbody><tr v-for="(line, index) in entry.details" :key="index"><td>{{ line.service || '—' }}<small v-if="line.specification">{{ line.specification }}</small></td><td>{{ line.quantity || '—' }} {{ line.unit }}</td><td>{{ line.rate || '—' }}</td><td>{{ money(line.amount) }}</td><td>{{ money(line.tax) }}</td></tr></tbody><tfoot><tr><th colspan="3">明细合计</th><td>{{ money(detailTotals.amount) }}</td><td>{{ money(detailTotals.tax) }}</td></tr></tfoot></table></div>
            <div class="detail-total">价税合计 <strong>{{ money(detailTotals.total) }}</strong></div>
          </template>
        </div>

        <section v-show="detailTab === 'pay'" aria-label="关联付款凭证（M:N）" class="mt-3">
          <div class="sec">
            <h4><span class="bar"></span>核销进度<span class="sp1"></span><UiTag :tone="settlement.tone">{{ settlement.label }}</UiTag></h4>
            <p class="section-note">累计核销实付 ¥{{ money(paymentStats.paidAllocatedTotal) }} / 票面 ¥{{ money(paymentStats.invoiceTotal) }} · 未付余额 ¥{{ money(paymentStats.unpaidBalance) }}</p>
            <div class="prog mt-2" style="height:8px"><i :style="{ width: Math.min(100, paymentStats.invoiceTotal > 0 ? Math.round(paymentStats.paidAllocatedTotal / paymentStats.invoiceTotal * 100) : 0) + '%', background: '#10b981' }"></i></div>
          </div>
          <div class="sec">
            <h4><span class="bar"></span>关联付款<span class="pill n">{{ paymentStats.links.length }} 笔</span></h4>
            <article v-for="link in paymentStats.links" :key="link.id" class="paycard">
              <div class="r1">
                <strong>{{ link.payment?.date || link.payment?.dateRange || '日期未填' }} · 收款方 {{ link.payment?.seller || link.paymentId }}</strong>
                <span class="sp1"></span>
                <button type="button" class="v4-btn s d" @click="unlinkPayment(link.id)">解除关联</button>
              </div>
              <p class="fs12 soft">付款人 {{ link.payment?.payer || '未填' }} · 核销实付 ¥{{ money(link.allocatedAmount) }}</p>
              <p v-if="link.varianceAmount || link.varianceReason" class="pill w">未红冲差额 ¥{{ money(link.varianceAmount ?? 0) }} {{ link.varianceReason }}</p>
              <p v-if="link.note" class="fs12 break-words">备注：{{ link.note }}</p>
              <div v-for="(voucher, index) in paymentVoucherMap.get(link.paymentId)?.receipts" :key="voucher.hash || index" class="voucher">
                <DocumentImage v-if="isPdf(voucher)" :file="voucher.blob" :name="voucher.name" class="h-13 w-19 rounded border border-line object-contain" alt="回单首页" />
                <EvidenceThumbnail v-else :file="voucher.blob" />
                <span class="min-w-0 flex-1 break-all fs12">{{ voucher.name }}</span>
                <button type="button" class="v4-btn s" :aria-label="'查看回单原件 ' + voucher.name" @click="openVoucher = voucher">查看回单原件</button>
              </div>
              <p v-if="!paymentVoucherMap.get(link.paymentId)?.receipts.length" class="section-note">
                {{ paymentVoucherMap.get(link.paymentId)?.error || (paymentVoucherMap.has(link.paymentId) ? '暂无付款回单原件' : '正在读取回单…') }}
              </p>
            </article>
            <p v-if="!paymentStats.links.length" class="section-note">暂无关联付款</p>
            <div v-if="availableVouchers.length" class="row mt-3">
              <select v-model="voucherHash" class="sel" aria-label="选择付款凭证附件">
                <option value="">选择付款凭证附件</option>
                <option v-for="voucher in availableVouchers" :key="voucher.hash" :value="voucher.hash">{{ voucher.name }}</option>
              </select>
              <button type="button" class="v4-btn l" style="flex:none" :disabled="!voucherHash || invoiceStore.savingIntake" @click="attachVoucher">关联附件</button>
            </div>
          </div>
        </section>

        <div v-show="detailTab === 'alloc'">
          <div class="sec mt-3">
            <h4><span class="bar"></span>工地归属<span class="sp1"></span><button type="button" class="v4-btn s" @click="allocationOpen = true">工地分配</button></h4>
            <template v-if="isMultiProject(entry)">
              <p class="section-note">{{ projectAllocationState(entry).label }} · {{ projectNames(entry) || '尚未指定工地' }}</p>
              <div class="split" v-for="(row, index) in projectExpenseRows(entry)" :key="index">
                <div><b>{{ row.project }}</b><div v-if="row.remark" class="fs12 muted">{{ row.remark }}</div></div>
                <span></span>
                <b class="mono">¥{{ money(row.total) }}</b>
              </div>
            </template>
            <p v-else class="section-note">{{ entry.project || entry.allocation || '待确认' }}</p>
            <p v-if="entry.expenseOwner" class="section-note">费用归属人：{{ entry.expenseOwner }}</p>
            <p v-if="entry.assignmentNote" class="section-note">归属备注：{{ entry.assignmentNote }}</p>
          </div>
          <InvoiceProjectAllocationDialog v-if="allocationOpen" :entry="entry" @close="allocationOpen = false" />

          <div class="sec">
            <h4><span class="bar"></span>个人报销</h4>
            <dl v-if="!editing" class="detail-grid">
              <div><dt>报销日期</dt><dd>{{ entry.reimbursementDate || '—' }}</dd></div>
              <div><dt>报销人</dt><dd>{{ entry.reimburser || '—' }}</dd></div>
              <div><dt>付款账户 / 付款人</dt><dd>{{ entry.payer || '—' }}</dd></div>
              <div><dt>付款方式</dt><dd>{{ entry.payment || '—' }}</dd></div>
              <div class="wide"><dt>用途</dt><dd>{{ entry.purpose || '—' }}</dd></div>
              <div><dt>自定义标签</dt><dd>{{ entry.tags || '—' }}</dd></div>
            </dl>
            <template v-else>
              <label class="f mb-2">付款账户 / 付款人<input class="in" :value="entry.payer || ''" placeholder="付款账户或付款人" @change="update('payer', $event)" /></label>
              <label class="f mb-2">报销日期<input class="in" type="date" :value="entry.reimbursementDate || ''" @change="update('reimbursementDate', $event)" /></label>
              <p v-if="entry.reimbursement === '已报销' && missing.length" class="form-notice">这条已有报销记录还缺少：{{ missing.join('、') }}，请补充。</p>
              <p v-if="formMessage" class="form-notice" role="status">{{ formMessage }}</p>
              <div class="detail-fields">
                <label>报销人<SearchSelect :model-value="entry.reimburser || ''" :options="expenseChoices.reimburser" label="报销人" @update:model-value="updateValue('reimburser', $event)" /></label>
                <label v-if="!isMultiProject(entry)">工地<SearchSelect :model-value="entry.project || ''" :options="expenseChoices.project" label="工地" @update:model-value="updateValue('project', $event)" /></label>
                <label class="wide">用途<SearchSelect :model-value="entry.purpose || ''" :options="expenseChoices.purpose" label="用途" allow-custom @update:model-value="updateValue('purpose', $event)" /></label>
                <label>报销状态<select class="sel" :value="entry.reimbursement || '未核对'" @change="update('reimbursement', $event)"><option>未核对</option><option>已报销</option><option>未报销</option></select></label>
                <label>付款方式<SearchSelect :model-value="entry.payment || ''" :options="expenseChoices.payment" label="付款方式" @update:model-value="updateValue('payment', $event)" /></label>
                <label class="wide">自定义标签<SearchTags :model-value="entry.tags || ''" :options="expenseChoices.tags" @update:model-value="updateValue('tags', $event)" /></label>
              </div>
            </template>
          </div>
        </div>

        <div v-show="detailTab === 'print'">
          <div class="sec mt-3">
            <h4><span class="bar"></span>打印与复核</h4>
            <dl class="detail-grid">
              <div><dt>打印状态</dt><dd><span class="pill" :class="entry.printed ? 'o' : 'n'">{{ entry.printed ? '已打印' : '未打印' }}</span></dd></div>
              <div><dt>打印日期</dt><dd>{{ entry.printedAt || '—' }}</dd></div>
              <div><dt>人工复核</dt><dd>{{ entry.reviewedAt || '—' }}</dd></div>
            </dl>
          </div>
          <div class="sec">
            <h4><span class="bar"></span>批次记录<span class="pill n">{{ entry.batches?.length || 0 }}</span></h4>
            <div v-if="entry.batches?.length" class="timeline">
              <div v-for="(batch, index) in entry.batches" :key="index" class="tl">
                <b>{{ batch.name || batch.id || '批次' }}</b>
                <span>{{ batch.date || '—' }}</span>
              </div>
            </div>
            <p v-else class="section-note">暂无批次记录</p>
          </div>
        </div>
      </aside>
    </div>
    <UiModal.Root :model-value="!!openVoucher" @update:model-value="value => { if (!value) openVoucher = null }">
      <UiModal.Content class="ui-dialog flex h-[85dvh] w-[min(92vw,960px)] flex-col overflow-hidden">
        <header class="ui-section-header">
          <div class="min-w-0"><UiModal.Title>付款回单原件</UiModal.Title>
            <UiModal.Description class="break-all text-xs text-ink-secondary">{{ openVoucher?.name }}</UiModal.Description></div>
          <div class="flex items-center gap-2">
            <button v-if="fullPdfUrl" type="button" class="ui-btn" @click="showFullPdf = !showFullPdf">{{ showFullPdf ? '返回回单预览' : '查看完整 PDF' }}</button>
            <UiModal.Close class="ui-btn">关闭</UiModal.Close>
          </div>
        </header>
        <object v-if="showFullPdf && openVoucher" :data="fullPdfUrl" type="application/pdf" aria-label="完整付款回单 PDF" class="min-h-0 w-full flex-1">
          <a class="ui-btn" :href="fullPdfUrl" :download="openVoucher.name">保存完整 PDF 原件</a>
        </object>
        <EvidenceDocument v-else-if="openVoucher" :file="openVoucher.blob" fill-height class="min-h-0" />
      </UiModal.Content>
    </UiModal.Root>
  </section>
</template>

<style scoped>
.allocation-detail-row{display:flex;justify-content:space-between;gap:12px;padding:7px 0;border-bottom:1px solid #edf1f5;font-size:12px}.allocation-detail-row small{display:block;margin-top:3px;color:#64748b}.allocation-detail-row b{white-space:nowrap;font-variant-numeric:tabular-nums}
.detail-pane{width:100%;height:100%;display:flex;flex-direction:column;min-height:0;background:#fff}.detail-heading{flex:none;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 20px;border-bottom:1px solid #dfe5ed}.detail-heading strong{font-size:14px;overflow-wrap:anywhere}.detail-heading .btn{flex:none}.detail-eyebrow{font-size:11px;color:#64748b;margin-bottom:3px}.comparison-body{display:flex;flex:1;min-height:0;min-width:0}.preview-pane{flex:1;min-width:0;display:flex;flex-direction:column;background:#f1f4f8}.preview-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;background:#fff;border-bottom:1px solid #e3e9f0}.preview-title{display:flex;flex-direction:column;min-width:0;gap:2px}.preview-title strong{font-size:13px}.preview-title span{font-size:11px;color:#64748b;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.preview-actions{display:flex;align-items:center;gap:5px;flex:none;font-size:12px}:deep(.preview-scroll){position:relative;scrollbar-gutter:stable;flex:1;min-height:0;overflow:auto;padding:20px}.preview-page{margin:0 auto 16px;min-width:75%;background:white;border:1px solid #dce3eb;box-shadow:0 2px 10px rgba(15,23,42,.08)}.preview-page img{display:block;width:100%;height:auto}.preview-empty{display:grid;justify-items:center;align-content:center;min-height:250px;color:#475569;text-align:center}.preview-empty p,.preview-note,.preview-foot,.section-note{font-size:12px;color:#64748b;line-height:1.6}.preview-foot{flex:none;padding:7px 16px;background:#fff;border-top:1px solid #e3e9f0}.detail-scroll{scrollbar-gutter:stable;flex:none;width:45%;min-width:0;overflow:auto;padding:20px 22px;border-left:1px solid #e3e9f0}.detail-scroll h3{font-size:14px;margin:22px 0 10px}.detail-status{display:flex;gap:6px;flex-wrap:wrap;font-size:11px}.detail-status>span:not(.ui-tag){padding:4px 7px;background:#f1f5f9;border-radius:4px;color:#475569}.detail-status .deducted{background:#edf9f1;color:#166534}.detail-status .red-tag{background:#fef2f2;color:#b91c1c}.detail-grid,.detail-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin:0;font-size:12px}.detail-grid .wide,.detail-fields .wide{grid-column:span 2}.detail-grid>div,.detail-fields label{min-width:0}.detail-grid dt,.detail-fields label{color:#64748b}.detail-grid dd{margin:4px 0 0;color:#172033;overflow-wrap:anywhere}.detail-fields label{display:grid;gap:5px}.detail-fields input,.detail-fields select{width:100%;min-width:0}.detail-lines{overflow-x:auto}.detail-lines table{border-collapse:collapse;width:max-content;min-width:100%;font-size:11px}.detail-lines th,.detail-lines td{text-align:left;padding:8px;border-bottom:1px solid #edf1f5;vertical-align:top;white-space:nowrap}.detail-lines td:first-child{white-space:normal;min-width:140px;max-width:220px;overflow-wrap:anywhere}.detail-lines small{display:block;color:#64748b}.detail-total{text-align:right;padding:10px 8px;font-size:12px}.detail-total strong{margin-left:8px}.form-notice{padding:8px;background:#fffbeb;color:#92400e;font-size:12px;border-radius:5px}.section-note{margin:8px 0}.preview-actions .btn{padding:5px 8px}
@media(max-width:900px){.detail-scroll{width:45%}.preview-toolbar{align-items:flex-start;flex-wrap:wrap}.preview-actions{flex-wrap:wrap}}
@media(max-width:720px){
  .comparison-body{display:grid;grid-template-rows:minmax(150px, .7fr) minmax(0, 1fr)}
  .preview-pane,.detail-scroll{min-height:0}
  .detail-scroll{width:auto;padding:12px;border-left:0;border-top:1px solid #e3e9f0}
  .detail-heading{flex-wrap:wrap;padding:10px 12px}
}
.preview-loading{position:sticky;top:0;z-index:2;margin:0;height:0;overflow:visible;font-size:12px;color:#475569;pointer-events:none}
.detail-heading { flex-wrap:wrap; padding:8px 12px; }
.preview-toolbar { padding:6px 10px; }
.preview-scroll.can-pan { cursor:grab; touch-action:none; }
.preview-scroll.panning { cursor:grabbing; user-select:none; }
.detail-scroll { padding:14px; }
.v4-mtabs { display:flex; gap:20px; border-bottom:1px solid var(--bd2); margin-top:6px; }
.v4-mtabs button { height:40px; border:0; background:transparent; color:var(--tx2); font-weight:500; position:relative; cursor:pointer; font-size:13px; }
.v4-mtabs button.on { color:var(--a-d); font-weight:650; }
.v4-mtabs button.on::after { content:""; position:absolute; left:0; right:0; bottom:-1px; height:2px; border-radius:2px; background:var(--a); }
.v4-mtabs b { margin-left:4px; font-size:11px; color:var(--tx3); }
@media(max-width:680px) {
  .comparison-body { display:grid; grid-template-rows:minmax(170px,45%) minmax(0,1fr); }
  .preview-pane { min-height:0; }
  .detail-scroll { width:auto; border-left:none; border-top:1px solid #e3e6ea; }
}
</style>
