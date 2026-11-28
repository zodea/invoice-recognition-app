import { appStorage } from './app-storage.js';
import { reactive } from 'vue';
import { countPaymentExpense } from './payment-store.js';

const STORAGE_KEY = 'dailyJournal.v1';
let initialRows = [];
try {
  initialRows = JSON.parse(appStorage.getItem(STORAGE_KEY) || '[]');
} catch { /* 首次运行或存储不可用 */ }

export const dailyJournalStore = reactive({ rows: initialRows });

export function saveDailyJournal(rows) {
  appStorage.setItem(STORAGE_KEY, JSON.stringify(rows));
  dailyJournalStore.rows = rows;
}

export function countJournalExpense(record) {
  return !record?.transferredPaymentId && countPaymentExpense(record);
}

export function transferJournalRecordsToPayments(ids, journalRows, paymentRows) {
  const targetSet = new Set(ids);
  const existingPaymentIds = new Set((paymentRows || []).map(r => r.id));
  const transferred = [];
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
