import { computed, reactive } from 'vue';
import { appStorage, commitChanges, takeStoredJson, type StoreChange } from './app-storage.ts';
import { isMultiProject, moneyCents, projectExpenseRows } from './invoice-allocation.ts';
import type { InvoiceFact, Ledger } from './invoice-domain.ts';
import { loadLedger } from './invoice-ledger-state.ts';
import type { PaymentRow } from './payment-types.ts';

export const PAYMENT_INVOICE_LINKS_KEY = 'paymentInvoiceLinks.v1';
export const VARIANCE_REASONS = ['未红冲扣款', '质量/结算调价', '质保金暂扣', '分期未结清', '多票合并抵扣', '其他'] as const;
export type VarianceReason = (typeof VARIANCE_REASONS)[number];
export type ExpenseBasis = 'paid' | 'invoice';
export interface PaymentInvoiceLink {
  id: string;
  paymentId: string;
  ledgerKey: string;
  allocatedAmount: number;
  varianceAmount?: number;
  varianceReason?: VarianceReason | '';
  note?: string;
  createdAt: string;
}
type Allocation = Pick<PaymentInvoiceLink, 'allocatedAmount' | 'varianceAmount' | 'varianceReason' | 'note'>;
type LinkInput = Allocation & Pick<PaymentInvoiceLink, 'paymentId' | 'ledgerKey'>;
type PaymentStoreKey = 'paymentRecords.v1' | 'dailyJournal.v1';
const owners = new Map<PaymentStoreKey, { rows: PaymentRow[] }>();
const pairId = (paymentId: string, ledgerKey: string) => JSON.stringify([paymentId, ledgerKey]);

// 旧台账可能保存带尾零的文本金额。新录入的核销金额另外进行两位小数校验。
function sourceCents(value: unknown) {
  const cents = Math.round(Number(value) * 100);
  return Number.isSafeInteger(cents) ? cents : 0;
}

function validateLinks(rows: PaymentInvoiceLink[]) {
  if (!Array.isArray(rows)) throw Error('核销关联数据格式异常');
  const pairs = new Set<string>(), ids = new Set<string>();
  for (const row of rows) {
    if (!row || ![row.id, row.paymentId, row.ledgerKey].every(value => typeof value === 'string' && value.trim()))
      throw Error('缺少付款或发票关联标识');
    const pair = pairId(row.paymentId, row.ledgerKey);
    if (ids.has(row.id) || pairs.has(pair)) throw Error('同一付款与发票不能重复关联');
    ids.add(row.id);
    pairs.add(pair);
    if (typeof row.allocatedAmount !== 'number' || moneyCents(row.allocatedAmount) === null ||
        (row.varianceAmount !== undefined && (typeof row.varianceAmount !== 'number' || moneyCents(row.varianceAmount) === null)))
      throw Error('核销金额和差额须为有效金额，最多两位小数');
    if (row.varianceReason && !VARIANCE_REASONS.includes(row.varianceReason)) throw Error('请选择有效的差额原因');
    if (typeof row.createdAt !== 'string' || (row.note !== undefined && typeof row.note !== 'string')) throw Error('核销记录的日期或备注格式异常');
  }
}

export function loadPaymentInvoiceLinks(): PaymentInvoiceLink[] {
  const rows: PaymentInvoiceLink[] = takeStoredJson<PaymentInvoiceLink[]>(PAYMENT_INVOICE_LINKS_KEY) ?? [];
  validateLinks(rows);
  return rows;
}
export const paymentInvoiceLinkStore = reactive({ rows: loadPaymentInvoiceLinks() });
export const linksByPaymentId = computed(() => {
  const map = new Map<string, PaymentInvoiceLink[]>();
  for (const link of paymentInvoiceLinkStore.rows) {
    const group = map.get(link.paymentId);
    if (group) group.push(link);
    else map.set(link.paymentId, [link]);
  }
  return map;
});
export function hasPaymentInvoiceLink(row: Partial<PaymentRow>) {
  return Boolean(row.linkedLedgerKey || (row.id && linksByPaymentId.value.has(row.id)));
}

function legacyLink(row: PaymentRow, entry?: InvoiceFact): PaymentInvoiceLink {
  const ledgerKey = row.linkedLedgerKey!;
  const paid = sourceCents(row.total), face = sourceCents(entry?.total);
  return {
    id: pairId(row.id, ledgerKey), paymentId: row.id, ledgerKey, allocatedAmount: paid / 100,
    varianceAmount: paid && face ? (paid - face) / 100 : 0, createdAt: row.date || '',
  };
}
export function effectiveLinksForPayment(paymentId: string, row: PaymentRow, links: PaymentInvoiceLink[], ledger: Ledger = {}) {
  const stored = links === paymentInvoiceLinkStore.rows
    ? (linksByPaymentId.value.get(paymentId) ?? [])
    : links.filter(link => link.paymentId === paymentId);
  return stored.length || !row.linkedLedgerKey || row.supplementOnly || row.transferredPaymentId
    ? stored : [legacyLink(row, ledger[row.linkedLedgerKey])];
}

// A transferred journal is a reference to its payment. An attachment-only record has no cash allocation.
export function effectivePaymentInvoiceLinks(payments: PaymentRow[], journals: PaymentRow[], links: PaymentInvoiceLink[], ledger: Ledger = {}) {
  const seen = new Set(links.map(link => link.paymentId));
  const result = [...links];
  for (const row of [...payments, ...journals]) {
    if (!row.linkedLedgerKey || row.transferredPaymentId || row.supplementOnly || seen.has(row.id)) continue;
    result.push(legacyLink(row, ledger[row.linkedLedgerKey]));
    seen.add(row.id);
  }
  return result;
}
export function effectiveLinksForInvoice(key: string, payments: PaymentRow[], journals: PaymentRow[], links: PaymentInvoiceLink[], entry?: InvoiceFact) {
  return effectivePaymentInvoiceLinks(payments, journals, links, entry ? { [key]: entry } : {}).filter(link => link.ledgerKey === key);
}

function rowsChange<T>(key: string, store: { rows: T[] }, next: T[]): StoreChange {
  const previous = store.rows;
  return {
    key, write() { appStorage.setItem(key, JSON.stringify(next)); store.rows = next; },
    restoreState() { store.rows = previous; },
  };
}

function commitLinks(next: PaymentInvoiceLink[], affected: Set<string>,
  { unlinkedState = 'pending_invoice', deletedKeys, persist = false }: { unlinkedState?: string; deletedKeys?: Set<string>; persist?: boolean } = {}) {
  validateLinks(next);
  const changes: StoreChange[] = [];
  const previous = paymentInvoiceLinkStore.rows;
  if (persist || next.length !== previous.length || next.some((link, index) => link !== previous[index]))
    changes.push(rowsChange(PAYMENT_INVOICE_LINKS_KEY, paymentInvoiceLinkStore, next));
  const first = new Map<string, string>();
  for (const link of next) if (!first.has(link.paymentId)) first.set(link.paymentId, link.ledgerKey);
  const counts = { unlinkedPayments: 0, unlinkedJournals: 0 };
  for (const [key, store] of owners) {
    let changed = false;
    const rows = store.rows.map(row => {
      const scalarDeleted = row.linkedLedgerKey && deletedKeys?.has(row.linkedLedgerKey);
      if ((!affected.has(row.id) || row.supplementOnly) && !scalarDeleted) return row;
      if (deletedKeys) counts[key === 'paymentRecords.v1' ? 'unlinkedPayments' : 'unlinkedJournals']++;
      const linkedLedgerKey = row.supplementOnly ? '' : first.get(row.id) || '';
      const invoiceState = linkedLedgerKey ? 'linked_invoice' : unlinkedState;
      if (row.linkedLedgerKey === linkedLedgerKey && row.invoiceState === invoiceState) return row;
      changed = true;
      return { ...row, linkedLedgerKey, invoiceState };
    });
    if (changed) changes.push(rowsChange(key, store, rows));
  }
  commitChanges(changes);
  return counts;
}
export function savePaymentInvoiceLinks(rows: PaymentInvoiceLink[]) {
  commitLinks(rows, new Set([...paymentInvoiceLinkStore.rows, ...rows].map(link => link.paymentId)), { persist: true });
}
export function migrateLegacyLinkedPayments(payments: PaymentRow[], journals: PaymentRow[], ledger: Ledger) {
  const previous = paymentInvoiceLinkStore.rows;
  const next = effectivePaymentInvoiceLinks(payments, journals, previous, ledger);
  const createdAt = new Date().toISOString();
  for (const link of next.slice(previous.length)) link.createdAt = createdAt;
  commitLinks(next, new Set(next.map(link => link.paymentId)));
  return next.length - previous.length;
}

export function registerPaymentRows(key: PaymentStoreKey, store: { rows: PaymentRow[] }) {
  owners.set(key, store);
  const byPayment = linksByPaymentId.value;
  let hasLegacyUnmigrated = false;
  let hasScalarMismatch = false;
  for (const row of store.rows) {
    if (row.supplementOnly || row.transferredPaymentId) continue;
    const existing = byPayment.get(row.id);
    if (existing?.length) {
      if (row.linkedLedgerKey !== existing[0]!.ledgerKey || row.invoiceState !== 'linked_invoice') {
        hasScalarMismatch = true;
      }
    } else if (row.linkedLedgerKey) {
      hasLegacyUnmigrated = true;
      break;
    }
  }
  if (hasLegacyUnmigrated) {
    migrateLegacyLinkedPayments(store.rows, [], loadLedger());
  } else if (hasScalarMismatch) {
    commitLinks(paymentInvoiceLinkStore.rows, new Set(byPayment.keys()));
  }
}
// Remove orphan allocations in the same transaction as deleting their payment or journal.
export function persistPaymentRows(key: PaymentStoreKey, rows: PaymentRow[]) {
  const store = owners.get(key)!;
  const previous = paymentInvoiceLinkStore.rows;
  if (!previous.length) {
    commitChanges([rowsChange(key, store, rows)]);
    return;
  }
  const active = (row: PaymentRow) => !row.transferredPaymentId && !row.supplementOnly;
  const surviving = new Set(rows.filter(active).map(row => row.id));
  for (const [otherKey, other] of owners) {
    if (key !== otherKey) for (const row of other.rows) if (active(row)) surviving.add(row.id);
  }
  const removed = new Set(store.rows.filter(row => active(row) && !surviving.has(row.id)).map(row => row.id));
  const next = previous.filter(link => !removed.has(link.paymentId));
  const first = new Map<string, string>();
  const allocated = new Map<string, number>();
  for (const link of next) {
    if (!first.has(link.paymentId)) first.set(link.paymentId, link.ledgerKey);
    allocated.set(link.paymentId, (allocated.get(link.paymentId) ?? 0) + moneyCents(link.allocatedAmount)!);
  }
  const previousTotals = new Map(store.rows.map(row => [row.id, row.total]));
  const synced = rows.map(row => {
    const ledgerKey = first.get(row.id);
    if (!ledgerKey || !active(row)) return row;
    if (row.total !== previousTotals.get(row.id)) checkPaymentBudget(row, allocated.get(row.id)!);
    if (row.linkedLedgerKey === ledgerKey && row.invoiceState === 'linked_invoice') return row;
    return { ...row, linkedLedgerKey: ledgerKey, invoiceState: 'linked_invoice' };
  });
  const changes = [rowsChange(key, store, synced)];
  if (next.length !== previous.length) changes.push(rowsChange(PAYMENT_INVOICE_LINKS_KEY, paymentInvoiceLinkStore, next));
  commitChanges(changes);
}

function currentLinks(paymentId?: string, linkId?: string) {
  const stored = paymentInvoiceLinkStore.rows;
  if (stored.some(link => link.paymentId === paymentId || link.id === linkId)) return [...stored];
  for (const store of owners.values()) {
    const row = store.rows.find(row => row.linkedLedgerKey && !row.transferredPaymentId && !row.supplementOnly &&
      (row.id === paymentId || pairId(row.id, row.linkedLedgerKey) === linkId));
    if (row?.linkedLedgerKey) return [...stored, { ...legacyLink(row, loadLedger()[row.linkedLedgerKey]), createdAt: new Date().toISOString() }];
  }
  return [...stored];
}
function createLink(input: LinkInput): PaymentInvoiceLink {
  return { ...input, id: pairId(input.paymentId, input.ledgerKey), createdAt: new Date().toISOString() };
}
function checkPaymentBudget(payment: PaymentRow, allocated: number) {
  const total = sourceCents(payment.total);
  if (total < 0 ? allocated < total : allocated > total)
    throw Error('核销实付合计超过付款总额，请先调整分配金额');
}
function commitAllocation(paymentId: string, rows: PaymentInvoiceLink[], unlinkedState?: string) {
  const allocated = sumCents(rows.filter(link => link.paymentId === paymentId), 'allocatedAmount');
  for (const store of owners.values()) {
    const payment = store.rows.find(row => row.id === paymentId && !row.transferredPaymentId && !row.supplementOnly);
    if (payment) checkPaymentBudget(payment, allocated);
  }
  commitLinks(rows, new Set([paymentId]), { unlinkedState });
}
export function addPaymentInvoiceLink(input: LinkInput) {
  const link = createLink(input);
  commitAllocation(input.paymentId, [...currentLinks(input.paymentId), link]);
  return link;
}
export function updatePaymentInvoiceLink(id: string, patch: Partial<Allocation>) {
  const rows = currentLinks(undefined, id);
  const index = rows.findIndex(link => link.id === id);
  if (index < 0) throw Error('核销关联已被解除');
  const link = { ...rows[index]!, ...patch };
  rows[index] = link;
  commitAllocation(link.paymentId, rows);
  return link;
}
export function upsertPaymentInvoiceLink(input: LinkInput) {
  const existing = currentLinks(input.paymentId).find(link => link.paymentId === input.paymentId && link.ledgerKey === input.ledgerKey);
  return existing ? updatePaymentInvoiceLink(existing.id, input) : addPaymentInvoiceLink(input);
}
export function removePaymentInvoiceLink(id: string) {
  const rows = currentLinks(undefined, id), previous = rows.find(link => link.id === id);
  if (previous) commitLinks(rows.filter(link => link.id !== id), new Set([previous.paymentId]));
}
export function replaceLinksForPayment(paymentId: string, allocations: (Allocation & { ledgerKey: string })[], unlinkedState = 'pending_invoice') {
  const rows = currentLinks(paymentId);
  const existing = new Map(rows.filter(link => link.paymentId === paymentId).map(link => [link.ledgerKey, link]));
  const next = allocations.map(input => ({ ...(existing.get(input.ledgerKey) ?? createLink({ ...input, paymentId })), ...input }));
  commitAllocation(paymentId, [...rows.filter(link => link.paymentId !== paymentId), ...next], unlinkedState);
  return next;
}
export function removeLinksForPaymentIds(ids: readonly string[]) {
  const removed = new Set(ids);
  commitLinks(paymentInvoiceLinkStore.rows.filter(link => !removed.has(link.paymentId)), removed);
}
export function removeLinksForLedgerKeys(keys: readonly string[]) {
  const deleted = new Set(keys), rows = paymentInvoiceLinkStore.rows;
  const affected = new Set(rows.filter(link => deleted.has(link.ledgerKey)).map(link => link.paymentId));
  return commitLinks(rows.filter(link => !deleted.has(link.ledgerKey)), affected, { deletedKeys: deleted });
}

function sumCents(links: PaymentInvoiceLink[], field: 'allocatedAmount' | 'varianceAmount') {
  return links.reduce((sum, link) => sum + (moneyCents(link[field]) ?? 0), 0);
}
export function paymentReconciliationStats(payment: PaymentRow, links: PaymentInvoiceLink[], ledger: Ledger) {
  const matched = effectiveLinksForPayment(payment.id, payment, links, ledger);
  const paid = sourceCents(payment.total), allocated = sumCents(matched, 'allocatedAmount');
  return { paymentTotal: paid / 100, allocatedTotal: allocated / 100, remainingPayment: (paid - allocated) / 100,
    linkedInvoicesCount: matched.length, totalVariance: sumCents(matched, 'varianceAmount') / 100,
    settlementStatus: !matched.length ? 'unlinked' : allocated === paid ? 'settled' : Math.abs(allocated) < Math.abs(paid) ? 'partial' : 'overallocated' };
}
export function invoicePaymentStats(key: string, entry: InvoiceFact, links: PaymentInvoiceLink[], payments: PaymentRow[], journals: PaymentRow[]) {
  const matched = effectiveLinksForInvoice(key, payments, journals, links, entry);
  const byId = new Map([...journals.filter(row => !row.transferredPaymentId), ...payments].map(row => [row.id, row]));
  const face = sourceCents(entry.total), allocated = sumCents(matched, 'allocatedAmount');
  return { invoiceTotal: face / 100, paidAllocatedTotal: allocated / 100, totalVariance: sumCents(matched, 'varianceAmount') / 100,
    unpaidBalance: (face - allocated) / 100, settlementStatus: !matched.length ? 'unlinked' : face === allocated ? 'settled' : Math.abs(face) > Math.abs(allocated) ? 'partial' : 'overpaid',
    links: matched.map(link => ({ ...link, payment: byId.get(link.paymentId) })) };
}

export function applyExpenseBasisToInvoiceEntry(entry: InvoiceFact, key: string, links: PaymentInvoiceLink[], basis: ExpenseBasis): InvoiceFact & { varianceCents?: number } {
  if (basis === 'invoice') return entry;
  const matched = links.filter(link => link.ledgerKey === key);
  if (!matched.length) return entry;
  const paid = sumCents(matched, 'allocatedAmount'), face = sourceCents(entry.total);
  if (paid === face) return entry;
  const adjusted = { ...entry, total: paid / 100, varianceCents: paid - face };
  if (isMultiProject(entry)) {
    // Round cumulative shares so the final cent goes to exactly one site. The implicit remainder stays 待分配.
    let cumulative = 0, assigned = 0;
    adjusted.projectAllocations = projectExpenseRows(entry).filter(part => part.project !== '待分配').flatMap(part => {
      cumulative += moneyCents(part.total) ?? 0;
      const target = face ? Math.round(cumulative / face * paid) : 0;
      const cents = target - assigned;
      assigned = target;
      return cents ? [{ ...part, total: cents / 100 }] : [];
    });
  }
  return adjusted;
}
