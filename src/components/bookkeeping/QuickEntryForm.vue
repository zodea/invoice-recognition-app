<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, shallowRef, useTemplateRef } from 'vue';
import AppIcon from '../AppIcon.vue';
import SupplierMatch from '../SupplierMatch.vue';
import { directory, saveDirectory, suggestAllocation } from '../../lib/expense-directory.js';
import { formatMoney } from '../../lib/format.js';
import {
  INFLOW_KINDS,
  PERSONAL_PROJECT_LABEL,
  calcDraftLinesTotal,
  calcLineSubtotal,
} from '../../lib/bookkeeping.js';
import { recognizePaymentEvidenceFile } from '../../lib/payment-evidence-import.js';
import { matchSupplierExact, supplierStore } from '../../lib/supplier-directory.js';
import { toastInfo, toastWarn } from '../../lib/toast.js';

const props = defineProps({
  recentProjects: { type: Array, default: () => [] },
  defaultPayer: { type: String, default: '' },
  defaultPaymentMethod: { type: String, default: '微信' },
  historicalPayers: { type: Array, default: () => [] },
  saving: { type: Boolean, default: false },
  active: { type: Boolean, default: true },
});

const emit = defineEmits(['submit']);

const filePickerRef = useTemplateRef('filePicker');
const recognizing = shallowRef(false);
const dragActive = shallowRef(false);
const pendingEvidence = shallowRef(null);
const newProjectName = shallowRef('');
const addingProject = shallowRef(false);

function todayIso() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function emptyLine() {
  return { purpose: '', unit: '', quantity: '', unitPrice: '' };
}

const form = reactive({
  kind: 'site_expense',
  inflowKind: INFLOW_KINDS[0],
  date: todayIso(),
  payer: props.defaultPayer || directory.people[0] || '',
  paymentMethod: props.defaultPaymentMethod || directory.paymentMethods[0] || '微信',
  project: props.recentProjects[0] || directory.projects[0] || '',
  buyer: directory.buyers[0] || '',
  seller: '',
  amount: '',
  amountManual: false,
  invoiceState: 'none',
  cashWithoutEvidence: false,
  note: '',
  lines: [emptyLine()],
});

const projectChoices = computed(() => [...new Set([...directory.projects, ...props.recentProjects].filter(Boolean))]);
const payerChoices = computed(() => [...new Set([...directory.people, ...props.historicalPayers].filter(Boolean))]);
const paymentMethods = computed(() => (directory.paymentMethods?.length ? directory.paymentMethods : ['微信', '支付宝', '银行转账', '现金', '其他']));

const linesTotal = computed(() => calcDraftLinesTotal(form.lines));

function syncCalculatedAmount() {
  if (!form.amountManual) {
    form.amount = linesTotal.value > 0 ? linesTotal.value.toFixed(2) : '';
  }
}

function onLineInput() {
  form.amountManual = false;
  syncCalculatedAmount();
}

function addLine() {
  form.lines.push(emptyLine());
}

function removeLine(index) {
  if (form.lines.length <= 1) {
    form.lines[0] = emptyLine();
  } else {
    form.lines.splice(index, 1);
  }
  form.amountManual = false;
  syncCalculatedAmount();
}

function selectProject(name) {
  if (!name) return;
  form.project = name;
}

function confirmQuickProject() {
  const name = newProjectName.value.trim();
  if (!name) {
    addingProject.value = false;
    return;
  }
  if (!directory.projects.includes(name)) {
    saveDirectory({ ...directory, projects: [...directory.projects, name] });
  }
  form.project = name;
  newProjectName.value = '';
  addingProject.value = false;
}

function applySellerIntelligence(sellerName) {
  const clean = String(sellerName || '').trim();
  if (!clean) return;
  const matched = matchSupplierExact(supplierStore.list, clean);
  if (matched?.supplier?.name) {
    form.seller = matched.supplier.name;
    if (!form.project && matched.supplier.project) {
      form.project = matched.supplier.project;
    }
  }
  const suggested = suggestAllocation(form.seller || clean, form.buyer);
  if (suggested) {
    if (suggested.project) form.project = suggested.project;
    if (suggested.buyer) form.buyer = suggested.buyer;
  }
}

async function processEvidenceFile(file) {
  if (!file || recognizing.value) return;
  recognizing.value = true;
  try {
    const candidate = await recognizePaymentEvidenceFile(file);
    pendingEvidence.value = candidate;
    const f = candidate.fields || {};
    if (f.direction === 'income') {
      form.kind = 'inflow';
      form.inflowKind = '商家退款';
    }
    if (f.date) form.date = f.date;
    if (f.seller || f.counterparty) {
      form.seller = f.seller || f.counterparty;
      applySellerIntelligence(form.seller);
    }
    if (f.total !== '' && f.total != null && Number.isFinite(Number(f.total))) {
      form.amount = Number(f.total).toFixed(2);
      form.amountManual = true;
      if (form.lines.length === 1 && !form.lines[0].purpose && f.message) {
        form.lines[0].purpose = f.message;
      }
    }
    const hintParts = [form.seller, form.amount ? `¥${form.amount}` : ''].filter(Boolean);
    toastInfo(hintParts.length ? `已识别凭证：${hintParts.join(' · ')}` : '已添加凭证原件，请补全金额与收款方');
  } catch (err) {
    pendingEvidence.value = { file, fields: {}, warnings: [err.message] };
    toastWarn('已附原件，自动识别未完成：' + (err?.message || err));
  } finally {
    recognizing.value = false;
  }
}

function triggerFilePick() {
  filePickerRef.value?.click();
}

function onFileChange(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (file) processEvidenceFile(file);
}

function onPaste(event) {
  if (!props.active) return;
  const items = Array.from(event.clipboardData?.items || []);
  const imgItem = items.find(item => item.type.startsWith('image/'));
  if (!imgItem) return;
  const blob = imgItem.getAsFile();
  if (!blob) return;
  event.preventDefault();
  const ext = (blob.type.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '');
  const named = new File([blob], `粘贴截图_${todayIso()}.${ext}`, { type: blob.type });
  processEvidenceFile(named);
}

function onDrop(event) {
  dragActive.value = false;
  const file = Array.from(event.dataTransfer?.files || []).find(f => /\.(?:pdf|png|jpe?g|webp|bmp|gif|tiff?)$/i.test(f.name));
  if (file) processEvidenceFile(file);
}

onMounted(() => window.addEventListener('paste', onPaste));
onBeforeUnmount(() => window.removeEventListener('paste', onPaste));

function handleSubmit() {
  if (props.saving || recognizing.value) return;
  emit('submit', {
    draft: {
      kind: form.kind,
      inflowKind: form.inflowKind,
      date: form.date,
      payer: form.payer,
      paymentMethod: form.paymentMethod,
      project: form.kind === 'personal_expense' ? PERSONAL_PROJECT_LABEL : form.project,
      buyer: form.buyer,
      seller: form.seller,
      amount: form.amount,
      invoiceState: form.invoiceState,
      cashWithoutEvidence: form.cashWithoutEvidence,
      note: form.note,
      lines: form.lines.map(l => ({ ...l })),
    },
    evidenceCandidate: pendingEvidence.value,
    onSuccess: () => {
      form.seller = '';
      form.amount = '';
      form.amountManual = false;
      form.note = '';
      form.cashWithoutEvidence = false;
      form.lines = [emptyLine()];
      pendingEvidence.value = null;
    },
  });
}
</script>

<template>
  <section
    class="quick-entry-pane"
    :class="{ 'is-dragging': dragActive }"
    aria-label="快速记一笔"
    @dragover.prevent="dragActive = true"
    @dragleave="dragActive = false"
    @drop.prevent="onDrop"
  >
    <div class="entry-scroll">
      <div class="entry-head">
        <h2 class="entry-title">快速记一笔</h2>
        <input
          ref="filePicker"
          type="file"
          accept="image/*,.pdf"
          class="sr-only"
          @change="onFileChange"
        />
        <button type="button" class="scan-btn" :disabled="recognizing || saving" title="支持 Ctrl+V 粘贴截图或拖入图片/PDF" @click="triggerFilePick">
          <AppIcon name="scan" :size="14" />
          <span>{{ recognizing ? '识别中…' : '贴图识别' }}</span>
        </button>
      </div>

      <div class="kind-segmented" role="tablist" aria-label="记账类型">
        <button type="button" role="tab" :aria-selected="form.kind === 'site_expense'" :class="{ active: form.kind === 'site_expense' }" @click="form.kind = 'site_expense'">工地支出</button>
        <button type="button" role="tab" :aria-selected="form.kind === 'personal_expense'" :class="{ active: form.kind === 'personal_expense' }" @click="form.kind = 'personal_expense'">个人开销</button>
        <button type="button" role="tab" :aria-selected="form.kind === 'inflow'" :class="{ active: form.kind === 'inflow' }" @click="form.kind = 'inflow'">备用金/回款</button>
      </div>

      <div v-if="pendingEvidence" class="attached-pill">
        <AppIcon name="paperclip" :size="13" />
        <span class="truncate">{{ pendingEvidence.file.name }}</span>
        <button type="button" class="pill-remove" aria-label="移除凭证" @click="pendingEvidence = null">×</button>
      </div>

      <!-- 第一行：日期 · 付款人 · 方式 -->
      <div class="row-three">
        <label class="field-block col-date">
          <span class="field-caption">日期</span>
          <input v-model="form.date" type="date" class="hl-input ui-money" />
        </label>
        <label class="field-block col-payer">
          <span class="field-caption">{{ form.kind === 'inflow' ? '经办人' : '付款人' }}</span>
          <input v-model="form.payer" list="bookkeeping-payers" placeholder="如：赵东" class="hl-input" />
          <datalist id="bookkeeping-payers">
            <option v-for="p in payerChoices" :key="p" :value="p" />
          </datalist>
        </label>
        <label class="field-block col-method">
          <span class="field-caption">方式</span>
          <select v-model="form.paymentMethod" class="hl-input">
            <option v-for="m in paymentMethods" :key="m" :value="m">{{ m }}</option>
          </select>
        </label>
      </div>

      <!-- 第二行：使用工地（下拉框 + 最近常用2个工地定位小图标胶囊） -->
      <div v-if="form.kind === 'site_expense'" class="field-block">
        <div class="field-caption-row">
          <span class="field-caption">使用工地</span>
          <div class="recent-pins">
            <button
              v-for="proj in recentProjects.slice(0, 2)"
              :key="proj"
              type="button"
              class="site-pin-capsule"
              :class="{ 'is-selected': form.project === proj }"
              :title="'常用工地：' + proj"
              @click="selectProject(proj)"
            >
              <AppIcon name="pin" :size="11" />
              <span class="pin-text">{{ proj }}</span>
            </button>
            <button v-if="!addingProject" type="button" class="quick-add-link" title="快速新建工地档案" @click="addingProject = true">+ 新工地</button>
          </div>
        </div>
        <div v-if="addingProject" class="inline-project-add">
          <input v-model="newProjectName" class="hl-input flex-1" placeholder="输入新工地名称回车保存" @keydown.enter.prevent="confirmQuickProject" />
          <button type="button" class="scan-btn" @click="confirmQuickProject">确定</button>
          <button type="button" class="scan-btn" @click="addingProject = false">取消</button>
        </div>
        <select v-else v-model="form.project" class="hl-input">
          <option value="">请选择使用工地…</option>
          <option v-for="p in projectChoices" :key="p" :value="p">{{ p }}</option>
        </select>
      </div>

      <div v-else-if="form.kind === 'personal_expense'" class="personal-banner">
        <span>费用归属：<strong>{{ PERSONAL_PROJECT_LABEL }}</strong></span>
        <span class="personal-sub">独立统计，不混入工地成本</span>
      </div>

      <div v-else class="row-two">
        <label class="field-block">
          <span class="field-caption">流入类型</span>
          <select v-model="form.inflowKind" class="hl-input">
            <option v-for="k in INFLOW_KINDS" :key="k" :value="k">{{ k }}</option>
          </select>
        </label>
        <label class="field-block">
          <span class="field-caption">关联工地（选填）</span>
          <select v-model="form.project" class="hl-input">
            <option value="">通用备用金 / 不限工地</option>
            <option v-for="p in projectChoices" :key="p" :value="p">{{ p }}</option>
          </select>
        </label>
      </div>

      <!-- 第三行：收款方 -->
      <div class="field-block">
        <span class="field-caption">{{ form.kind === 'inflow' ? '款项来源 / 对方名称' : '收款方 / 分供方' }}</span>
        <input
          v-model="form.seller"
          placeholder="输入商户名称或简称…"
          class="hl-input"
          @change="applySellerIntelligence(form.seller)"
        />
        <SupplierMatch v-if="form.kind !== 'inflow' && form.seller" v-model="form.seller" />
      </div>

      <!-- 第四块：简易材料/费用清单表格（名称、单位、数量、单价、小计） -->
      <div class="field-block">
        <div class="field-caption-row">
          <span class="field-caption">{{ form.kind === 'inflow' ? '款项明细说明' : '材料 / 费用清单' }}</span>
          <button type="button" class="add-line-btn" @click="addLine">
            <AppIcon name="plus" :size="12" />
            <span>添加一行</span>
          </button>
        </div>

        <div class="mini-lines-wrap">
          <table class="mini-lines-table">
            <thead>
              <tr>
                <th class="col-name">名称</th>
                <th class="col-unit">单位</th>
                <th class="col-qty">数量</th>
                <th class="col-price">单价</th>
                <th class="col-sub">小计</th>
                <th class="col-del" aria-label="删除"></th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(line, idx) in form.lines" :key="idx">
                <td class="col-name">
                  <input v-model="line.purpose" placeholder="材料或费用名称" class="cell-input" @keydown.enter.prevent="handleSubmit" />
                </td>
                <td class="col-unit">
                  <input v-model="line.unit" placeholder="包" class="cell-input text-center" />
                </td>
                <td class="col-qty">
                  <input v-model="line.quantity" type="number" step="any" placeholder="0" class="cell-input text-right ui-money" @input="onLineInput" />
                </td>
                <td class="col-price">
                  <input v-model="line.unitPrice" type="number" step="0.01" placeholder="0.00" class="cell-input text-right ui-money" @input="onLineInput" />
                </td>
                <td class="col-sub ui-money">
                  {{ calcLineSubtotal(line) > 0 ? formatMoney(calcLineSubtotal(line)) : '-' }}
                </td>
                <td class="col-del">
                  <button type="button" class="del-line-btn" aria-label="删除此行" @click="removeLine(idx)">×</button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- 第五行：实付合计 + 发票状态 / 备注 -->
      <div class="row-two">
        <label class="field-block">
          <span class="field-caption">{{ form.kind === 'inflow' ? '入账金额 (元)' : '实付合计 (可抹零)' }}</span>
          <input
            v-model="form.amount"
            type="number"
            step="0.01"
            placeholder="0.00"
            class="hl-input amount-emphasis ui-money"
            @input="form.amountManual = true"
            @keydown.enter.prevent="handleSubmit"
          />
        </label>
        <label v-if="form.kind === 'site_expense'" class="field-block">
          <span class="field-caption">发票状态</span>
          <select v-model="form.invoiceState" class="hl-input">
            <option value="none">无票垫资</option>
            <option value="pending_invoice">待收发票</option>
            <option value="linked_invoice">已有发票</option>
          </select>
        </label>
        <label v-else class="field-block">
          <span class="field-caption">备注说明</span>
          <input v-model="form.note" placeholder="选填备注" class="hl-input" @keydown.enter.prevent="handleSubmit" />
        </label>
      </div>

      <div v-if="form.kind !== 'inflow'" class="cash-row">
        <label class="cash-check">
          <input v-model="form.cashWithoutEvidence" type="checkbox" />
          <span>现金支付无电子凭证</span>
        </label>
        <span v-if="linesTotal > 0" class="ui-money text-xs text-slate-400">明细合计 ¥{{ formatMoney(linesTotal) }}</span>
      </div>
    </div>

    <footer class="entry-footer">
      <button type="button" class="submit-cta" :disabled="saving || recognizing" @click="handleSubmit">
        {{ saving ? '正在保存…' : '保存记一笔' }}
      </button>
    </footer>
  </section>
</template>

<style scoped>
.quick-entry-pane {
  width: clamp(370px, 37%, 436px);
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  border-right: 1px solid #e2e8f0;
  background: #ffffff;
  min-height: 0;
  transition: background-color 0.15s ease;
}
.quick-entry-pane.is-dragging {
  background: #eff6ff;
}
.entry-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 20px 22px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.entry-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.entry-title {
  margin: 0;
  font-size: 14px;
  font-weight: 650;
  color: #0f172a;
}
.scan-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 30px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid #cbd5e1;
  background: #ffffff;
  color: #334155;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}
.scan-btn:hover:not(:disabled) {
  background: #f8fafc;
  border-color: #94a3b8;
}
.kind-segmented {
  display: inline-grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  padding: 3px;
  border-radius: 999px;
  background: #f1f5f9;
  border: 1px solid #e2e8f0;
}
.kind-segmented button {
  height: 29px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: #475569;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  transition: background-color 0.15s ease, color 0.15s ease;
}
.kind-segmented button.active {
  background: #eff6ff;
  color: #1d4ed8;
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(37, 99, 235, 0.08);
}
.attached-pill {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-radius: 8px;
  background: #eff6ff;
  border: 1px solid #bfdbfe;
  color: #1d4ed8;
  font-size: 12px;
}
.pill-remove {
  margin-left: auto;
  border: 0;
  background: transparent;
  color: #64748b;
  font-size: 14px;
  padding: 0 2px;
}
.row-three {
  display: grid;
  grid-template-columns: 1.35fr 1.05fr 0.9fr;
  gap: 10px;
}
.row-two {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.field-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.field-caption-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}
.field-caption {
  font-size: 12px;
  font-weight: 500;
  color: #475569;
  white-space: nowrap;
}
.recent-pins {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.site-pin-capsule {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid #dbeafe;
  background: #eff6ff;
  color: #1d4ed8;
  font-size: 11px;
  font-weight: 500;
  max-width: 108px;
}
.site-pin-capsule:hover {
  background: #dbeafe;
}
.site-pin-capsule.is-selected {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}
.pin-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.quick-add-link {
  border: 0;
  background: transparent;
  color: #2563eb;
  font-size: 11px;
  padding: 0 2px;
  white-space: nowrap;
}
.inline-project-add {
  display: flex;
  align-items: center;
  gap: 6px;
}
.hl-input {
  width: 100%;
  min-width: 0;
  height: 35px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid #cbd5e1;
  background: #ffffff;
  color: #0f172a;
  font-size: 13px;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.hl-input:focus {
  outline: none;
  border-color: #2563eb;
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.12);
}
.amount-emphasis {
  font-size: 15px;
  font-weight: 650;
}
.personal-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 12px;
  border-radius: 8px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  font-size: 12px;
  color: #334155;
}
.personal-sub {
  color: #64748b;
  white-space: nowrap;
}
.add-line-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border: 0;
  background: transparent;
  color: #2563eb;
  font-size: 12px;
  font-weight: 500;
  padding: 0;
  white-space: nowrap;
}
.add-line-btn:hover {
  color: #1d4ed8;
}
.mini-lines-wrap {
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  overflow-x: auto;
  background: #ffffff;
}
.mini-lines-table {
  width: 100%;
  min-width: 320px;
  border-collapse: collapse;
  font-size: 12px;
}
.mini-lines-table th {
  padding: 7px 6px;
  background: #f8fafc;
  border-bottom: 1px solid #e2e8f0;
  color: #64748b;
  font-weight: 500;
  white-space: nowrap;
  text-align: left;
}
.mini-lines-table th.col-unit { width: 44px; text-align: center; }
.mini-lines-table th.col-qty { width: 54px; text-align: right; }
.mini-lines-table th.col-price { width: 64px; text-align: right; }
.mini-lines-table th.col-sub { width: 64px; text-align: right; }
.mini-lines-table th.col-del { width: 24px; }
.mini-lines-table td {
  padding: 4px 4px;
  border-bottom: 1px solid #f1f5f9;
  vertical-align: middle;
}
.mini-lines-table tbody tr:last-child td {
  border-bottom: 0;
}
.mini-lines-table td.col-sub {
  padding-right: 6px;
  text-align: right;
  color: #334155;
  font-weight: 500;
  white-space: nowrap;
}
.cell-input {
  width: 100%;
  min-width: 0;
  height: 28px;
  padding: 0 5px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: #0f172a;
  font-size: 12px;
}
.cell-input:focus {
  outline: none;
  border-color: #93c5fd;
  background: #f8fafc;
}
.del-line-btn {
  width: 20px;
  height: 20px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: #94a3b8;
  font-size: 14px;
  line-height: 1;
}
.del-line-btn:hover {
  background: #fee2e2;
  color: #be123c;
}
.cash-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.cash-check {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: #475569;
  cursor: pointer;
}
.entry-footer {
  padding: 14px 22px;
  border-top: 1px solid #e2e8f0;
  background: #ffffff;
}
.submit-cta {
  width: 100%;
  height: 38px;
  border: 0;
  border-radius: 999px;
  background: #2563eb;
  color: #ffffff;
  font-size: 13px;
  font-weight: 600;
  transition: background-color 0.15s ease;
}
.submit-cta:hover:not(:disabled) {
  background: #1d4ed8;
}
.submit-cta:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
input[type="number"]::-webkit-inner-spin-button,
input[type="number"]::-webkit-outer-spin-button {
  -webkit-appearance: none;
  margin: 0;
}
@media (max-width: 960px) {
  .quick-entry-pane {
    width: 100%;
    border-right: 0;
    border-bottom: 1px solid #e2e8f0;
  }
}
</style>
