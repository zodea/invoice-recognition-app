<script setup lang="ts">
import { UiModal } from './ui/modal'
import type { InvoiceFact } from '../lib/invoice-domain.ts'
import type { KeyedInvoice } from '../lib/invoice-ui-types.ts'
import { errorText } from '../lib/invoice-ui-types.ts'
import { useExpenseOptions } from "../composables/useExpenseOptions";
const expenseChoices = useExpenseOptions();
import { computed, ref } from "vue";
import { invoiceActions, invoiceStore } from "../invoiceStore.ts";
import { deductionStatus, historyStatus, missingReimbursementFields } from "../lib/invoice-ledger-state.ts";
import { isMultiProject, projectNames } from "../lib/invoice-allocation.ts";

defineProps<{open:boolean}>();
const emit = defineEmits<{'update:open':[value:boolean]}>();
const query = ref("");
const filter = ref("all");
const page = ref(1);
const message = ref("");
const selectedKeys = ref<string[]>([]);
const currentKeys = computed(() => new Set(invoiceStore.invoices.filter(i => i.status === "done").map(i => historyStatus(invoiceStore.ledger, i).entry?.key).filter(Boolean)));
const entries = computed(() => Object.entries(invoiceStore.ledger).map(([key,entry])=>({...entry,key})).filter(e => {
  const match = currentKeys.value.has(e.key);
  const reimbursed = e.reimbursement === "已报销";
  if (filter.value === "current" && !match) return false;
  if (filter.value === "matched" && !(match && reimbursed)) return false;
  if (filter.value === "reimbursed" && !reimbursed) return false;
  if (filter.value === "unknown" && (e.reimbursement || "未核对") !== "未核对") return false;
  return [e.number, e.seller, e.reimburser, projectNames(e), e.allocation, e.assignmentNote, e.purpose, e.tags]
    .join(' ').includes(query.value.trim());
}));
const pages = computed(() => Math.max(1, Math.ceil(entries.value.length / 20)));
const shown = computed(() => entries.value.slice((Math.min(page.value, pages.value) - 1) * 20, Math.min(page.value, pages.value) * 20));
function update(e:KeyedInvoice, key:keyof InvoiceFact, event:Event|{target:{value:string}}) {
  try {
    const target = event.target;
    if (!target || !("value" in target)) return;
    const result = invoiceActions.updateReconciliation(e.key, { [key]: String(target.value) });
    if (!result.ok) { message.value = result.message ?? ""; target.value = String(e[key] || (key === "reimbursement" ? "未核对" : "")); }
    else message.value = "";
  } catch (err) { message.value = `保存失败：${errorText(err)}`; }
}
function markBatch(date:string) {
  try {
    const result = invoiceActions.markReimbursedBatch(selectedKeys.value, date);
    message.value = `已标记 ${result.marked} 条；跳过已报销 ${result.already} 条${result.missing ? `，找不到 ${result.missing} 条` : ""}。`;
    selectedKeys.value = [];
  } catch (err) { message.value = `保存失败：${errorText(err)}`; }
}
</script>
<template>
  <UiModal.Root :model-value="open" @update:model-value="emit('update:open', $event)">
    
      
      <UiModal.Content class="fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 w-[min(1350px,96vw)] max-h-[90vh] flex flex-col bg-panel rounded-card shadow-pop border border-line overflow-hidden outline-none">
        <div class="flex justify-between items-center px-4 py-3 border-b border-line"><UiModal.Title class="text-base font-semibold">历史发票报销核对</UiModal.Title><UiModal.Close class="ui-btn">关闭</UiModal.Close></div>
        <div class="px-4 py-2 text-xs text-ink-secondary bg-surface border-b border-line-subtle">抵税和报销分别记录。批量标记时请选择实际报销日期，资料不完整的记录可之后补充。</div>
        <div class="flex flex-wrap items-center gap-2 px-4 py-2.5 border-b border-line"><input v-model="query" class="ui-input w-72" placeholder="搜索号码、销售方、报销人、工地或用途" @input="page = 1" /><select v-model="filter" class="ui-input w-52" @change="page = 1"><option value="all">全部</option><option value="current">当前发票匹配的台账</option><option value="matched">当前发票中已报销的重合项</option><option value="reimbursed">已报销</option><option value="unknown">未核对</option></select><span class="ml-auto text-xs text-ink-secondary ui-money">共 {{ entries.length }} 条</span></div>
        <InvoiceReimbursementBatch :selected-count="selectedKeys.length" :visible-count="entries.length" @select-filtered="selectedKeys = entries.map(e => e.key)" @clear="selectedKeys = []" @mark="markBatch" />
        <div v-if="message" class="px-4 py-2 text-xs text-[#92400e] bg-[#fffbeb]" role="status">{{ message }}</div>
        <div class="flex-1 min-h-0 overflow-auto"><table class="reconcile-table"><thead><tr><th scope="col" class="w-10 text-center">选择</th><th scope="col">发票号码 / 日期</th><th scope="col">销售方 / 金额</th><th scope="col">抵税</th><th scope="col">报销状态与日期</th><th scope="col">报销人</th><th scope="col">工地</th><th scope="col">用途</th><th scope="col">付款方式</th><th scope="col">自定义标签</th><th scope="col">当前匹配</th></tr></thead><tbody><tr v-for="e in shown" :key="e.key"><td class="text-center"><input v-model="selectedKeys" type="checkbox" :value="e.key" :aria-label="`选择发票 ${e.number}`" /></td><td class="ui-money"><div class="font-medium">{{ e.number }}</div><small class="text-ink-soft">{{ e.date || '—' }}</small></td><td><div class="max-w-52 truncate" :title="e.seller">{{ e.seller || '—' }}</div><small class="ui-money text-ink-secondary">{{ e.total === '' ? '—' : '¥' + e.total }}</small></td><td>{{ deductionStatus(e) }}</td><td><div class="flex flex-col gap-1 min-w-34"><select class="ui-input" :value="e.reimbursement || '未核对'" @change="update(e, 'reimbursement', $event)"><option>未核对</option><option>已报销</option><option>未报销</option></select><input class="ui-input" type="date" :value="e.reimbursementDate || ''" aria-label="报销日期" @change="update(e, 'reimbursementDate', $event)" /><div v-if="e.reimbursement === '已报销' && missingReimbursementFields(e).length" class="text-[11px] text-[#b45309]">缺少 {{ missingReimbursementFields(e).join('、') }}</div><div v-if="(e.batches || []).some(b => b.type !== '打印')" class="text-[11px] text-ink-soft">有历史批次，需核对</div></div></td><td class="min-w-32"><SearchSelect :model-value="e.reimburser || ''" :options="expenseChoices.reimburser" label="报销人" @update:model-value="update(e, 'reimburser', {target:{value:$event}})" /></td><td class="min-w-42">
          <span v-if="isMultiProject(e)" class="text-ink-secondary" title="请在发票台账详情中配置多工地分配">{{ projectNames(e) || '多工地分配（待配置）' }}</span>
          <SearchSelect v-else :model-value="e.project || ''" :options="expenseChoices.project" label="工地" @update:model-value="update(e, 'project', {target:{value:$event}})" />
        </td><td class="min-w-38"><SearchSelect :model-value="e.purpose || ''" :options="expenseChoices.purpose" label="用途" allow-custom @update:model-value="update(e, 'purpose', {target:{value:$event}})" /></td><td class="min-w-32"><SearchSelect :model-value="e.payment || ''" :options="expenseChoices.payment" label="付款方式" @update:model-value="update(e, 'payment', {target:{value:$event}})" /></td><td class="min-w-42"><SearchTags :model-value="e.tags || ''" :options="expenseChoices.tags" @update:model-value="update(e, 'tags', {target:{value:$event}})" /></td><td>{{ currentKeys.has(e.key) ? '匹配' : '—' }}</td></tr><tr v-if="!shown.length"><td colspan="11" class="py-10 text-center text-ink-soft">没有符合条件的发票记录</td></tr></tbody></table></div>
        <div class="flex items-center justify-end gap-2 px-4 py-2 border-t border-line bg-surface text-xs text-ink-secondary"><span class="mr-auto ui-money">共 {{ entries.length }} 条</span><button class="ui-btn" :disabled="page <= 1" @click="page--">上一页</button><span class="ui-money">{{ Math.min(page, pages) }} / {{ pages }}</span><button class="ui-btn" :disabled="page >= pages" @click="page++">下一页</button></div>
      </UiModal.Content>
    
  </UiModal.Root>
</template>

<style scoped>
.reconcile-table { width: 100%; min-width: 1180px; border-collapse: separate; border-spacing: 0; text-align: left; font-size: 12px; }
.reconcile-table th, .reconcile-table td { padding: 8px 10px; border-bottom: 1px solid #eef0f3; vertical-align: top; }
.reconcile-table th { position: sticky; top: 0; z-index: 2; background: #f9fafb; color: #4b5563; font-weight: 600; border-bottom: 1px solid #e2e8f0; white-space: nowrap; }
.reconcile-table tbody tr:hover td { background: #f8fafc; }
</style>
