<script setup lang="ts">
import { errorText } from '../lib/invoice-ui-types.ts'
import type { CurrentInvoice } from '../lib/invoice-ui-types.ts'
import { computed, ref, watch } from 'vue';
import { invoiceActions, invoiceStore } from '../invoiceStore.ts';
import { toast, toastError, toastWarn } from '../lib/toast.ts';
import {supplementType} from '../lib/invoice-supplements.ts';
import { useConfirmation } from '../composables/useConfirmation.ts';
import { appSettings } from '../lib/app-settings.ts';
import { checkMajorSupplierMatch } from '../lib/major-supplier-check.ts';
import { emptySupplier, saveSuppliers, supplierStore } from '../lib/supplier-directory.ts';
const emit=defineEmits<{'open-payment':[id:string];'match-payment':[files:File[]];classify:[id:string, kind:'其他票据'|'重核发票'|'行程及费用明细'|'付款凭证附件']}>();
const props = defineProps<{invoice:CurrentInvoice}>();
const { confirmation, requestConfirmation, answerConfirmation } = useConfirmation();
const decision = computed(() => invoiceActions.intakeDecision(props.invoice));
const finished = computed(() => ['saved','payment-saved','linked','attachment-saved'].includes(decision.value.state));
const supplierMatch = computed(() => checkMajorSupplierMatch(props.invoice.fields, supplierStore.list, appSettings.majorSupplierThreshold));
const selectedSupplier = ref('');
watch(() => [props.invoice.id, supplierMatch.value.seller], () => { selectedSupplier.value = ''; });
function saveSeller(asAlias = false) {
  const { seller, needsPrompt } = supplierMatch.value;
  if (!needsPrompt) return;
  try {
    if (asAlias) {
      const existing = supplierStore.list.find(row => row.id === selectedSupplier.value);
      if (!existing) return;
      saveSuppliers(supplierStore.list.map(row => row.id === existing.id ? { ...row, aliases: [...(row.aliases || []), seller] } : row));
      toast(`已将「${seller}」存为「${existing.name}」的别名`);
    } else {
      const fields = props.invoice.fields;
      saveSuppliers([...supplierStore.list, { ...emptySupplier(), name: seller, taxNo: fields.sellerTaxId || '',
        project: props.invoice.assignmentDraft?.project ?? fields.project ?? '', source: 'invoice' }]);
      toast(`已将「${seller}」加入分供方库`);
    }
  } catch (error) { toastError(errorText(error)); }
}
async function saveInvoice() {
  try { const result = await invoiceActions.saveRecognizedInvoices([props.invoice]); if (result.failed) toastError(result.errors.join('；')); else if (result.saved) toast('已保存到历史进项台账'); else toastWarn(decision.value.reason); }
  catch (error) { toastError(errorText(error)); }
}
async function markOther() {
  if (!await requestConfirmation('确认其他票据', '确认这不是需要计入本公司进项台账的发票？将加上“其他票据”标签，随后可保存到付款凭证。票面购买方原文会保留。', '标记其他票据')) return;
  emit('classify', props.invoice.id, '其他票据');
}
async function transfer() {
  try { const result = await invoiceActions.transferOtherReceipt(props.invoice); toast(result.existing?'已找到这份原件的付款记录':'付款凭证已保存');emit('open-payment',result.row.id); }
  catch (error) { toastError(errorText(error)); }
}

</script>
<template>
  <div class="intake-review" aria-label="票据入账检查">
    <ConfirmAction :request="confirmation" @answer="answerConfirmation" />
    <aside v-if="supplierMatch.needsPrompt && ['ready','review','saved'].includes(decision.state)" class="major-supplier-note" aria-label="大额分供方提示">
      <strong>大额发票的销售方尚未匹配分供方档案</strong>
      <p>「{{ supplierMatch.seller }}」的票面价税合计绝对值为 {{ supplierMatch.amount.toFixed(2) }} 元，已达到 {{ supplierMatch.threshold }} 元提示门槛。可继续核对和入账。</p>
      <div class="flex flex-wrap items-center gap-2">
        <button type="button" class="btn" @click="saveSeller()">加入分供方库</button>
        <template v-if="supplierStore.list.length">
          <select v-model="selectedSupplier" class="field-input" aria-label="关联已有分供方">
            <option value="">选择已有分供方</option>
            <option v-for="row in supplierStore.list" :key="row.id" :value="row.id">{{ row.name }}</option>
          </select>
          <button type="button" class="btn" :disabled="!selectedSupplier" @click="saveSeller(true)">存为已有分供方别名</button>
        </template>
      </div>
    </aside>
    <button v-if="decision.state==='ready'" type="button" class="btn-primary" :disabled="invoiceStore.savingIntake" @click="saveInvoice">确认保存</button>
    <button v-if="decision.state==='receipt' && !invoice.paymentMatchNote" class="btn-primary" :disabled="invoiceStore.savingIntake" @click="transfer">保存付款凭证</button>
    <button v-if="decision.state==='receipt' && invoice.blob" class="btn" @click="emit('match-payment',[invoice.blob])">核对付款清单</button>
    <button v-if="decision.state==='payment-saved'" class="btn" @click="emit('open-payment',invoice.paymentId)">查看付款记录</button>
    <InvoiceSupplementLink v-if="supplementType(invoice.fields)" :invoice="invoice" :fields="invoice.fields" :file="invoice.blob" />
    <span v-if="!finished && decision.state === 'review' && !supplementType(invoice.fields)" class="intake-hint">快捷归类与票据操作</span>
    <UiPopover v-if="!finished" position="bottom span-left" label="更多票据处理操作" class="intake-menu"><template #trigger>更多 ▾</template>
        <button v-if="['ready','review'].includes(decision.state)" class="btn" @click="emit('classify',invoice.id,'行程及费用明细')">作为发票附件保存</button>
        <button v-if="['review','ready'].includes(decision.state)" class="btn" :disabled="invoiceStore.savingIntake" @click="markOther">标记为其他票据</button>
        <template v-if="decision.state==='receipt'"><button class="btn" @click="emit('classify',invoice.id,'付款凭证附件')">作为附件关联主发票</button><button class="btn" @click="emit('classify',invoice.id,'重核发票')">这是发票，重新核对</button></template>
      </UiPopover>
  </div>
</template>
<style>
.intake-review{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0;max-width:100%;flex-wrap:wrap;margin-bottom:10px}
.intake-hint{font-size:11.5px;color:#64748b;margin-right:auto}
.major-supplier-note{flex:1 0 100%;box-sizing:border-box;padding:10px 12px;border:1px solid #ebd49e;border-radius:6px;background:#fff8e9;color:#704e10;font-size:12px;overflow-wrap:anywhere}
.major-supplier-note p{margin:4px 0 8px;line-height:1.5}
.major-supplier-note select{width:auto;max-width:100%;min-width:0}
.intake-tag,.intake-more{font:inherit;font-size:12px;line-height:20px;padding:2px 7px;border-radius:4px;cursor:pointer;white-space:nowrap}
.intake-tag{color:#38618c;background:#edf3fa;border:1px solid #dce7f3}
.intake-tag.issue{color:#98600e;background:#fff7e5;border-color:#f0dbb0}
.intake-tag.finished{color:#397149;background:#f1f8f3;border-color:#d5e8da}
.intake-more{background:transparent;border:1px solid transparent;color:#64748b}
.intake-more:hover{background:#f1f5f9}
.intake-tag:focus-visible,.intake-more:focus-visible{outline:2px solid #1769c2;outline-offset:2px}
.intake-tooltip{z-index:2100;max-width:min(300px,calc(100vw - 24px));padding:8px 11px;border:1px solid #e6d5b2;border-radius:6px;background:#fffbef;color:#755422;box-shadow:0 4px 16px #23334d18;font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.intake-menu{z-index:2050;display:flex;flex-direction:column;gap:7px;width:max-content;max-width:min(360px,calc(100vw - 24px));max-height:76dvh;overflow:auto;padding:10px;border:1px solid #dce4ee;border-radius:7px;background:white;box-shadow:0 6px 22px #23334d20}
.intake-menu button{font-size:12px;padding:6px 10px;min-height:30px}
</style>
