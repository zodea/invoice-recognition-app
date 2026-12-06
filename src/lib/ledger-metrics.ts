import { computeBookkeepingSummary } from './bookkeeping.ts';
import { countJournalExpense } from './daily-journal-store.ts';
import { countPaymentExpense } from './payment-store.ts';
import { isExcludedFromEffectiveTotals } from './invoice-red-flush.ts';
import type { Ledger } from './invoice-domain.ts';
import type { PaymentRow } from './payment-types.ts';

export function summarizeDailyJournal(rows: PaymentRow[], month = '') {
  return computeBookkeepingSummary(rows, { month, excludeTransferred: true, excludeLinkedFromUnreimbursed: true });
}

export function summarizePaymentWorkbench(rows: PaymentRow[], month = '') {
  return computeBookkeepingSummary(rows, { month, excludeLinkedFromUnreimbursed: true });
}

export function collectExpenseSummarySources(ledger: Ledger, payments: PaymentRow[], journals: PaymentRow[]) {
  return [
    ...Object.entries(ledger).filter(([, entry]) => !isExcludedFromEffectiveTotals(entry, ledger).excluded)
      .map(([key, entry]) => ({ kind: 'invoice' as const, key, entry })),
    ...payments.filter(countPaymentExpense).map(entry => ({ kind: 'payment' as const, key: entry.id, entry })),
    ...journals.filter(countJournalExpense).map(entry => ({ kind: 'journal' as const, key: entry.id, entry })),
  ];
}
