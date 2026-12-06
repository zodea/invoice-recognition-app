import { computeBookkeepingSummary } from './bookkeeping.ts';
import { countJournalExpense } from './daily-journal-store.ts';
import { countPaymentExpense } from './payment-store.ts';
import { isExcludedFromEffectiveTotals } from './invoice-red-flush.ts';
import type { Ledger } from './invoice-domain.ts';
import type { PaymentRow } from './payment-types.ts';
import { applyExpenseBasisToInvoiceEntry, effectivePaymentInvoiceLinks, paymentInvoiceLinkStore, type ExpenseBasis, type PaymentInvoiceLink } from './payment-invoice-links.ts';
import { moneyCents } from './invoice-allocation.ts';

export function summarizeDailyJournal(rows: PaymentRow[], month = '') {
  return computeBookkeepingSummary(rows, { month, excludeTransferred: true, excludeLinkedFromUnreimbursed: true });
}

export function summarizePaymentWorkbench(rows: PaymentRow[], month = '') {
  return computeBookkeepingSummary(rows, { month, excludeLinkedFromUnreimbursed: true });
}

export function collectExpenseSummarySources(ledger: Ledger, payments: PaymentRow[], journals: PaymentRow[], basis: ExpenseBasis = 'paid', links = paymentInvoiceLinkStore.rows) {
  const byInvoice = new Map<string, PaymentInvoiceLink[]>();
  const paymentIds = new Set<string>();
  for (const link of effectivePaymentInvoiceLinks(payments, journals, links, ledger)) {
    const group = byInvoice.get(link.ledgerKey);
    if (group) group.push(link);
    else byInvoice.set(link.ledgerKey, [link]);
    paymentIds.add(link.paymentId);
  }
  return [
    ...Object.entries(ledger).filter(([, entry]) => !isExcludedFromEffectiveTotals(entry, ledger).excluded)
      .map(([key, entry]) => {
        const matched = byInvoice.get(key) ?? [];
        const paid = applyExpenseBasisToInvoiceEntry(entry, key, matched, 'paid');
        const declared = matched.filter(link => link.varianceAmount);
        return { kind: 'invoice' as const, key, entry: basis === 'paid' ? paid : entry,
          varianceCents: paid.varianceCents ?? 0,
          declaredCount: declared.length, declaredCents: declared.reduce((sum, link) => sum + moneyCents(link.varianceAmount)!, 0) };
      }),
    ...payments.filter(row => !paymentIds.has(row.id) && countPaymentExpense(row)).map(entry => ({ kind: 'payment' as const, key: entry.id, entry })),
    ...journals.filter(row => !paymentIds.has(row.id) && countJournalExpense(row)).map(entry => ({ kind: 'journal' as const, key: entry.id, entry })),
  ];
}
