import { reactive } from 'vue'
import { appStorage, takeStoredJson } from './app-storage.ts'
import { moneyCents } from './invoice-allocation.ts'
import { isInflowPayment } from './payment-store.ts'
import type { PaymentRow } from './payment-types.ts'

export interface ReimbursementReceipt {
  id: string
  date: string
  amount: number
  payer: string
  receiver: string
  project: string
  method: string
  note: string
  linkedPaymentIds?: string[]
  batchIds?: string[]
  createdAt: string
}
type ReceiptInput = Omit<ReimbursementReceipt, 'id' | 'createdAt'>
const storageKey = 'reimbursementReceipts.v1'

function validate(rows: ReimbursementReceipt[]) {
  if (!Array.isArray(rows)) throw Error('收款登记数据格式异常')
  const ids = new Set<string>()
  for (const row of rows) {
    if (!row?.id || ids.has(row.id)) throw Error('收款登记编号缺失或重复')
    ids.add(row.id)
    if (typeof row.amount !== 'number' || (moneyCents(row.amount) ?? 0) <= 0) throw Error('实收金额须为正数，最多两位小数')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.date) || new Date(row.date).toJSON()?.slice(0, 10) !== row.date) throw Error('请选择有效的收款日期')
    if (!row.payer?.trim() || !row.receiver?.trim()) throw Error('请填写打款公司或个人及收款人')
  }
  return rows
}

export const reimbursementReceiptStore = reactive({
  rows: validate(takeStoredJson<ReimbursementReceipt[]>(storageKey) ?? []),
})

export function saveReimbursementReceipts(rows: ReimbursementReceipt[]) {
  validate(rows)
  appStorage.setItem(storageKey, JSON.stringify(rows))
  reimbursementReceiptStore.rows = rows
}
export function addReimbursementReceipt(input: ReceiptInput) {
  const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16).padStart(8, '0')).join('')
  const row = { ...input, id, createdAt: new Date().toISOString() }
  saveReimbursementReceipts([row, ...reimbursementReceiptStore.rows])
  return row
}
export function updateReimbursementReceipt(id: string, patch: Partial<ReceiptInput>) {
  const current = reimbursementReceiptStore.rows.find(row => row.id === id)
  if (!current) throw Error('收款记录已移除')
  const updated = { ...current, ...patch, id, createdAt: current.createdAt }
  saveReimbursementReceipts(reimbursementReceiptStore.rows.map(row => row.id === id ? updated : row))
  return updated
}
export function deleteReimbursementReceipt(id: string) {
  saveReimbursementReceipts(reimbursementReceiptStore.rows.filter(row => row.id !== id))
}

export function isExpenseRow(row: PaymentRow) {
  return !isInflowPayment(row) && !row.transferredPaymentId && !row.duplicateOf && !row.supplementOnly && row.recordType !== '合计'
}

export function summarizeReimbursementReceipts(receipts: readonly ReimbursementReceipt[], personalPayments: readonly PaymentRow[]) {
  let expense = 0, reimbursed = 0
  for (const row of personalPayments) {
    if (!isExpenseRow(row)) continue
    const amount = Math.round(Number(row.total) * 100)
    if (!Number.isSafeInteger(amount)) continue
    expense += amount
    if (row.reimbursement === '已报销') reimbursed += amount
  }
  const received = receipts.reduce((sum, row) => sum + (moneyCents(row.amount) ?? 0), 0)
  return { totalPersonalExpense: expense / 100, totalReimbursed: reimbursed / 100,
    totalReceived: received / 100, unreceivedBalance: (expense - received) / 100 }
}
