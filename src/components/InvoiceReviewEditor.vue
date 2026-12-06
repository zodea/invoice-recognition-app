<script setup lang="ts">
import type { InvoiceFact } from '../lib/invoice-domain.ts'
import { errorText } from '../lib/invoice-ui-types.ts'
import type { KeyedInvoice } from '../lib/invoice-ui-types.ts'
import { isMultiProject, projectNames } from '../lib/invoice-allocation.ts';
import { useExpenseOptions } from "../composables/useExpenseOptions";
import { invoiceTypes, recentInvoiceProjects } from '../lib/invoice-workspace-fields.ts';
const expenseChoices = useExpenseOptions();
function fieldOptions(key: string) {
  const choices: Partial<Record<string, string[]>> = expenseChoices.value;
  return choices[key];
}
import { computed, ref, watch } from 'vue';
import { invoiceActions, invoiceStore } from '../invoiceStore.ts';
import { invoiceProblems } from '../lib/invoice-review';
import { allocationKind } from '../lib/payment-allocation.ts';
import { directory } from '../lib/expense-directory';
const props=defineProps<{entry:KeyedInvoice}>(); const emit=defineEmits<{close:[]}>();
import { flashAcceptedField } from '../lib/field-feedback.ts';

const allocationField = ref<HTMLLabelElement|null>(null);
function adoptProject(project:string) {
  draft.value.project = project;
  draft.value.allocation = '指定工地';
  checked.value = false;
  flashAcceptedField(allocationField.value);
}
const draft=ref<InvoiceFact>({}); const message=ref(''); const checked=ref(false);
watch(()=>props.entry, e=>{draft.value={...e,allocation:allocationKind(e)};checked.value=false;message.value='';},{immediate:true});
const problems=computed(()=>[...invoiceProblems(draft.value), ...(draft.value.allocation==='指定工地' && !draft.value.project ? ['请选择工地，或改选加油、个人报账、待确认'] : [])]);
const kinds = computed(() => [...new Set([...invoiceTypes, draft.value.type].filter(Boolean))]);
const recent = computed(() => recentInvoiceProjects(Object.values(invoiceStore.ledger), directory.projects));
const fields = [['service','费用名称'],['purpose','用途'],['expenseOwner','费用归属人'],['paymentDate','支付日期'],['payer','付款人'],['reimburser','报销人'],['assignmentNote','归属备注'],['remark','备注']] as const;
const filled = computed(() => fields.filter(([key]) => String(draft.value[key] || '').trim()).length);
function save(){try{const r=invoiceActions.saveReviewedInvoice(props.entry.key,draft.value);if(r.ok)emit('close');else message.value=r.message ?? "";}catch(e){message.value=errorText(e);}}
</script>
<template>
  <section aria-label="编辑与复核发票" class="review-editor" @input="checked = false">
    <h3 class="review-heading">编辑与复核</h3>
    <div class="review-pair">
      <label class="ui-label">发票日期<input v-model="draft.date" class="ui-input" type="date" /></label>
      <label class="ui-label">票种<select v-model="draft.type" class="ui-input" @change="checked = false"><option value="">待确定</option><option v-for="kind in kinds" :key="kind">{{ kind }}</option></select></label>
    </div>
    <div class="review-parties">
      <label class="ui-label">购买方<SearchSelect multiline v-model="draft.buyer" :options="directory.buyers" label="购买方" allow-custom @update:model-value="checked = false" /></label>
      <label class="ui-label">销售方 / 厂家<textarea v-model="draft.seller" rows="1" class="ui-input growing-field" :title="draft.seller" /><SupplierMatch v-model="draft.seller" @update:model-value="checked = false" /></label>
    </div>
    <div class="review-amounts">
      <InvoiceMoneyField v-model="draft.amount" label="金额（不含税）" />
      <InvoiceMoneyField v-model="draft.tax" label="税额" />
      <InvoiceMoneyField v-model="draft.total" label="价税合计" />
    </div>
    <fieldset class="min-w-0">
      <legend class="mb-1 text-sm font-semibold">发票状态与红冲信息</legend>
      <div class="grid grid-cols-2 gap-2">
        <label class="ui-label">发票状态<input v-model.trim="draft.invoiceStatus" class="ui-input" list="review-invoice-status" /></label>
        <datalist id="review-invoice-status"><option v-for="status in ['正常','已红冲-全额','已红冲-部分','已作废','异常','失控']" :key="status" :value="status" /></datalist>
        <label class="ui-label">红蓝字标识<select v-model="draft.redBlue" class="ui-input" @change="checked = false">
          <option value="">未标明</option><option>蓝字</option><option>红字</option>
          <option v-if="entry.redBlue && !['蓝字','红字'].includes(entry.redBlue)">{{ entry.redBlue }}</option>
        </select></label>
        <label class="ui-label">红字锁定标志<input v-model.trim="draft.redLockFlag" class="ui-input" list="review-lock-status" /></label>
        <datalist id="review-lock-status"><option value="锁定" /><option value="未锁定" /></datalist>
        <label class="ui-label">对应蓝字票号<input v-model.trim="draft.redOffsetTargetNumber" class="ui-input ui-money" inputmode="numeric" /></label>
        <label class="ui-label">红字确认单号<input v-model.trim="draft.redConfirmNo" class="ui-input" /></label>
      </div>
    </fieldset>
    <p v-if="isMultiProject(entry)">多工地分配：{{ projectNames(entry) || '待分配' }}（请在工地分配中调整）</p>
    <template v-else>
      <label ref="allocationField" class="ui-label">费用归属<ExpenseAllocationSelect v-model="draft.allocation" v-model:project="draft.project" v-model:buyer="draft.buyer" @change="checked = false" /></label>
      <div v-if="recent.length" class="flex flex-wrap items-center gap-1.5"><span>近期常用</span><button v-for="project in recent" :key="project" class="ui-btn-sm" @click="adoptProject(project)">{{ project }}</button></div>
    </template>
    <UiDisclosure class="ui-section border-l-3" :class="filled ? 'border-l-brand' : 'border-dashed'">
      <template #label>经手、付款与备注 <span :class="filled ? 'ui-badge-brand' : 'ui-badge-neutral'">{{ filled ? `已填 ${filled} 项` : '未填写' }}</span></template>
      <div class="review-pair">
        <label v-for="[key, label] in fields" :key="key" class="ui-label">{{ label }}<SearchSelect v-if="fieldOptions(key)" :multiline="key === 'purpose'" v-model="draft[key]" :options="fieldOptions(key) ?? []" :label="label" :allow-custom="key === 'purpose'" @update:model-value="checked = false" /><textarea v-else-if="['service','remark','assignmentNote'].includes(key)" v-model="draft[key]" rows="1" class="ui-input growing-field" :title="draft[key]" /><input v-else v-model="draft[key]" class="ui-input" :type="key === 'paymentDate' ? 'date' : 'text'" /></label>
      </div>
    </UiDisclosure>
    <ul v-if="problems.length" role="alert"><li v-for="problem in problems" :key="problem">{{ problem }}</li></ul>
    <label class="inline-check review-confirm"><input v-model="checked" type="checkbox" @input.stop /> 我已对照原件确认买卖方、日期和金额</label>
    <p v-if="message" role="alert">{{ message }}</p>
    <div class="flex gap-2"><button class="ui-btn-primary" :disabled="problems.length > 0 || !checked" @click="save">保存复核结果</button><button class="ui-btn" @click="emit('close')">取消编辑</button></div>
  </section>
</template>
<style scoped>
.review-editor { container-type:inline-size; display:grid; min-width:0; gap:12px; padding:12px; margin-top:8px; background:#fff; border:1px solid #cbd5e1; }
.review-editor .review-heading { margin:0; font-weight:600; }
.review-pair, .review-parties, .review-amounts { display:grid; align-items:start; gap:10px; }
.review-editor label { min-width:0; }
.review-editor input:not([type=checkbox]), .review-editor select { min-width:0; width:100%; }
.review-editor ul { color:#b91c1c; }
.review-editor p { font-size:12px; }
@container (min-width:300px) {
  .review-pair { grid-template-columns:repeat(2,minmax(0,1fr)); }
}
@container (min-width:360px) {
  .review-amounts { grid-template-columns:repeat(3,minmax(0,1fr)); }
}
@container (min-width:560px) {
  .review-parties { grid-template-columns:repeat(2,minmax(0,1fr)); }
}
</style>
