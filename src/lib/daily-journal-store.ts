import { takeStoredJson } from './app-storage.ts';
import { reactive } from 'vue';
import { countPaymentExpense } from './payment-store.ts';
import { persistPaymentRows, registerPaymentRows } from './payment-invoice-links.ts';

import type { PaymentRow } from './payment-types.ts';
const STORAGE_KEY = 'dailyJournal.v1';
let initialRows:PaymentRow[] = [];
try {
  const loaded = takeStoredJson<PaymentRow[]>(STORAGE_KEY);
  if (Array.isArray(loaded)) initialRows = loaded;
} catch { /* 首次运行或存储不可用 */ }

export const dailyJournalStore = reactive({ rows: initialRows });
registerPaymentRows(STORAGE_KEY, dailyJournalStore);

export function saveDailyJournal(rows:PaymentRow[]) {
  persistPaymentRows(STORAGE_KEY, rows);
}

export function updateJournalAssignment(id: string, fingerprint: string, patch: Pick<PaymentRow, 'allocation'|'project'>) {
  const index = dailyJournalStore.rows.findIndex(row => row.id === id);
  const current = dailyJournalStore.rows[index];
  if (!current || current.transferredPaymentId || JSON.stringify(current) !== fingerprint) {
    throw new Error('速记记录已变更，请重新打开明细。');
  }
  const next = [...dailyJournalStore.rows];
  next[index] = { ...current, ...patch };
  saveDailyJournal(next);
}

export function countJournalExpense(record:PaymentRow) {
  return !record?.transferredPaymentId && countPaymentExpense(record);
}

export function transferJournalRecordsToPayments(ids:string[], journalRows:PaymentRow[], paymentRows:PaymentRow[]) {
  const targetSet = new Set(ids);
  const existingPaymentIds = new Set((paymentRows || []).map(r => r.id));
  const transferred:PaymentRow[] = [];
  const nextPayments = [...(paymentRows || [])];

  const nextJournal = (journalRows || []).map(row => {
    if (!targetSet.has(row.id) || row.transferredPaymentId || row.direction === 'inflow') {
      return row;
    }
    const paymentId = existingPaymentIds.has(row.id) ? `from_${row.id}` : row.id;
    const paymentRecord = {
      ...row,
      id: paymentId,
      source: row.source || `日常速记转入 / ${row.date || ''}`,
      reimbursement: row.reimbursement === '已报销' ? '已报销' : '未报销',
    };
    nextPayments.unshift(paymentRecord);
    existingPaymentIds.add(paymentId);
    transferred.push(paymentRecord);
    return {
      ...row,
      transferredPaymentId: paymentId,
      transferredAt: new Date().toISOString().slice(0, 10),
    };
  });

  return { nextJournal, nextPayments, transferred };
}
