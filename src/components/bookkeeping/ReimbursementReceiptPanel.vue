<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import ConfirmAction from '../ConfirmAction.vue'
import { useConfirmation } from '../../composables/useConfirmation.ts'
import { directory } from '../../lib/expense-directory.ts'
import { formatMoney } from '../../lib/format.ts'
import { flushLocalData } from '../../lib/local-data.ts'
import type { PaymentRow } from '../../lib/payment-types.ts'
import { addReimbursementReceipt, deleteReimbursementReceipt, reimbursementReceiptStore, summarizeReimbursementReceipts,
  updateReimbursementReceipt, type ReimbursementReceipt } from '../../lib/reimbursement-receipts.ts'
import { toast, toastError } from '../../lib/toast.ts'

const props = defineProps<{ personalPayments: PaymentRow[] }>()
const { confirmation, requestConfirmation, answerConfirmation } = useConfirmation()
const summary = computed(() => summarizeReimbursementReceipts(reimbursementReceiptStore.rows, props.personalPayments))
const metrics = { totalPersonalExpense: '累计个人垫资', totalReimbursed: '已标记报销', totalReceived: '已登记收款', unreceivedBalance: '未回款差额' }
const rows = computed(() => [...reimbursementReceiptStore.rows].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)))
function emptyForm() {
  const now = new Date()
  const date = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-')
  return { date, amount: '', payer: '', receiver: '', project: '', method: '银行转账', note: '' }
}
const form = ref(emptyForm()), editing = shallowRef(''), saving = shallowRef(false)
function reset() { editing.value = ''; form.value = emptyForm() }
function edit(row: ReimbursementReceipt) {
  editing.value = row.id
  form.value = { date: row.date, amount: String(row.amount), payer: row.payer, receiver: row.receiver, project: row.project, method: row.method, note: row.note }
}
async function save() {
  if (saving.value) return
  saving.value = true
  try {
    const data = { ...form.value, amount: Number(form.value.amount), payer: form.value.payer.trim(), receiver: form.value.receiver.trim() }
    if (editing.value) updateReimbursementReceipt(editing.value, data)
    else addReimbursementReceipt(data)
    reset()
    await flushLocalData()
    toast('已保存收款记录')
  } catch (err) { toastError(err instanceof Error ? err.message : String(err)) }
  finally { saving.value = false }
}
async function remove(row: ReimbursementReceipt) {
  if (!await requestConfirmation('删除收款记录', row.date + ' ' + row.receiver + ' 实收 ¥' + formatMoney(row.amount), '确认删除')) return
  try {
    deleteReimbursementReceipt(row.id)
    if (editing.value === row.id) reset()
    await flushLocalData()
    toast('已删除收款记录')
  } catch (err) { toastError(err instanceof Error ? err.message : String(err)) }
}
</script>

<template>
  <section class="receipt-panel">
    <ConfirmAction :request="confirmation" @answer="answerConfirmation" />
    <dl class="metrics">
      <div v-for="(label, key) in metrics" :key="key"><dt>{{ label }}</dt><dd class="ui-money">¥{{ formatMoney(summary[key]) }}</dd></div>
    </dl>
    <form class="receipt-form" @submit.prevent="save">
      <label class="ui-label">收款日期<input v-model="form.date" class="ui-input" type="date" required /></label>
      <label class="ui-label">实收金额<input v-model="form.amount" class="ui-input ui-money" type="number" step=".01" min=".01" required /></label>
      <label class="ui-label">打款公司/人<input v-model.trim="form.payer" class="ui-input" required /></label>
      <label class="ui-label">收款人<input v-model.trim="form.receiver" class="ui-input" required /></label>
      <label class="ui-label">工地<input v-model.trim="form.project" class="ui-input" list="receipt-projects" /></label>
      <datalist id="receipt-projects"><option v-for="name in directory.projects" :key="name">{{ name }}</option></datalist>
      <label class="ui-label">方式<input v-model.trim="form.method" class="ui-input" list="receipt-methods" /></label>
      <datalist id="receipt-methods"><option v-for="name in directory.paymentMethods" :key="name">{{ name }}</option></datalist>
      <label class="ui-label">备注<input v-model.trim="form.note" class="ui-input" /></label>
      <div class="flex items-end gap-2">
        <button class="ui-btn-primary" type="submit" :disabled="saving">{{ editing ? '保存修改' : '登记收款' }}</button>
        <button v-if="editing" class="ui-btn" type="button" @click="reset">取消</button>
      </div>
    </form>
    <div class="overflow-auto">
      <table class="receipt-table">
        <thead><tr><th>收款日期</th><th>实收金额</th><th>打款公司/人</th><th>收款人</th><th>工地</th><th>方式</th><th>备注</th><th>操作</th></tr></thead>
        <tbody><tr v-for="row in rows" :key="row.id">
          <td>{{ row.date }}</td><td class="ui-money">{{ formatMoney(row.amount) }}</td><td>{{ row.payer }}</td><td>{{ row.receiver }}</td>
          <td>{{ row.project || '—' }}</td><td>{{ row.method || '—' }}</td><td>{{ row.note || '—' }}</td>
          <td><button class="ui-btn-ghost" @click="edit(row)">编辑</button><button class="ui-btn-ghost text-danger" @click="remove(row)">删除</button></td>
        </tr><tr v-if="!rows.length"><td colspan="8" class="text-center text-ink-soft">暂无收款记录</td></tr></tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.receipt-panel { padding: 16px 20px; overflow: auto; }
.metrics,.receipt-form { display: grid; gap: 12px; margin-bottom: 18px; }
.metrics { grid-template-columns: repeat(auto-fit,minmax(130px,1fr)); padding: 14px; background: #f8fafc; }
.metrics dt { color: #475569; font-size: 12px; }
.metrics dd { margin: 4px 0 0; font-weight: 650; }
.receipt-form { grid-template-columns: repeat(auto-fit,minmax(150px,1fr)); }
.receipt-table { width: 100%; border-collapse: collapse; text-align: left; font-size: 13px; }
.receipt-table th,.receipt-table td { padding: 8px; border-bottom: 1px solid #e2e8f0; }
.receipt-table th { white-space: nowrap; background: #f8fafc; }
</style>
