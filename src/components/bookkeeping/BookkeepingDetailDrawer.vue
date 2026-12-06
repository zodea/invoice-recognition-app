<script setup lang="ts">
import { computed, reactive, shallowRef, useTemplateRef, watch } from 'vue';
import { UiModal } from '../ui/modal'
import AppIcon from '../AppIcon.vue';
import EvidenceDocument from '../EvidenceDocument.vue';
import EvidenceThumbnail from '../EvidenceThumbnail.vue';
import { directory } from '../../lib/expense-directory.ts';
import { formatMoney } from '../../lib/format.ts';
import {
  calcDraftLinesTotal,
  calcLineSubtotal,
  checkReimbursementEligibility,
  effectivePaymentMethod,
  findMatchingLedgerInvoices,
  formatPayerMethod,
  invoiceStateOf,
  isCashExemptRecord,
  isInflowPayment,
  paymentSettlementStatus,
  recordDisplayProject,
  recordStatusCapsule,
} from '../../lib/bookkeeping.ts';
import { getLedgerAttachment } from '../../lib/ledger-attachments.ts';
import { linkPaymentFile, paymentAttachmentItems } from '../../lib/payment-attachments.ts';
import { recognizePaymentEvidenceFile } from '../../lib/payment-evidence-import.ts';
import { supplierStore } from '../../lib/supplier-directory.ts';
import { invoiceStore } from '../../invoiceStore.ts';
import { dailyJournalStore } from '../../lib/daily-journal-store.ts';
import { paymentStore } from '../../lib/payment-store.ts';
import { moneyCents } from '../../lib/invoice-allocation.ts';
import {
  addPaymentInvoiceLink, effectiveLinksForPayment, invoicePaymentStats, paymentInvoiceLinkStore,
  paymentReconciliationStats, removePaymentInvoiceLink, updatePaymentInvoiceLink, VARIANCE_REASONS,
  type PaymentInvoiceLink, type VarianceReason,
} from '../../lib/payment-invoice-links.ts';
import { toast, toastError } from '../../lib/toast.ts';

import type { PaymentRow, PaymentLine, PaymentEvidenceItem } from '../../lib/payment-types.ts';
const open = defineModel<boolean>('open',{default:false});
const props = defineProps<{record?:PaymentRow|null,allowTransferToPayment?:boolean}>();
const emit = defineEmits<{save:[row:PaymentRow, onError:(message:string)=>void],delete:[row:PaymentRow],transferToPayment:[row:PaymentRow]}>();

const uploadInputRef = useTemplateRef('uploadInput');
const editing = shallowRef(false);
const actionNotice = shallowRef('');
const fullPreviewOpen = shallowRef(false);
const linkingPickerOpen = shallowRef(false);
const invoiceQuery = shallowRef('');
const allocationPreview = shallowRef<{ id: string; text: string; amount: number | null } | null>(null);
const uploading = shallowRef(false);
const attachments = shallowRef<PaymentEvidenceItem[]>([]);
const previewBlob = shallowRef<File|null>(null);
let loadToken = 0;

const draft = reactive({
  date: '',
  seller: '',
  payer: '',
  paymentMethod: '微信',
  project: '',
  buyer: '',
  total: '' as number|string,
  reimbursement: '未报销',
  invoiceState: 'none',
  cashWithoutEvidence: false,
  evidenceConfirmed: false,
  team: '',
  deliveryNumber: '',
  note: '',
  lines: [] as PaymentLine[],
});

// 原子替换附件列表，不先清空数组，避免点击「已核对」或切单时高度塌陷与重排闪动
async function loadRecordAttachments(rec?:PaymentRow|null) {
  const currentToken = ++loadToken;
  if (!rec?.id) {
    attachments.value = [];
    previewBlob.value = null;
    return;
  }
  try {
    const stored = await getLedgerAttachment('payment:' + rec.id);
    if (currentToken !== loadToken) return;
    const items = paymentAttachmentItems(rec, stored);
    attachments.value = items;
    previewBlob.value = items[0]?.blob || null;
  } catch {
    if (currentToken === loadToken) {
      attachments.value = [];
      previewBlob.value = null;
    }
  }
}

function hydrateDraft(rec?:PaymentRow|null) {
  if (!rec) return;
  const cashExempt = isCashExemptRecord(rec);
  draft.date = rec.date || '';
  draft.seller = rec.seller || '';
  draft.payer = rec.payer || '';
  draft.paymentMethod = cashExempt ? (rec.paymentMethod || '现金') : (effectivePaymentMethod(rec) || '微信');
  draft.project = rec.project || '';
  draft.buyer = rec.buyer || '';
  draft.total = rec.total ?? '';
  draft.reimbursement = rec.reimbursement || '未报销';
  draft.invoiceState = invoiceStateOf(rec);
  draft.cashWithoutEvidence = cashExempt;
  draft.evidenceConfirmed = Boolean(rec.evidenceConfirmed);
  draft.team = rec.team || '';
  draft.deliveryNumber = rec.deliveryNumber || '';
  draft.note = rec.note || '';
  draft.lines = (rec.lines?.length ? rec.lines : [{ purpose: rec.purpose || '', unit: '', quantity: '', unitPrice: '', lineAmount: rec.total || '' }])
    .map(l => ({ ...l }));
}

// 仅当切换记录 ID 或开关抽屉时重置视图与读取磁盘原件；同一条记录勾选「已核对」绝不触发重排或重读图片！
watch(
  () => [props.record?.id || '', open.value],
  ([recId, isOpen], prev) => {
    const prevId = prev?.[0] || '';
    const prevOpen = prev?.[1] || false;
    if (!isOpen || !recId) return;
    if (recId !== prevId || !prevOpen) {
      editing.value = false;
      actionNotice.value = '';
      fullPreviewOpen.value = false;
      linkingPickerOpen.value = false;
      invoiceQuery.value = '';
      allocationPreview.value = null;
      if (props.record) {
        hydrateDraft(props.record);
        loadRecordAttachments(props.record);
      }
    }
  },
  { immediate: true }
);

function onDraftCashChange(checked:boolean) {
  draft.cashWithoutEvidence = checked;
  if (checked) {
    draft.paymentMethod = '现金';
  }
}

const statusPill = computed(() => (props.record ? recordStatusCapsule(props.record) : null));
const eligibility = computed(() => (props.record ? checkReimbursementEligibility(props.record) : { ok: true, reason: '', missingFields: [] as string[] }));

const links = computed(() => props.record ? effectiveLinksForPayment(props.record.id, props.record, paymentInvoiceLinkStore.rows, invoiceStore.ledger) : []);
const settlement = computed(() => props.record && paymentSettlementStatus(props.record, paymentInvoiceLinkStore.rows, invoiceStore.ledger));
const linkedKeys = computed(() => new Set(links.value.map(link => link.ledgerKey)));
watch(() => props.record?.invoiceState, state => { draft.invoiceState = state || 'none'; });
const balance = computed(() => {
  if (!props.record) return null;
  const preview = allocationPreview.value;
  const rows = preview ? links.value.map(link => link.id === preview.id && preview.amount !== null ? { ...link, allocatedAmount: preview.amount } : link) : links.value;
  return paymentReconciliationStats(props.record, rows, invoiceStore.ledger);
});
const candidateInvoices = computed(() => {
  if (!props.record || invoiceQuery.value.trim()) return [];
  return findMatchingLedgerInvoices(props.record, invoiceStore.ledger, supplierStore.list).filter(item => !linkedKeys.value.has(item.key)).slice(0, 4);
});
const searchResults = computed(() => {
  const query = invoiceQuery.value.trim().normalize('NFKC').toLowerCase();
  return Object.entries(invoiceStore.ledger).filter(([key, entry]) => !linkedKeys.value.has(key) &&
    [key, entry.number, entry.seller, entry.date, entry.total, formatMoney(entry.total)].some(value =>
      String(value ?? '').normalize('NFKC').toLowerCase().includes(query)));
});
function quickLinkInvoice(key: string) {
  const entry = invoiceStore.ledger[key];
  if (!props.record || !entry || !balance.value) return;
  const invoice = invoicePaymentStats(key, entry, paymentInvoiceLinkStore.rows, paymentStore.rows, dailyJournalStore.rows);
  const amount = Math.max(0, Math.min(balance.value.remainingPayment, invoice.unpaidBalance));
  try {
    addPaymentInvoiceLink({ paymentId: props.record.id, ledgerKey: key, allocatedAmount: amount });
    toast('已关联发票');
  } catch (error) { toastError(String(error)); }
}
function previewAmount(id: string, event: Event) {
  const text = (event.target as HTMLInputElement).value;
  const cents = moneyCents(text);
  allocationPreview.value = { id, text, amount: cents === null ? null : cents / 100 };
}
function editLink(link: PaymentInvoiceLink, field: 'allocatedAmount' | 'varianceAmount' | 'varianceReason' | 'note', event: Event) {
  const input = event.target as HTMLInputElement;
  try {
    if (field === 'varianceReason') updatePaymentInvoiceLink(link.id, { varianceReason: input.value as VarianceReason | '' });
    else if (field === 'note') updatePaymentInvoiceLink(link.id, { note: input.value });
    else {
      const cents = moneyCents(input.value || (field === 'varianceAmount' ? 0 : ''));
      if (cents === null) throw Error('请输入有效金额，最多两位小数');
      updatePaymentInvoiceLink(link.id, { [field]: cents / 100 });
    }
  } catch (error) { input.value = String(link[field] ?? ''); toastError(String(error)); }
  finally { allocationPreview.value = null; }
}
function unlink(id: string) {
  try { removePaymentInvoiceLink(id); }
  catch (error) { toastError(String(error)); }
}

function toggleReimbursement(nextStatus:string) {
  if (!props.record) return;
  actionNotice.value = '';
  if (nextStatus === '已报销') {
    const check = checkReimbursementEligibility(props.record);
    if (!check.ok) {
      actionNotice.value = check.reason;
      hydrateDraft(props.record);
      editing.value = true;
      return;
    }
  }
  saveRecord({ ...props.record, reimbursement: nextStatus });
}

function saveRecord(record: PaymentRow) {
  actionNotice.value = '';
  emit('save', record, message => { actionNotice.value = message; });
  return !actionNotice.value;
}

function toggleEvidenceConfirmed(checked:boolean) {
  if (!props.record) return;
  saveRecord({ ...props.record, evidenceConfirmed: checked });
}

function onEditLineChange(line:PaymentLine) {
  const sub = calcLineSubtotal(line);
  if (sub > 0) line.lineAmount = sub;
  const sum = calcDraftLinesTotal(draft.lines);
  if (sum > 0) draft.total = sum;
}

function addDraftLine() {
  draft.lines.push({ purpose: '', unit: '', quantity: '', unitPrice: '', lineAmount: '' });
}

function removeDraftLine(idx:number) {
  if (draft.lines.length <= 1) {
    draft.lines[0] = { purpose: '', unit: '', quantity: '', unitPrice: '', lineAmount: '' };
  } else {
    draft.lines.splice(idx, 1);
  }
}

function saveEdits() {
  if (!props.record) return;
  actionNotice.value = '';
  const amt = Number(draft.total);
  if (!Number.isFinite(amt) || amt <= 0) {
    actionNotice.value = '请输入大于零的有效金额';
    return;
  }
  const cleanLines = draft.lines
    .filter(l => String(l.purpose || '').trim() || l.quantity !== '' || l.lineAmount !== '')
    .map(l => ({
      purpose: String(l.purpose || '').trim() || '日常明细',
      unit: String(l.unit || '').trim(),
      quantity: l.quantity ?? '',
      unitPrice: l.unitPrice ?? '',
      lineAmount: calcLineSubtotal(l) || amt,
    }));
  const resolvedMethod = draft.cashWithoutEvidence ? (draft.paymentMethod || '现金') : draft.paymentMethod;
  if (balance.value && balance.value.allocatedTotal > amt && amt >= 0) {
    actionNotice.value = '核销实付合计超过付款总额，请先调整分配金额';
    return;
  }
  const next = {
    ...props.record,
    date: draft.date,
    seller: String(draft.seller || '').trim(),
    payer: String(draft.payer || '').trim(),
    paymentMethod: resolvedMethod,
    project: String(draft.project || '').trim(),
    allocation: String(draft.project || '').trim() ? '指定工地' : props.record.allocation,
    buyer: String(draft.buyer || '').trim(),
    total: Math.round(amt * 100) / 100,
    reimbursement: settlement.value ? props.record.reimbursement : draft.reimbursement,
    invoiceState: links.value.length ? 'linked_invoice' : draft.invoiceState,
    cashWithoutEvidence: draft.cashWithoutEvidence,
    recordType: draft.cashWithoutEvidence ? '现金无凭证' : (props.record.recordType === '现金无凭证' ? '' : props.record.recordType),
    evidenceConfirmed: draft.evidenceConfirmed,
    team: String(draft.team || '').trim(),
    deliveryNumber: String(draft.deliveryNumber || '').trim(),
    note: String(draft.note || '').trim(),
    lines: cleanLines,
    purpose: cleanLines.map(l => l.purpose).filter(Boolean).join(' / ') || props.record.purpose,
  };

  if (!settlement.value && next.reimbursement === '已报销') {
    const check = checkReimbursementEligibility(next);
    if (!check.ok) {
      actionNotice.value = check.reason;
      return;
    }
  }

  if (!saveRecord(next)) return;
  editing.value = false;
  toast('已保存账目修改');
}

async function onUploadFile(event:Event) {
  const file = (event.currentTarget as HTMLInputElement).files?.[0];
  (event.currentTarget as HTMLInputElement).value = '';
  if (!file || !props.record || uploading.value) return;
  uploading.value = true;
  try {
    let candidate;
    try {
      candidate = await recognizePaymentEvidenceFile(file);
    } catch {
      candidate = { file, fields: {}, transactions: [] };
    }
    const changes = await linkPaymentFile(props.record, candidate, '付款凭证');
    const updated = { ...props.record, ...changes, evidenceConfirmed: true };
    if (!saveRecord(updated)) return;
    await loadRecordAttachments(updated);
    toast('已上传并关联付款凭证');
  } catch (err) {
    toastError('上传凭证失败：' + (err instanceof Error ? err.message : err));
  } finally {
    uploading.value = false;
  }
}
</script>

<template>
  <UiModal.Root v-model="open">
      <UiModal.Content class="detail-drawer">
        <template v-if="record">
          <header class="drawer-header">
            <div class="min-w-0">
              <UiModal.Title as="h2" class="drawer-title">账目详情与核对</UiModal.Title>
              <UiModal.Description as="p" class="drawer-sub">
                <span class="ui-money whitespace-nowrap">{{ record.date || record.dateRange || '日期未填' }}</span>
                <span v-if="settlement" class="mini-status" :class="'tone-' + settlement.tone">{{ settlement.label }}</span>
                <span v-else class="reimb-capsule" :class="record.reimbursement === '已报销' ? 'is-done' : 'is-pending'">
                  {{ record.reimbursement || '未报销' }}
                </span>
              </UiModal.Description>
            </div>
            <div class="header-actions">
              <button
                v-if="allowTransferToPayment && !record.transferredPaymentId && !isInflowPayment(record)"
                type="button"
                class="outline-sm-btn"
                @click="emit('transferToPayment', record)"
              >
                转入付款报销台账
              </button>
              <button type="button" class="ghost-btn" @click="actionNotice = ''; editing ? (editing = false) : (hydrateDraft(record), (editing = true))">
                {{ editing ? '取消编辑' : '编辑' }}
              </button>
              <UiModal.Close class="icon-close" v-bind="{'aria-label':'关闭抽屉'}">
                <AppIcon name="close" :size="16" />
              </UiModal.Close>
            </div>
          </header>
          <p v-if="actionNotice" role="alert" class="m-0 shrink-0 border-b border-danger-line bg-danger-soft px-5 py-2 text-sm text-danger">{{ actionNotice }}</p>

          <div class="drawer-body">
            <!-- 抬头概览 -->
            <div class="hero-block">
              <div class="min-w-0">
                <div class="hero-tags">
                  <span class="site-pill">{{ recordDisplayProject(record) }}</span>
                  <span v-if="statusPill && !settlement" class="mini-status" :class="'tone-' + statusPill.tone">{{ statusPill.label }}</span>
                </div>
                <h3 class="hero-seller">{{ record.seller || '未填收款方' }}</h3>
              </div>
              <div class="hero-amount ui-money" :class="{ 'is-inflow': isInflowPayment(record) }">
                {{ isInflowPayment(record) ? '+' : '' }}¥{{ formatMoney(record.total) }}
              </div>
            </div>

            <!-- 报销缺失提示条（如现金免凭尚未填付款人或使用工地） -->
            <div v-if="!editing && !isInflowPayment(record) && !eligibility.ok && eligibility.missingFields?.some(k => k === 'payer' || k === 'project')" class="missing-gate-hint">
              <span>{{ eligibility.reason }}</span>
              <button type="button" class="text-xs font-semibold text-amber-800 underline shrink-0" @click="hydrateDraft(record); editing = true">立即补全</button>
            </div>

            <section v-if="balance && !isInflowPayment(record) && !record.transferredPaymentId && !record.supplementOnly" class="invoice-banner" aria-label="付款核销">
              <div class="banner-row">
                <strong>发票核销</strong>
                <button type="button" class="primary-sm-btn" :aria-expanded="linkingPickerOpen" @click="linkingPickerOpen = !linkingPickerOpen">
                  {{ linkingPickerOpen ? '收起选择' : '关联已到发票' }}
                </button>
              </div>
              <dl class="flex flex-wrap gap-x-4 gap-y-1 text-xs ui-money" aria-live="polite">
                <div><dt>付款总额</dt><dd>¥{{ formatMoney(balance.paymentTotal) }}</dd></div>
                <div><dt>已分配核销</dt><dd>¥{{ formatMoney(balance.allocatedTotal) }}</dd></div>
                <div><dt>未分配余额</dt><dd>¥{{ formatMoney(balance.remainingPayment) }}</dd></div>
              </dl>
              <article v-for="link in links" :key="link.id" class="candidate-box">
                <div class="banner-row">
                  <div class="min-w-0 break-all"><strong>{{ invoiceStore.ledger[link.ledgerKey]?.seller }}</strong> · {{ invoiceStore.ledger[link.ledgerKey]?.number || link.ledgerKey }}</div>
                  <button type="button" class="ghost-btn" @click="unlink(link.id)">解除</button>
                </div>
                <p class="text-xs">票面 ¥{{ formatMoney(invoiceStore.ledger[link.ledgerKey]?.total) }}</p>
                <div class="edit-grid">
                  <label>本次核销实付<input type="number" step="0.01" class="edit-input" :value="allocationPreview?.id === link.id ? allocationPreview.text : link.allocatedAmount" @input="previewAmount(link.id, $event)" @change="editLink(link, 'allocatedAmount', $event)" /></label>
                  <label>未红冲差额<input type="number" step="0.01" class="edit-input" :value="link.varianceAmount" placeholder="少付为负，多付为正" @change="editLink(link, 'varianceAmount', $event)" /></label>
                  <label>差额原因<select class="edit-input" :value="link.varianceReason || ''" @change="editLink(link, 'varianceReason', $event)">
                    <option value="">请选择</option><option v-for="reason in VARIANCE_REASONS" :key="reason">{{ reason }}</option>
                  </select></label>
                  <label>备注<input class="edit-input" :value="link.note" @change="editLink(link, 'note', $event)" /></label>
                </div>
              </article>
              <div v-if="linkingPickerOpen" class="candidate-box">
                <div v-if="candidateInvoices.length" class="flex flex-wrap items-center gap-1 text-xs">
                  推荐匹配 <button v-for="item in candidateInvoices" :key="item.key" type="button" class="outline-sm-btn" @click="quickLinkInvoice(item.key)">{{ item.entry.number || item.key }}</button>
                </div>
                <input v-model="invoiceQuery" type="search" class="edit-input" aria-label="搜索台账发票" placeholder="搜索票号、销售方、金额或日期" />
                <p class="text-xs text-slate-500">找到 {{ searchResults.length }} 张可关联发票{{ searchResults.length > 50 ? '，显示前 50 张' : '' }}</p>
                <div class="max-h-56 overflow-y-auto">
                  <div v-for="[key, entry] in searchResults.slice(0, 50)" :key="key" class="cand-item">
                    <div class="min-w-0"><strong>{{ entry.seller }}</strong> · ¥{{ formatMoney(entry.total) }}<br />{{ entry.date }} · {{ entry.number || key }}</div>
                    <button type="button" class="outline-sm-btn" @click="quickLinkInvoice(key)">关联</button>
                  </div>
                </div>
              </div>
            </section>

            <!-- 编辑态表单 -->
            <section v-if="editing" class="edit-panel">
              <div class="edit-grid">
                <label><span>发生日期</span><input v-model="draft.date" type="date" class="edit-input ui-money" /></label>
                <label><span>实付金额</span><input v-model="draft.total" type="number" step="0.01" class="edit-input ui-money" /></label>
                <label class="col-span-2"><span>收款方</span><input v-model="draft.seller" class="edit-input" /></label>
                <label>
                  <span>付款人 <b v-if="!settlement" class="text-rose-600">*</b></span>
                  <input v-model="draft.payer" list="drawer-payers" :placeholder="settlement ? '' : '报销必填'" class="edit-input" />
                  <datalist id="drawer-payers"><option v-for="p in directory.people" :key="p" :value="p" /></datalist>
                </label>
                <label>
                  <span>付款方式</span>
                  <select v-model="draft.paymentMethod" class="edit-input">
                    <option v-for="m in directory.paymentMethods" :key="m" :value="m">{{ m }}</option>
                  </select>
                </label>
                <label>
                  <span>使用工地 <b v-if="!settlement" class="text-rose-600">*</b></span>
                  <input v-model="draft.project" list="drawer-projects" :placeholder="settlement ? '' : '报销必填'" class="edit-input" />
                  <datalist id="drawer-projects"><option v-for="p in directory.projects" :key="p" :value="p" /></datalist>
                </label>
                <label>
                  <span>发票状态</span>
                  <select v-model="draft.invoiceState" :disabled="!!links.length" class="edit-input">
                    <option value="none">无票垫资</option>
                    <option value="pending_invoice">待收发票</option>
                    <option value="linked_invoice">已有发票</option>
                  </select>
                </label>
                <label><span>归属公司</span><input v-model="draft.buyer" class="edit-input" /></label>
                <label><span>使用班组</span><input v-model="draft.team" class="edit-input" /></label>
                <label><span>送货单号</span><input v-model="draft.deliveryNumber" class="edit-input ui-money" /></label>
                <label v-if="!settlement">
                  <span>报销状态</span>
                  <select v-model="draft.reimbursement" class="edit-input">
                    <option>未核对</option><option>未报销</option><option>已报销</option>
                  </select>
                </label>
                <label class="col-span-2"><span>备注</span><input v-model="draft.note" class="edit-input" /></label>
              </div>

              <label v-if="!isInflowPayment(record)" class="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                <input :checked="draft.cashWithoutEvidence" type="checkbox" @change="onDraftCashChange(($event.target as HTMLInputElement).checked)" />
                <span>现金免凭（勾选后自动将付款方式设为现金）</span>
              </label>

              <div class="space-y-2">
                <div class="flex items-center justify-between text-xs font-medium text-slate-600">
                  <span>编辑材料明细</span>
                  <button type="button" class="text-blue-600" @click="addDraftLine">+ 添加一行</button>
                </div>
                <div v-for="(line, i) in draft.lines" :key="i" class="edit-line-row">
                  <input v-model="line.purpose" placeholder="名称" class="edit-input flex-1" />
                  <input v-model="line.unit" placeholder="单位" class="edit-input w-14 text-center" />
                  <input v-model="line.quantity" type="number" step="any" placeholder="数量" class="edit-input w-18 text-right ui-money" @input="onEditLineChange(line)" />
                  <input v-model="line.unitPrice" type="number" step="0.01" placeholder="单价" class="edit-input w-20 text-right ui-money" @input="onEditLineChange(line)" />
                  <button type="button" class="ghost-btn px-2" @click="removeDraftLine(i)">×</button>
                </div>
              </div>

              <div class="flex justify-end gap-2 pt-2">
                <button type="button" class="outline-sm-btn" @click="editing = false">取消</button>
                <button type="button" class="primary-sm-btn" @click="saveEdits">保存修改</button>
              </div>
            </section>

            <!-- 查看态：材料与费用明细表 -->
            <template v-else>
              <section class="detail-section">
                <h4 class="section-heading">材料与费用明细</h4>
                <div class="detail-table-wrap">
                  <table class="detail-table">
                    <thead>
                      <tr>
                        <th>名称</th>
                        <th>单位</th>
                        <th class="text-right">数量</th>
                        <th class="text-right">单价</th>
                        <th class="text-right">小计</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr
                        v-for="(line, idx) in (record.lines?.length ? record.lines : [{ purpose: record.purpose || '费用支出', lineAmount: record.total, unit:'', quantity:'', unitPrice:'' }])"
                        :key="idx"
                      >
                        <td class="purpose-cell">{{ line.purpose || '-' }}</td>
                        <td class="nowrap-cell text-slate-500">{{ line.unit || '-' }}</td>
                        <td class="nowrap-cell text-right ui-money text-slate-600">{{ line.quantity !== '' && line.quantity != null ? line.quantity : '-' }}</td>
                        <td class="nowrap-cell text-right ui-money text-slate-600">{{ line.unitPrice !== '' && line.unitPrice != null ? formatMoney(line.unitPrice) : '-' }}</td>
                        <td class="nowrap-cell text-right ui-money font-medium">{{ line.lineAmount !== '' && line.lineAmount != null ? formatMoney(line.lineAmount) : formatMoney(record.total) }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </section>

              <!-- 支付凭证原件卡片 -->
              <section class="detail-section">
                <div class="flex items-center justify-between">
                  <h4 class="section-heading">支付凭证原件</h4>
                  <input ref="uploadInput" type="file" accept="image/*,.pdf" class="sr-only" @change="onUploadFile" />
                  <button type="button" class="text-xs text-blue-600 font-medium" :disabled="uploading" @click="uploadInputRef?.click()">
                    {{ uploading ? '上传中…' : (attachments.length ? '+ 补传附件' : '+ 上传截图/PDF') }}
                  </button>
                </div>

                <div v-if="attachments.length" class="voucher-card">
                  <div class="voucher-summary">
                    <div class="voucher-thumb">
                      <EvidenceThumbnail :file="previewBlob || attachments[0]?.blob" />
                    </div>
                    <div class="min-w-0 flex-1">
                      <div class="text-xs font-medium text-slate-800 truncate">{{ attachments[0]?.name }}</div>
                      <div class="mt-1 flex items-center gap-1.5 flex-wrap">
                        <span class="voucher-tag">{{ attachments[0]?.kind || '付款凭证' }}</span>
                        <span v-if="attachments.length > 1" class="text-xs text-slate-500">共 {{ attachments.length }} 份原件</span>
                      </div>
                    </div>
                    <button type="button" class="outline-sm-btn" @click="fullPreviewOpen = !fullPreviewOpen">
                      {{ fullPreviewOpen ? '收起原件' : '查看高清原件' }}
                    </button>
                  </div>

                  <div v-if="attachments.length > 1" class="flex gap-1.5 flex-wrap pt-2">
                    <button
                      v-for="(att, i) in attachments"
                      :key="i"
                      type="button"
                      class="outline-sm-btn"
                      :class="{ '!border-blue-500 !text-blue-700': previewBlob === att.blob }"
                      @click="previewBlob = att.blob; fullPreviewOpen = true"
                    >
                      原件 {{ i + 1 }}
                    </button>
                  </div>

                  <div v-if="fullPreviewOpen && previewBlob" class="full-preview-box">
                    <EvidenceDocument :file="previewBlob" />
                  </div>

                  <label v-if="!isInflowPayment(record)" class="confirm-voucher-row">
                    <input :checked="record.evidenceConfirmed" type="checkbox" @change="toggleEvidenceConfirmed(($event.target as HTMLInputElement).checked)" />
                    <span>已核对凭证的日期、金额与收款方（核对后计入工地费用汇总）</span>
                  </label>
                </div>

                <div v-else class="voucher-empty">
                  <span>{{ isCashExemptRecord(record) ? '现金免凭（付款方式：现金）' : '暂未上传付款截图或回单' }}</span>
                  <button type="button" class="outline-sm-btn" @click="uploadInputRef?.click()">选择截图</button>
                </div>
              </section>

              <!-- 双列元数据 -->
              <section class="meta-grid">
                <div><span class="meta-label">付款人与方式：</span><strong class="meta-val">{{ formatPayerMethod(record.payer, record.paymentMethod, record) }}</strong></div>
                <div><span class="meta-label">归属公司：</span><strong class="meta-val">{{ record.buyer || '未指定' }}</strong></div>
                <div><span class="meta-label">使用班组：</span><strong class="meta-val">{{ record.team || '未填写' }}</strong></div>
                <div><span class="meta-label">送货单号：</span><strong class="meta-val ui-money">{{ record.deliveryNumber || '未填写' }}</strong></div>
                <div v-if="record.note" class="col-span-2"><span class="meta-label">备注说明：</span><span class="meta-val">{{ record.note }}</span></div>
              </section>
            </template>
          </div>

          <footer class="drawer-footer">
            <div v-if="settlement" class="flex items-center gap-1.5 text-xs">
              <span>发票核销</span><span class="mini-status" :class="'tone-' + settlement.tone">{{ settlement.label }}</span>
            </div>
            <div v-else-if="!isInflowPayment(record)" class="flex items-center gap-1.5 text-xs">
              <span class="text-slate-500">报销状态：</span>
              <button
                v-for="st in ['未报销', '已报销', '未核对']"
                :key="st"
                type="button"
                class="status-switch-btn"
                :class="{ active: record.reimbursement === st }"
                @click="toggleReimbursement(st)"
              >
                {{ st }}
              </button>
            </div>
            <button type="button" class="delete-link ml-auto" @click="emit('delete', record)">删除记录</button>
          </footer>
        </template>
      </UiModal.Content>
  </UiModal.Root>
</template>

<style scoped>
.detail-drawer {
  position: fixed; top: 0; right: 0; bottom: 0; z-index: 66;
  width: min(490px, 95vw); height: 100dvh; left: auto; margin: 0; padding: 0; background: #ffffff; border-left: 1px solid #e2e8f0;
  box-shadow: -12px 0 36px rgba(15, 23, 42, 0.08); display: flex; flex-direction: column; outline: none;
}
.drawer-header {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 16px 24px; border-bottom: 1px solid #e2e8f0; flex-shrink: 0;
}
.drawer-title { margin: 0; font-size: 16px; font-weight: 650; color: #0f172a; }
.drawer-sub { margin: 4px 0 0; display: flex; align-items: center; gap: 8px; font-size: 12px; color: #64748b; }
.reimb-capsule { padding: 1px 8px; border-radius: 999px; font-size: 11px; font-weight: 550; white-space: nowrap; }
.reimb-capsule.is-pending { background: #fffbeb; color: #b45309; }
.reimb-capsule.is-done { background: #ecfdf5; color: #047857; }
.header-actions { display: flex; align-items: center; gap: 6px; }
.ghost-btn { height: 30px; padding: 0 10px; border: 0; border-radius: 6px; background: transparent; color: #475569; font-size: 12px; font-weight: 500; white-space: nowrap; }
.ghost-btn:hover { background: #f1f5f9; color: #0f172a; }
.icon-close { width: 30px; height: 30px; border: 0; border-radius: 6px; background: transparent; color: #64748b; display: grid; place-items: center; }
.icon-close:hover { background: #f1f5f9; color: #0f172a; }
.drawer-body {
  flex: 1; min-height: 0; overflow-y: auto; padding: 20px 24px;
  display: flex; flex-direction: column; gap: 18px; scrollbar-gutter: stable;
}
.hero-block { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; padding-bottom: 14px; border-bottom: 1px solid #f1f5f9; }
.hero-tags { display: flex; align-items: center; gap: 6px; margin-bottom: 6px; }
.site-pill { padding: 2px 8px; border-radius: 999px; background: #f1f5f9; color: #475569; font-size: 11px; font-weight: 500; white-space: nowrap; }
.mini-status { padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 550; white-space: nowrap; }
.mini-status.tone-warn { background: #fffbeb; color: #b45309; }
.mini-status.tone-ok { background: #ecfdf5; color: #047857; }
.mini-status.tone-brand { background: #eff6ff; color: #1d4ed8; }
.mini-status.tone-danger { background: #fff1f2; color: #be123c; }
.mini-status.tone-neutral { background: #f1f5f9; color: #475569; }
.hero-seller { margin: 0; font-size: 16px; font-weight: 650; color: #0f172a; line-height: 1.35; }
.hero-amount { font-size: 22px; font-weight: 700; color: #0f172a; white-space: nowrap; }
.hero-amount.is-inflow { color: #047857; }
.missing-gate-hint {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 9px 12px; border-radius: 8px; background: #fffbeb; border: 1px solid #fde68a;
  color: #92400e; font-size: 12px;
}
.invoice-banner { padding: 12px 14px; border-radius: 10px; background: #eff6ff; border: 1px solid #dbeafe; display: flex; flex-direction: column; gap: 10px; }
.banner-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.candidate-box { padding-top: 8px; border-top: 1px solid #dbeafe; display: flex; flex-direction: column; gap: 6px; }
.cand-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 10px; border-radius: 7px; background: #ffffff; font-size: 12px; }
.primary-sm-btn { height: 30px; padding: 0 12px; border: 0; border-radius: 7px; background: #2563eb; color: #ffffff; font-size: 12px; font-weight: 600; white-space: nowrap; }
.primary-sm-btn:hover:not(:disabled) { background: #1d4ed8; }
.outline-sm-btn { height: 28px; padding: 0 10px; border: 1px solid #cbd5e1; border-radius: 6px; background: #ffffff; color: #334155; font-size: 12px; font-weight: 500; white-space: nowrap; }
.outline-sm-btn:hover { background: #f8fafc; }
.detail-section { display: flex; flex-direction: column; gap: 10px; }
.section-heading { margin: 0; font-size: 13px; font-weight: 650; color: #1e293b; }
.detail-table-wrap { overflow-x: auto; border: 1px solid #e2e8f0; border-radius: 8px; }
.detail-table { width: 100%; border-collapse: collapse; font-size: 12px; }
.detail-table th { padding: 8px 10px; background: #f8fafc; border-bottom: 1px solid #e2e8f0; color: #64748b; font-weight: 500; white-space: nowrap; text-align: left; }
.detail-table td { padding: 9px 10px; border-bottom: 1px solid #f1f5f9; color: #1e293b; }
.detail-table tbody tr:last-child td { border-bottom: 0; }
.purpose-cell { min-width: 120px; }
.nowrap-cell { white-space: nowrap; }
.voucher-card { padding: 12px; border-radius: 10px; background: #f8fafc; border: 1px solid #e2e8f0; display: flex; flex-direction: column; gap: 10px; }
.voucher-summary { display: flex; align-items: center; gap: 12px; }
.voucher-thumb { width: 68px; height: 48px; border-radius: 6px; overflow: hidden; border: 1px solid #e2e8f0; background: #ffffff; flex-shrink: 0; display: grid; place-items: center; }
.voucher-tag { padding: 1px 7px; border-radius: 999px; background: #ecfdf5; color: #047857; font-size: 11px; font-weight: 550; }
.full-preview-box { max-height: 360px; overflow: hidden; border-radius: 8px; background: #ffffff; }
.confirm-voucher-row { display: flex; align-items: center; gap: 7px; font-size: 12px; color: #334155; cursor: pointer; }
.voucher-empty { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 12px 14px; border-radius: 8px; background: #f8fafc; border: 1px dashed #cbd5e1; font-size: 12px; color: #64748b; }
.meta-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 16px; padding-top: 14px; border-top: 1px solid #f1f5f9; font-size: 12px; color: #64748b; }
.meta-val { color: #1e293b; font-weight: 500; }
.edit-panel { display: flex; flex-direction: column; gap: 12px; padding: 14px; border-radius: 10px; background: #f8fafc; border: 1px solid #e2e8f0; }
.edit-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; font-size: 12px; color: #475569; }
.edit-grid label { display: flex; flex-direction: column; gap: 4px; }
.edit-input { height: 32px; padding: 0 8px; border-radius: 6px; border: 1px solid #cbd5e1; background: #ffffff; color: #0f172a; font-size: 12px; }
.edit-line-row { display: flex; align-items: center; gap: 6px; }
.drawer-footer { display: flex; align-items: center; gap: 12px; padding: 12px 24px; border-top: 1px solid #e2e8f0; background: #fafbfd; flex-shrink: 0; }
.status-switch-btn { height: 26px; padding: 0 9px; border-radius: 999px; border: 1px solid #cbd5e1; background: #ffffff; color: #475569; font-size: 11px; }
.status-switch-btn.active { border-color: #2563eb; background: #eff6ff; color: #1d4ed8; font-weight: 600; }
.delete-link { border: 0; background: transparent; color: #be123c; font-size: 12px; padding: 4px 6px; }
.delete-link:hover { text-decoration: underline; }
</style>
