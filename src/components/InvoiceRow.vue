<script setup lang="ts">
import type { InvoiceFact } from '../lib/invoice-domain.ts';
import { errorText } from '../lib/invoice-ui-types.ts';
import type { InvoiceItem } from '../lib/invoice-ui-types.ts';
import { computed, ref, watch } from 'vue';
import AppIcon from './AppIcon.vue';
import V4SiteCombobox from './v4/V4SiteCombobox.vue';
import { supplementType } from '../lib/invoice-supplements.ts';
import { allocationKind } from '../lib/payment-allocation.ts';
import { isMultiProject, projectNames } from '../lib/invoice-allocation.ts';
import { invoiceStore, invoiceActions } from '../invoiceStore.ts';
import { directory } from '../lib/expense-directory.ts';
import { EXPENSE_TAGS, inferExpenseTag } from '../lib/invoice-tags.ts';
import { invoiceTypes, recentInvoiceProjects } from '../lib/invoice-workspace-fields.ts';
import { toastWarn } from '../lib/toast.ts';
import { formatMoney } from '../lib/format.ts';

const props = defineProps<{ item: InvoiceItem; reimbursementSelected?: boolean; paperReason?: string }>();
const emit = defineEmits<{ 'select-reimbursement': [id: string, selected: boolean]; remove: [id: string] }>();

const invoice = computed(() => props.item.inv);
const fields = computed(() => invoice.value.fields);
const previous = computed(() => invoice.value.history?.entry);
const assignment = computed(() => ({ ...(previous.value || fields.value), ...invoice.value.assignmentDraft }));
const allocationOpen = ref(false);
const editingHero = ref(false);
const notesOpen = ref(false);

const totalMissing = computed(() => fields.value.total === '' || fields.value.total == null || !Number.isFinite(Number(fields.value.total)));
const showMoneyEditor = computed(() => totalMissing.value || editingHero.value);

watch(() => invoice.value.id, () => {
  editingHero.value = false;
  notesOpen.value = false;
});

const sumCheckOk = computed(() => {
  const a = Number(fields.value.amount);
  const t = Number(fields.value.tax);
  const tot = Number(fields.value.total);
  if (!Number.isFinite(a) || !Number.isFinite(t) || !Number.isFinite(tot)) return null;
  return Math.abs(a + t - tot) <= 0.02;
});

const allocationEntry = computed(() => previous.value || { ...fields.value, ...assignment.value, total: fields.value.total, key: invoice.value.id });
const allocations = computed(() => [...new Set(['指定工地', '公司开支', '加油', '个人报账', '待确认', ...directory.allocations, allocationKind(assignment.value)])]);
const recent = computed(() => recentInvoiceProjects(Object.values(invoiceStore.ledger), directory.projects));
const kinds = computed(() => [...new Set([...invoiceTypes, fields.value.type].filter((name): name is string => !!name))]);
const extraFields = [['payer', '付款人'], ['reimburser', '报销人'], ['paymentDate', '支付日期'], ['assignmentNote', '归属备注']] as const;
const filledCount = computed(() => extraFields.filter(([key]) => String(assignment.value[key] || '').trim()).length + Number(!!fields.value.remark?.trim()));
const expenseTag = computed(() => invoice.value.expenseTagSet ? invoice.value.expenseTag : previous.value?.expenseTagSet ? previous.value.expenseTag : (invoice.value.expenseTag || previous.value?.expenseTag || inferExpenseTag(invoice.value)));
const buyerUnmatched = computed(() => {
  const b = (fields.value.buyer || '').trim();
  return Boolean(b && directory.buyers.length && !directory.buyers.includes(b));
});

function markEdited() { invoiceActions.markDraftEdited(invoice.value); }
function applyAllocation(draft: InvoiceFact) {
  invoice.value.assignmentDraft = { ...invoice.value.assignmentDraft, ...draft };
  markEdited();
}
function setAssignment(key: string, value: string) {
  const draft = { ...invoice.value.assignmentDraft, [key]: value };
  if (key === 'project') draft.allocation = value ? '指定工地' : '待确认';
  if (key === 'allocation' && value !== '指定工地') draft.project = '';
  invoice.value.assignmentDraft = draft;
  markEdited();
}
function changeType(value: string) {
  fields.value.type = value;
  if (invoiceTypes.includes(value)) {
    fields.value.taxKind = /专用/.test(value) ? '专用发票' : /普通/.test(value) ? '普通发票' : '';
    fields.value.docType = value === '医疗收费电子票据' ? '医疗票据' : value === '其他票据' ? '未识别' : '增值税发票';
  }
  markEdited();
}
function changeTag(event: Event) {
  if (!(event.target instanceof HTMLSelectElement)) return;
  try {
    const result = invoiceActions.setInvoiceExpenseTag(invoice.value, event.target.value);
    if (!result.ok) { toastWarn('费用标签保存失败'); event.target.value = expenseTag.value ?? ''; }
  } catch (error) { toastWarn(`标签保存失败：${errorText(error)}`); }
}
</script>

<template>
  <article class="review-workspace col" style="gap:14px" :data-inv="invoice.id" @input="markEdited">
    <!-- 价税合计 Hero 卡（正常展示态 vs 未识别/编辑态） -->
    <div v-if="showMoneyEditor" class="hero miss" style="margin-bottom:0">
      <div class="row">
        <div class="lb">{{ totalMissing ? '价税合计 · 未识别出' : '价税合计 · 编辑' }}</div>
        <span class="sp1"></span>
        <span v-if="totalMissing" class="pill w">请对照原件填写</span>
        <button v-else type="button" class="v4-btn s g" @click="editingHero = false">完成</button>
      </div>
      <div class="moneyin">
        <span class="cur">¥</span>
        <input v-model="fields.total" class="in mono" placeholder="0.00" aria-label="价税合计" />
      </div>
      <div class="trio">
        <label class="f">不含税<input v-model="fields.amount" class="in mono" aria-label="不含税金额" /></label>
        <label class="f">税额<input v-model="fields.tax" class="in mono" aria-label="税额" /></label>
        <label class="f">税率<input v-model="fields.rate" class="in" placeholder="如 13%" aria-label="税率" /></label>
      </div>
      <div v-if="sumCheckOk !== null" class="fs12 mt-2" :style="sumCheckOk ? 'color:var(--ok)' : 'color:#92400e'">
        {{ sumCheckOk ? '✓ 不含税 + 税额 = 价税合计，校验通过' : '⚠ 不含税 + 税额 与价税合计不一致，请核对原件' }}
      </div>
    </div>

    <div v-else class="hero" style="margin-bottom:0">
      <div class="row">
        <div class="lb">价税合计</div>
        <span class="sp1"></span>
        <button type="button" class="v4-btn s g" style="height:26px" @click="editingHero = true">
          <AppIcon name="edit" :size="14" />修改
        </button>
      </div>
      <div class="big"><small>¥</small>{{ formatMoney(fields.total) }}</div>
      <div class="ln">
        <span>不含税<b>¥{{ formatMoney(fields.amount) }}</b></span>
        <span>税额<b>¥{{ formatMoney(fields.tax) }}</b></span>
        <span>税率<b>{{ fields.rate || '—' }}</b></span>
      </div>
    </div>

    <!-- 票面信息 -->
    <section class="sec" aria-label="票面核心信息">
      <h4><span class="bar"></span>票面信息</h4>
      <div class="fg">
        <label class="f w">发票号码<input v-model="fields.number" class="in mono" /></label>
        <div class="fg-date-type">
          <label class="f">开票日期<input v-model="fields.date" class="in mono" placeholder="YYYY-MM-DD" @input="fields.dateText = ($event.target as HTMLInputElement).value" /></label>
          <label class="f">
            票种
            <select :value="fields.type" class="sel" :title="fields.type" @change="changeType(($event.target as HTMLSelectElement).value)">
              <option value="">待识别</option>
              <option v-for="kind in kinds" :key="kind" :value="kind">{{ kind }}</option>
            </select>
          </label>
        </div>
        <label class="f w">
          销售方
          <textarea v-model="fields.seller" rows="2" class="in seller-input" :title="fields.seller" />
          <SupplierMatch v-model="fields.seller" @update:model-value="markEdited" />
        </label>
        <label class="f w">
          购买方
          <SearchSelect multiline v-model="fields.buyer" :options="directory.buyers" label="购买方" placeholder="搜索档案或输入新抬头" allow-custom @update:model-value="markEdited" />
          <span v-if="buyerUnmatched" class="match w"><AppIcon name="alert" :size="14" />不在购买方档案中</span>
        </label>
      </div>
    </section>

    <!-- 费用归属 -->
    <section v-if="!supplementType(fields) && !invoice.linkedLedgerKey && !invoice.paymentId" class="sec" aria-label="费用归属">
      <h4>
        <span class="bar"></span>费用归属
        <span class="sp1"></span>
        <button type="button" class="v4-btn s" @click="allocationOpen = true">工地分摊</button>
      </h4>
      <p v-if="isMultiProject(assignment)" class="fs12 soft">多工地分摊：{{ projectNames(assignment) || '待分配' }}</p>
      <div v-else class="fg">
        <label class="f">
          归属类型
          <select :value="allocationKind(assignment)" class="sel" @change="setAssignment('allocation', ($event.target as HTMLSelectElement).value)">
            <option v-for="kind in allocations" :key="kind" :value="kind">{{ kind }}</option>
          </select>
        </label>
        <label class="f">
          费用标签
          <select :value="expenseTag" class="sel" @change.stop="changeTag">
            <option value="">未分类</option>
            <option v-for="tag in EXPENSE_TAGS" :key="tag" :value="tag">{{ tag }}</option>
          </select>
        </label>
        <label class="f w">
          使用工地
          <V4SiteCombobox :model-value="assignment.project || ''" placeholder="搜索工地档案" @update:model-value="setAssignment('project', $event)" />
        </label>
        <div v-if="recent.length" class="recent w">
          <span>近期常用</span>
          <button
            v-for="project in recent"
            :key="project"
            type="button"
            :class="{ on: assignment.project === project }"
            :aria-pressed="assignment.project === project"
            @click="setAssignment('project', project)"
          >
            {{ project }}
          </button>
        </div>
      </div>
      <InvoiceProjectAllocationDialog v-if="allocationOpen" :entry="allocationEntry" :draft="!previous" @apply="applyAllocation" @close="allocationOpen = false" />
    </section>

    <!-- 经手、付款与备注折叠区 -->
    <div class="fold" :class="{ open: notesOpen }">
      <button type="button" class="row" style="width:100%;border:0;background:transparent;padding:0;cursor:pointer;text-align:left" @click="notesOpen = !notesOpen">
        <AppIcon name="edit" :size="16" />
        <b>经手、付款与备注</b>
        <span class="pill" :class="filledCount ? 'a' : 'n'">{{ filledCount ? `已填 ${filledCount} 项` : '未填写' }}</span>
        <span class="sp1"></span>
        <span class="muted">{{ notesOpen ? '收起 ⌃' : '展开 ›' }}</span>
      </button>
      <div v-if="notesOpen" class="fg">
        <label v-for="[key, label] in extraFields" :key="key" class="f" :class="{ w: key === 'assignmentNote' }">
          {{ label }}
          <input :type="key === 'paymentDate' ? 'date' : 'text'" :value="assignment[key] || ''" class="in" @change="setAssignment(key, ($event.target as HTMLInputElement).value)" />
        </label>
        <label class="f w">
          票面备注
          <textarea v-model="fields.remark" class="in" style="height:64px;padding:8px 12px" />
        </label>
        <label class="w row fs12 soft" style="cursor:pointer">
          <input type="checkbox" :checked="reimbursementSelected" @input.stop @change="emit('select-reimbursement', invoice.id, ($event.target as HTMLInputElement).checked)" />
          加入批量报销操作
        </label>
      </div>
    </div>
  </article>
</template>

<style scoped>
.moneyin { display: flex; align-items: center; gap: 8px; margin: 8px 0 10px; }
.moneyin .in { height: 44px; font-size: 22px; font-weight: 700; border-color: #f59e0b; background: #fff; }
.moneyin .cur { font-size: 18px; font-weight: 700; color: var(--tx2); }
.trio { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
.trio .in { height: 34px; }
.fg-date-type {
  grid-column: 1 / -1;
  display: grid;
  grid-template-columns: minmax(104px, 0.82fr) minmax(0, 1.38fr);
  gap: 10px;
}
.sec :deep(.in),
.sec :deep(.sel) {
  font-size: 12px;
  padding-left: 9px;
  padding-right: 9px;
}
.sec :deep(.sel) {
  padding-right: 24px;
  background-position: right 6px center;
}
.seller-input {
  height: auto !important;
  min-height: 46px;
  padding: 6px 9px !important;
  line-height: 1.45;
  resize: vertical;
}
.match { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--ok); margin-top: 2px; }
.match.w { color: var(--wn); }
.recent { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; font-size: 12px; color: var(--tx3); }
.recent button {
  height: 26px;
  padding: 0 10px;
  border-radius: 99px;
  border: 1px solid var(--bd);
  background: #fff;
  font-size: 12px;
  color: var(--tx2);
  cursor: pointer;
}
.recent button.on { border-color: var(--a); color: var(--a-d); background: var(--a-s); }
</style>
