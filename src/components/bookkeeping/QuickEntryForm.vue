<script setup lang="ts">
import { computed, defineAsyncComponent, onActivated, onDeactivated, reactive, ref, shallowRef, watch } from 'vue';
import { defaultWindow, useEventListener } from '@vueuse/core';
import UiFileDropzone from '../ui/UiFileDropzone.vue';
import { UiModal } from '../ui/modal';
import AppIcon from '../AppIcon.vue';
import EvidenceThumbnail from '../EvidenceThumbnail.vue';
import V4DateInput from '../v4/V4DateInput.vue';
import V4SiteCombobox from '../v4/V4SiteCombobox.vue';
import { directory, suggestAllocation } from '../../lib/expense-directory.ts';
import { formatMoney } from '../../lib/format.ts';
import {
  INFLOW_KINDS,
  PERSONAL_PROJECT_LABEL,
  calcDraftLinesTotal,
  calcLineSubtotal,
} from '../../lib/bookkeeping.ts';
import { emptySupplier, matchSupplierExact, saveSuppliers, supplierStore } from '../../lib/supplier-directory.ts';
import { toast, toastInfo, toastWarn } from '../../lib/toast.ts';
import type { PaymentCandidate, QuickEntrySubmission } from '../../lib/payment-types.ts';

const EvidenceDocument = defineAsyncComponent(() => import('../EvidenceDocument.vue'));

const props = withDefaults(defineProps<{
  recentProjects?: string[];
  defaultPayer?: string;
  defaultPaymentMethod?: string;
  historicalPayers?: string[];
  saving?: boolean;
  active?: boolean;
}>(), {
  recentProjects: () => [],
  historicalPayers: () => [],
  active: true,
});

const emit = defineEmits<{ submit: [value: QuickEntrySubmission] }>();

const entryKinds = [
  { id: 'site_expense', label: '工地支出' },
  { id: 'personal_expense', label: '个人开销' },
  { id: 'inflow', label: '备用金 / 回款' },
] as const;

const paymentSubKinds = ['转账截图', '货拉拉 / 运输行程单', '收据 / 白条', '订单详情', '其他附件'] as const;
const invoiceSubKinds = ['普通发票', '专用发票', '医疗票据'] as const;

const recognizing = shallowRef(false);
const attachments = ref<PaymentCandidate[]>([]);
const activeAttIdx = shallowRef(0);
const modalPreviewOpen = shallowRef(false);
const aliasPickerOpen = shallowRef(false);
const aliasTargetId = shallowRef('');
const sellerDismissed = shallowRef(false);
const recognizedRawSeller = shallowRef('');

function todayIso() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function emptyLine() {
  return { purpose: '', unit: '', quantity: '', unitPrice: '' };
}

const form = reactive({
  kind: 'site_expense',
  inflowKind: INFLOW_KINDS[0] ?? '备用金拨入',
  voucherType: 'payment' as 'payment' | 'invoice',
  voucherSubType: '转账截图',
  date: todayIso(),
  payer: props.defaultPayer || directory.people[0] || '',
  paymentMethod: props.defaultPaymentMethod || directory.paymentMethods[0] || '微信',
  project: props.recentProjects[0] || directory.projects[0] || '',
  buyer: directory.buyers[0] || '',
  seller: '',
  amount: '',
  amountManual: false,
  invoiceNumber: '',
  invoiceTax: '',
  invoiceRate: '',
  invoiceState: 'pending',
  cashWithoutEvidence: false,
  team: '',
  deliveryNumber: '',
  refund: '',
  note: '',
  lines: [emptyLine()],
});

const currentAttachment = computed(() => attachments.value[activeAttIdx.value] || null);
const payerChoices = computed(() => [...new Set([...directory.people, ...props.historicalPayers].filter(Boolean))]);
const paymentMethods = computed(() => (directory.paymentMethods?.length ? directory.paymentMethods : ['微信', '支付宝', '银行转账', '现金', '其他']));
const linesTotal = computed(() => calcDraftLinesTotal(form.lines));

const matchedSupplier = computed(() => {
  const s = form.seller.trim();
  return s ? matchSupplierExact(supplierStore.list, s)?.supplier || null : null;
});

watch(() => form.project, project => {
  if (!project) return;
  const defaultBuyer = directory.projectMeta?.[project]?.defaultBuyer;
  if (defaultBuyer) form.buyer = defaultBuyer;
});

watch(() => form.voucherType, type => {
  if (type === 'invoice') {
    if (!invoiceSubKinds.includes(form.voucherSubType as typeof invoiceSubKinds[number])) {
      form.voucherSubType = '专用发票';
    }
    form.invoiceState = 'received';
  } else {
    if (!paymentSubKinds.includes(form.voucherSubType as typeof paymentSubKinds[number])) {
      form.voucherSubType = '转账截图';
    }
    if (form.invoiceState === 'received') form.invoiceState = 'pending';
  }
});

function syncCalculatedAmount() {
  if (!form.amountManual) {
    form.amount = linesTotal.value > 0 ? linesTotal.value.toFixed(2) : '';
  }
}

function onLineInput() {
  form.amountManual = false;
  syncCalculatedAmount();
}

function onCashCheckChange(checked: boolean) {
  form.cashWithoutEvidence = checked;
  if (checked) form.paymentMethod = '现金';
}

function addLine() {
  form.lines.push(emptyLine());
}

function removeLine(index: number) {
  if (form.lines.length <= 1) form.lines[0] = emptyLine();
  else form.lines.splice(index, 1);
  form.amountManual = false;
  syncCalculatedAmount();
}

function applySellerIntelligence(sellerName: string) {
  const clean = String(sellerName || '').trim();
  if (!clean) return;
  recognizedRawSeller.value = clean;
  sellerDismissed.value = false;
  const matched = matchSupplierExact(supplierStore.list, clean);
  if (matched?.supplier?.name) {
    form.seller = matched.supplier.name;
    if (!form.project && matched.supplier.project) form.project = matched.supplier.project;
  }
  const suggested = suggestAllocation(form.seller || clean, form.buyer);
  if (suggested) {
    if (suggested.project) form.project = suggested.project;
    if (suggested.buyer) form.buyer = suggested.buyer;
  }
}

function addSupplierNow() {
  const name = form.seller.trim();
  if (!name) return;
  const next = emptySupplier();
  next.name = name;
  if (recognizedRawSeller.value && recognizedRawSeller.value !== name) {
    next.aliases = [recognizedRawSeller.value];
  }
  next.project = form.project || '';
  saveSuppliers([next, ...supplierStore.list]);
  sellerDismissed.value = true;
  toast(`已将「${name}」加入分供方库`);
}

function saveAsSupplierAlias() {
  const alias = (recognizedRawSeller.value || form.seller).trim();
  const target = supplierStore.list.find(s => s.id === aliasTargetId.value);
  if (!alias || !target) return;
  const aliases = [...new Set([...(target.aliases || []), alias])];
  saveSuppliers(supplierStore.list.map(s => (s.id === target.id ? { ...s, aliases } : s)));
  form.seller = target.name;
  aliasPickerOpen.value = false;
  aliasTargetId.value = '';
  toast(`已将「${alias}」设为「${target.name}」的别名`);
}

async function processEvidenceFiles(files: File[]) {
  if (!files.length || recognizing.value) return;
  recognizing.value = true;
  try {
    for (const file of files) {
      const placeholder: PaymentCandidate = { file, fields: {}, warnings: [] };
      attachments.value.push(placeholder);
      const idx = attachments.value.length - 1;
      activeAttIdx.value = idx;
      try {
        const { recognizePaymentEvidenceFile } = await import('../../lib/payment-evidence-import.ts');
        const candidate = await recognizePaymentEvidenceFile(file);
        attachments.value[idx] = candidate;
        const f = candidate.fields || {};
        if (idx === 0) {
          if (f.direction === 'income') {
            form.kind = 'inflow';
            form.inflowKind = '商家退款';
          }
          if (f.date) form.date = f.date;
          if (f.seller || f.counterparty) {
            form.seller = f.seller || f.counterparty || '';
            applySellerIntelligence(form.seller);
          }
          if (f.total !== '' && f.total != null && Number.isFinite(Number(f.total))) {
            form.amount = Number(f.total).toFixed(2);
            form.amountManual = true;
            if (form.lines.length === 1 && !form.lines[0]!.purpose && f.message) {
              form.lines[0]!.purpose = f.message;
            }
          }
          // 识别是否像发票
          if (/发票|医疗/.test(String(f.kind || f.text || ''))) {
            form.voucherType = 'invoice';
            if (/专用/.test(String(f.text || ''))) form.voucherSubType = '专用发票';
            else if (/医疗/.test(String(f.text || ''))) form.voucherSubType = '医疗票据';
            else form.voucherSubType = '普通发票';
          }
          const hintParts = [form.seller, form.amount ? `¥${form.amount}` : ''].filter(Boolean);
          toastInfo(hintParts.length ? `已识别凭证：${hintParts.join(' · ')}` : '已载入原件预览，可对照原图补全信息');
        }
      } catch (err) {
        attachments.value[idx] = { file, fields: {}, warnings: [err instanceof Error ? err.message : String(err)] };
        if (idx === 0) toastWarn('已载入原件预览，自动识别未完成：' + (err instanceof Error ? err.message : err));
      }
    }
  } finally {
    recognizing.value = false;
  }
}

function removeAttachment(idx: number) {
  attachments.value.splice(idx, 1);
  if (activeAttIdx.value >= attachments.value.length) {
    activeAttIdx.value = Math.max(0, attachments.value.length - 1);
  }
}

const viewActive = shallowRef(true);
onActivated(() => { viewActive.value = true; });
onDeactivated(() => { viewActive.value = false; });
const pasteEnabled = computed(() => props.active && viewActive.value && !props.saving && !recognizing.value && !modalPreviewOpen.value);

function onPaste(event: ClipboardEvent) {
  if (!pasteEnabled.value) return;
  const items = Array.from(event.clipboardData?.items || []);
  const imgItem = items.find(item => item.type.startsWith('image/'));
  if (!imgItem) return;
  const blob = imgItem.getAsFile();
  if (!blob) return;
  event.preventDefault();
  const ext = (blob.type.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '');
  const named = new File([blob], `粘贴截图_${todayIso()}.${ext}`, { type: blob.type });
  void processEvidenceFiles([named]);
}
useEventListener(() => (pasteEnabled.value ? defaultWindow : undefined), 'paste', onPaste);

function handleSubmit() {
  if (props.saving || recognizing.value) return;
  emit('submit', {
    draft: {
      kind: form.kind,
      inflowKind: form.inflowKind,
      voucherType: form.voucherType,
      voucherSubType: form.voucherSubType,
      date: form.date,
      payer: form.payer,
      paymentMethod: form.cashWithoutEvidence ? '现金' : form.paymentMethod,
      project: form.kind === 'personal_expense' ? PERSONAL_PROJECT_LABEL : form.project,
      buyer: form.buyer,
      seller: form.seller,
      amount: form.amount,
      invoiceNumber: form.voucherType === 'invoice' ? form.invoiceNumber : undefined,
      invoiceTax: form.voucherType === 'invoice' ? form.invoiceTax : undefined,
      invoiceRate: form.voucherType === 'invoice' ? form.invoiceRate : undefined,
      invoiceState: form.voucherType === 'invoice' ? 'received' : form.invoiceState,
      cashWithoutEvidence: form.cashWithoutEvidence,
      team: form.team,
      deliveryNumber: form.deliveryNumber,
      refund: form.refund,
      note: form.note,
      lines: form.lines.map(l => ({ ...l })),
    },
    evidenceCandidate: attachments.value[0] || null,
    extraEvidenceCandidates: attachments.value.slice(1),
    onSuccess: () => {
      form.seller = '';
      form.amount = '';
      form.amountManual = false;
      form.invoiceNumber = '';
      form.invoiceTax = '';
      form.invoiceRate = '';
      form.team = '';
      form.deliveryNumber = '';
      form.refund = '';
      form.note = '';
      form.cashWithoutEvidence = false;
      form.lines = [emptyLine()];
      attachments.value = [];
      activeAttIdx.value = 0;
      recognizedRawSeller.value = '';
      sellerDismissed.value = false;
      modalPreviewOpen.value = false;
    },
  });
}
</script>

<template>
  <section class="card qe" aria-label="快速记一笔">
    <UiFileDropzone
      v-slot="{ pickFiles }"
      class="flex min-h-0 flex-1 flex-col"
      accept="image/*,.pdf,.png,.jpg,.jpeg,.bmp,.tiff,.tif,.gif,.webp"
      multiple
      :disabled="recognizing || saving"
      @files="processEvidenceFiles"
      @invalid="toastWarn"
    >
      <div class="ch">
        <h3>快速记一笔</h3>
        <span class="sp1"></span>
        <button
          type="button"
          class="v4-btn s l"
          :disabled="recognizing || saving"
          title="支持 Ctrl+V 粘贴截图或拖入图片/PDF"
          @click="pickFiles"
        >
          <AppIcon name="image" :size="15" />
          {{ recognizing ? '识别中…' : '贴图识别' }}
        </button>
        <span class="fs11 muted">或 Ctrl+V / 拖入</span>
      </div>

      <div class="cb qe-scroll">
        <div class="seg" role="radiogroup" aria-label="记账类型">
          <button
            v-for="opt in entryKinds"
            :key="opt.id"
            type="button"
            :class="{ on: form.kind === opt.id }"
            @click="form.kind = opt.id"
          >
            {{ opt.label }}
          </button>
        </div>

        <!-- 原件预览卡片（支持多附件缩略图切换） -->
        <div v-if="currentAttachment" class="orig">
          <div class="opv" title="点击放大查看原件" @click="modalPreviewOpen = true">
            <EvidenceThumbnail :file="currentAttachment.file" />
            <span class="cnt">{{ activeAttIdx + 1 }} / {{ attachments.length }}</span>
            <button type="button" class="zoom" aria-label="大图查看" @click.stop="modalPreviewOpen = true">
              <AppIcon name="eye" :size="14" />
            </button>
          </div>
          <div class="info">
            <div class="row nowrap">
              <b style="font-size:13px">原件</b>
              <span class="pill" :class="form.voucherType === 'invoice' ? 'a' : 'o'" style="height:22px">
                {{ form.voucherType === 'invoice' ? '识别为发票' : '识别为付款截图' }}
              </span>
              <button type="button" class="v4-btn g s ico ml-auto" title="移除当前附件" @click="removeAttachment(activeAttIdx)">
                <AppIcon name="close" :size="13" />
              </button>
            </div>
            <dl class="kvs">
              <dt>{{ form.voucherType === 'invoice' ? '销售方' : '收款方' }}</dt>
              <dd :title="currentAttachment.fields?.seller || form.seller">{{ currentAttachment.fields?.seller || form.seller || '待确认' }}</dd>
              <dt>{{ form.voucherType === 'invoice' ? '价税合计' : '金额' }}</dt>
              <dd class="ok mono">{{ currentAttachment.fields?.total ? `¥${formatMoney(currentAttachment.fields.total)} ✓` : form.amount ? `¥${form.amount}` : '—' }}</dd>
              <dt>{{ form.voucherType === 'invoice' ? '开票' : '时间' }}</dt>
              <dd class="mono">{{ currentAttachment.fields?.date || form.date }}</dd>
              <dt>{{ form.voucherType === 'invoice' ? '票号' : '单号' }}</dt>
              <dd class="mono">{{ currentAttachment.fields?.transactionId || form.invoiceNumber || currentAttachment.file.name }}</dd>
            </dl>
            <div class="tms">
              <button
                v-for="(att, idx) in attachments"
                :key="idx"
                type="button"
                class="tmb"
                :class="{ on: idx === activeAttIdx }"
                :title="att.file.name"
                @click="activeAttIdx = idx"
              >
                {{ idx === 0 ? '主图' : `附${idx}` }}
              </button>
              <button type="button" class="tmb add" title="继续添加附件" @click="pickFiles">
                <AppIcon name="plus" :size="14" />
              </button>
            </div>
          </div>
        </div>

        <!-- 凭证类型 -->
        <div v-if="form.kind !== 'inflow'" class="col" style="gap:8px">
          <div class="fs12 soft">凭证类型</div>
          <div class="vtype">
            <button type="button" :class="{ on: form.voucherType === 'payment' }" @click="form.voucherType = 'payment'">
              <span class="ic"><AppIcon name="wallet" :size="16" /></span>
              <span><b>付款凭证</b><small>转账截图、行程单、收据…</small></span>
            </button>
            <button type="button" :class="{ on: form.voucherType === 'invoice' }" @click="form.voucherType = 'invoice'">
              <span class="ic"><AppIcon name="receipt" :size="16" /></span>
              <span><b>发票</b><small>普票、专票、医疗票据</small></span>
            </button>
          </div>
          <div class="subk">
            <button
              v-for="sub in (form.voucherType === 'invoice' ? invoiceSubKinds : paymentSubKinds)"
              :key="sub"
              type="button"
              :class="{ on: form.voucherSubType === sub }"
              @click="form.voucherSubType = sub"
            >
              {{ sub }}
            </button>
          </div>
        </div>

        <!-- 备用金/回款类型 -->
        <label v-if="form.kind === 'inflow'" class="f">
          流入类型
          <select v-model="form.inflowKind" class="sel">
            <option v-for="k in INFLOW_KINDS" :key="k" :value="k">{{ k }}</option>
          </select>
        </label>

        <!-- 日期 · 付款人 · 方式 -->
        <div class="f3">
          <label class="f">
            日期
            <V4DateInput v-model="form.date" show-hint label="记账日期" />
          </label>
          <label class="f">
            {{ form.kind === 'inflow' ? '经办人' : '付款人' }}
            <div class="ifx">
              <input v-model="form.payer" list="bookkeeping-payers-v4" class="in" placeholder="如：赵东" />
              <span class="sfx" aria-hidden="true"><AppIcon name="down" :size="15" /></span>
              <datalist id="bookkeeping-payers-v4">
                <option v-for="p in payerChoices" :key="p" :value="p" />
              </datalist>
            </div>
          </label>
          <label class="f">
            方式
            <select v-model="form.paymentMethod" class="sel">
              <option v-for="m in paymentMethods" :key="m" :value="m">{{ m }}</option>
            </select>
          </label>
        </div>

        <!-- 使用工地 -->
        <label v-if="form.kind === 'site_expense'" class="f">
          <span class="lbl">
            <span>使用工地</span>
            <span v-if="recentProjects.length" class="capsrow">
              <button
                v-for="proj in recentProjects.slice(0, 2)"
                :key="proj"
                type="button"
                class="cap"
                :class="form.project === proj ? 'site' : 'ghost'"
                style="height:22px;cursor:pointer"
                @click="form.project = proj"
              >
                <AppIcon v-if="form.project === proj" name="map" :size="12" />
                {{ proj }}
              </button>
            </span>
          </span>
          <V4SiteCombobox v-model="form.project" placeholder="搜索工地档案" />
        </label>

        <!-- 归属公司（发票抬头） -->
        <label v-if="form.kind !== 'personal_expense'" class="f">
          <span class="lbl">
            <span>归属公司（发票抬头）</span>
            <span class="fs11 muted">随工地带出，可改</span>
          </span>
          <div class="ifx">
            <input v-model="form.buyer" list="bookkeeping-buyers-v4" class="in" placeholder="选择或输入购买方公司" />
            <span class="sfx" aria-hidden="true"><AppIcon name="down" :size="15" /></span>
            <datalist id="bookkeeping-buyers-v4">
              <option v-for="b in directory.buyers" :key="b" :value="b" />
            </datalist>
          </div>
        </label>

        <!-- 收款方 / 分供方 -->
        <label class="f">
          <span class="lbl">
            <span>{{ form.voucherType === 'invoice' ? '销售方 / 分供方' : '收款方 / 分供方' }}</span>
            <span v-if="recognizedRawSeller" class="fs11" style="color:var(--a)">
              <AppIcon name="scan" :size="12" /> 已从{{ form.voucherType === 'invoice' ? '发票' : '截图' }}识别
            </span>
          </span>
          <div class="ifx rel supin">
            <input
              v-model="form.seller"
              class="in"
              placeholder="输入商户名称或简称…"
              @blur="applySellerIntelligence(form.seller)"
            />
            <span v-if="form.seller.trim()" class="badge">
              <span v-if="matchedSupplier" class="pill o" style="height:22px">已匹配</span>
              <span v-else class="pill w" style="height:22px">不在分供方库</span>
            </span>
          </div>
          <div v-if="form.seller.trim() && !matchedSupplier && !sellerDismissed" class="recline">
            <span v-if="recognizedRawSeller">识别原文「{{ recognizedRawSeller }}」·</span>
            <button type="button" class="link-btn" @click="addSupplierNow">加入分供方库</button>
            <span>·</span>
            <button type="button" class="link-btn" @click="aliasPickerOpen = !aliasPickerOpen">设为已有分供方的别名</button>
            <span>·</span>
            <button type="button" class="link-btn" @click="sellerDismissed = true">仅本次使用</button>
          </div>
          <div v-if="aliasPickerOpen && !matchedSupplier" class="row mt-1">
            <select v-model="aliasTargetId" class="sel" style="height:30px;font-size:12px">
              <option value="">选择已有分供方…</option>
              <option v-for="s in supplierStore.list" :key="s.id" :value="s.id">{{ s.name }}</option>
            </select>
            <button type="button" class="v4-btn s p" :disabled="!aliasTargetId" @click="saveAsSupplierAlias">保存别名</button>
          </div>
        </label>

        <!-- 发票类凭证扩展字段 -->
        <template v-if="form.kind !== 'inflow' && form.voucherType === 'invoice'">
          <div class="fg">
            <label class="f">发票号码<input v-model="form.invoiceNumber" class="in mono" placeholder="如：44021180" /></label>
            <label class="f">价税合计<input v-model="form.amount" class="in mono" placeholder="0.00" @input="form.amountManual = true" /></label>
            <label class="f">税额<input v-model="form.invoiceTax" class="in mono" placeholder="0.00" /></label>
            <label class="f">税率<input v-model="form.invoiceRate" class="in" placeholder="如：13%" /></label>
          </div>
          <div class="note blue">
            <AppIcon name="link" :size="16" />
            <span>保存后同时写入<b>历史进项台账</b>，并与这笔付款自动核销（M:N 关联）。</span>
          </div>
        </template>

        <!-- 材料 / 费用清单 -->
        <div>
          <div class="row fs12 soft" style="margin-bottom:8px">
            <span>材料 / 费用清单</span>
            <span class="sp1"></span>
            <button type="button" class="link-btn" @click="addLine">+ 添加一行</button>
          </div>
          <div class="lines">
            <div class="lr h">
              <span>名称</span><span>单位</span><span>数量</span><span>单价</span><span>小计</span><span></span>
            </div>
            <div v-for="(line, idx) in form.lines" :key="idx" class="lr">
              <input v-model="line.purpose" class="line-in" placeholder="材料或费用名称" @input="onLineInput" />
              <input v-model="line.unit" class="line-in" placeholder="包" @input="onLineInput" />
              <input v-model="line.quantity" class="line-in mono" placeholder="1" @input="onLineInput" />
              <input v-model="line.unitPrice" class="line-in mono" placeholder="0.00" @input="onLineInput" />
              <span class="mono fs12">{{ calcLineSubtotal(line) ? formatMoney(calcLineSubtotal(line)) : '—' }}</span>
              <button type="button" class="muted line-rm" aria-label="删除行" @click="removeLine(idx)">×</button>
            </div>
          </div>
        </div>

        <!-- 实付合计 + 发票状态 -->
        <div class="fg">
          <label class="f">
            实付合计（可抹零）
            <input
              v-model="form.amount"
              class="in mono amount-emphasis"
              placeholder="0.00"
              style="font-size:17px;font-weight:700;height:42px"
              @input="form.amountManual = true"
            />
          </label>
          <label v-if="form.kind !== 'inflow'" class="f">
            发票状态
            <input
              v-if="form.voucherType === 'invoice'"
              class="in"
              value="已有发票（本张）"
              disabled
              style="background:#f8fafc;height:42px"
            />
            <select v-else v-model="form.invoiceState" class="sel" style="height:42px">
              <option value="pending">待收发票</option>
              <option value="none">无票垫资</option>
              <option value="received">已有发票</option>
            </select>
          </label>
        </div>

        <!-- 折叠扩展项 -->
        <details class="fold qe-fold">
          <summary class="row" style="width:100%;cursor:pointer;list-style:none">
            <AppIcon name="more" :size="16" />
            <span>班组、送货单号、退回金额、备注</span>
            <span class="sp1"></span>
            <span class="muted">展开 ›</span>
          </summary>
          <div class="fg mt-3">
            <label class="f">班组<input v-model="form.team" class="in" placeholder="如：泥水班" /></label>
            <label class="f">送货单号<input v-model="form.deliveryNumber" class="in mono" placeholder="可选" /></label>
            <label class="f">退回金额<input v-model="form.refund" class="in mono" placeholder="0.00" /></label>
            <label class="f w">备注<input v-model="form.note" class="in" placeholder="补充说明" /></label>
          </div>
        </details>
      </div>

      <div class="dock">
        <label class="row fs12 soft" style="cursor:pointer">
          <input
            type="checkbox"
            :checked="form.cashWithoutEvidence"
            @change="onCashCheckChange(($event.target as HTMLInputElement).checked)"
          />
          现金免凭
        </label>
        <span class="sp1"></span>
        <button
          type="button"
          class="v4-btn p"
          style="width:160px"
          :disabled="saving || recognizing"
          @click="handleSubmit"
        >
          {{ saving ? '保存中…' : '保存记一笔' }}
        </button>
      </div>
    </UiFileDropzone>

    <UiModal.Root v-model="modalPreviewOpen">
      <UiModal.Content class="ui-dialog z-61 flex h-[86dvh] w-[min(960px,94vw)] flex-col overflow-hidden">
        <header class="flex items-center justify-between border-b border-line px-4 py-3">
          <UiModal.Title class="text-sm font-semibold">{{ currentAttachment?.file.name || '原件预览' }}</UiModal.Title>
          <UiModal.Close class="ui-btn-sm">关闭</UiModal.Close>
        </header>
        <div class="min-h-0 flex-1 overflow-auto p-3">
          <EvidenceDocument v-if="currentAttachment" :file="currentAttachment.file" />
        </div>
      </UiModal.Content>
    </UiModal.Root>
  </section>
</template>

<style scoped>
.qe {
  min-height: 0;
  height: 100%;
}
.qe-scroll {
  flex: 1;
  overflow: auto;
  display: flex;
  flex-direction: column;
  padding: 16px 18px;
  gap: 14px;
}
.orig {
  display: grid;
  grid-template-columns: 120px minmax(0, 1fr);
  gap: 12px;
  padding: 12px;
  border: 1px solid var(--bd);
  border-radius: 12px;
  background: #fafbfc;
}
.orig .opv {
  position: relative;
  height: 162px;
  border-radius: 10px;
  overflow: hidden;
  background: #e9edf2;
  display: grid;
  place-items: center;
  cursor: zoom-in;
}
.orig .opv :deep(img),
.orig .opv :deep(canvas) {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.orig .opv .zoom {
  position: absolute;
  right: 6px;
  bottom: 6px;
  width: 26px;
  height: 26px;
  border-radius: 7px;
  background: #0f172acc;
  color: #fff;
  border: 0;
  display: grid;
  place-items: center;
  cursor: pointer;
}
.orig .opv .cnt {
  position: absolute;
  left: 6px;
  top: 6px;
  font-size: 10.5px;
  background: #0f172acc;
  color: #fff;
  padding: 1px 6px;
  border-radius: 5px;
}
.orig .info {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.orig .kvs {
  display: grid;
  grid-template-columns: 52px 1fr;
  gap: 4px 8px;
  font-size: 12px;
  margin: 0;
}
.orig .kvs dt { color: var(--tx3); }
.orig .kvs dd { margin: 0; color: var(--tx); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.orig .kvs dd.ok { color: #15803d; font-weight: 600; }
.orig .tms {
  display: flex;
  gap: 6px;
  margin-top: auto;
  flex-wrap: wrap;
}
.tmb {
  width: 40px;
  height: 36px;
  border-radius: 7px;
  border: 1px solid var(--bd);
  background: #fff;
  display: grid;
  place-items: center;
  color: var(--tx2);
  font-size: 10px;
  cursor: pointer;
}
.tmb.on { border: 2px solid var(--a); color: var(--a-d); font-weight: 600; }
.tmb.add { border-style: dashed; color: var(--tx3); }
.vtype {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.vtype button {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--bd);
  border-radius: 11px;
  text-align: left;
  background: #fff;
  cursor: pointer;
}
.vtype button .ic {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  display: grid;
  place-items: center;
  background: #f1f5f9;
  color: var(--tx2);
  flex: none;
}
.vtype button b { display: block; font-size: 13px; }
.vtype button small { font-size: 11px; color: var(--tx3); display: block; }
.vtype button.on { border-color: var(--a); background: var(--a-s); }
.vtype button.on .ic { background: var(--a); color: #fff; }
.subk { display: flex; gap: 6px; flex-wrap: wrap; }
.subk button {
  height: 28px;
  padding: 0 10px;
  border-radius: 99px;
  border: 1px solid var(--bd);
  font-size: 12px;
  color: var(--tx2);
  background: #fff;
  cursor: pointer;
}
.subk button.on { border-color: var(--a); color: var(--a-d); background: var(--a-s); font-weight: 600; }
.f3 { display: grid; grid-template-columns: 1.25fr 1fr 0.85fr; gap: 10px; }
.supin .in { padding-right: 110px; }
.supin .badge { position: absolute; right: 8px; top: 50%; transform: translateY(-50%); display: flex; gap: 4px; pointer-events: none; }
.recline { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 11.5px; color: var(--tx2); margin-top: 2px; }
.link-btn { border: 0; background: transparent; padding: 0; color: var(--a); font-size: inherit; cursor: pointer; }
.link-btn:hover { text-decoration: underline; }
.capsrow { display: flex; gap: 6px; flex-wrap: wrap; }
.lines { border: 1px solid var(--bd); border-radius: 10px; overflow: hidden; }
.lines .lr {
  display: grid;
  grid-template-columns: 1fr 44px 48px 60px 60px 18px;
  gap: 6px;
  padding: 7px 10px;
  font-size: 12px;
  align-items: center;
}
.lines .lr.h { background: #fafbfc; color: var(--tx3); font-weight: 600; padding-block: 8px; }
.lines .lr + .lr { border-top: 1px solid var(--bd2); }
.line-in {
  width: 100%;
  min-width: 0;
  height: 26px;
  border: 1px solid transparent;
  border-radius: 5px;
  padding: 0 4px;
  font-size: 12px;
  background: transparent;
}
.line-in:hover, .line-in:focus {
  border-color: var(--bd);
  background: #fff;
  outline: none;
}
.line-rm { border: 0; background: transparent; cursor: pointer; font-size: 14px; line-height: 1; }
.qe-fold { display: block; margin: 0; }
</style>
