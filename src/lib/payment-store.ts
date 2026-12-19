import type { PaymentRow } from './payment-types.ts';
import { takeStoredJson } from './app-storage.ts';
import { computed, reactive } from 'vue';
import { hasPaymentInvoiceLink, persistPaymentRows, registerPaymentRows } from './payment-invoice-links.ts';

const STORAGE_KEY = 'paymentRecords.v1';
let rows: PaymentRow[] = [];
try {
  const loaded = takeStoredJson<PaymentRow[]>(STORAGE_KEY);
  if (Array.isArray(loaded)) rows = loaded;
} catch { /* 首次运行或存储不可用 */ }
export const paymentStore = reactive({ rows });
registerPaymentRows(STORAGE_KEY, paymentStore);

export function isInflowPayment(record: Partial<PaymentRow>) {
  return Boolean(record && (record.direction === 'inflow' || record.entryCategory === 'inflow'));
}

export function countPaymentExpense(record: Partial<PaymentRow>) {
  return !isInflowPayment(record) && !record.duplicateOf && !hasPaymentInvoiceLink(record) && !record.supplementOnly && record.recordType !== '合计' &&
    (record.evidenceConfirmed || record.recordType === '现金无凭证' || record.cashWithoutEvidence);
}

export function needsPaymentEvidence(record: Partial<PaymentRow>) {
  return !isInflowPayment(record) && record.recordType !== '现金无凭证' && !record.cashWithoutEvidence && !record.supplementOnly && !record.evidenceConfirmed && !record.duplicateOf && !hasPaymentInvoiceLink(record);
}

export function isPendingInvoicePayment(record: Partial<PaymentRow>) {
  return Boolean(record && !isInflowPayment(record) && !record.duplicateOf && !record.supplementOnly && !hasPaymentInvoiceLink(record) && record.invoiceState === 'pending_invoice');
}

export const pendingPaymentCount = computed(() => paymentStore.rows.filter(needsPaymentEvidence).length);
export const pendingInvoicePaymentCount = computed(() => paymentStore.rows.filter(isPendingInvoicePayment).length);

export function savePayments(rows: PaymentRow[]) {
  persistPaymentRows(STORAGE_KEY, rows);
}
