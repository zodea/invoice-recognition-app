import { invoiceActions, invoiceStore } from '../invoiceStore.ts';
import { store } from '../store.ts';
import { appStorage } from './app-storage.ts';
import { bookkeepingPrefs, loadBookkeepingPrefs, saveBookkeepingPrefs } from './bookkeeping.ts';
import { dailyJournalStore, saveDailyJournal } from './daily-journal-store.ts';
import { normalizeEntityName } from './entity-resolver.ts';
import { directory, saveDirectory } from './expense-directory.ts';
import { splitTags } from './expense-options.ts';
import type { DirectoryKind } from './expense-types.ts';
import type { InvoiceFact } from './invoice-domain.ts';
import { saveLedger } from './invoice-ledger-state.ts';
import { paymentStore, savePayments } from './payment-store.ts';
import type { PaymentRow } from './payment-types.ts';
import { saveSuppliers, supplierStore } from './supplier-directory.ts';

interface StoreChange {
  key: string;
  write(): void;
  restoreState?(): void;
}

// 各仓库先写存储，再发布响应式状态。失败时按相反顺序恢复原值，包括原本不存在的键。
function commitChanges(changes: StoreChange[]) {
  const written: { change: StoreChange; previous: string | null }[] = [];
  try {
    for (const change of changes) {
      const previous = appStorage.getItem(change.key);
      change.write();
      written.push({ change, previous });
    }
  } catch (error) {
    const errors = [error];
    for (const { change, previous } of written.reverse()) {
      try {
        if (previous === null) appStorage.removeItem(change.key);
        else appStorage.setItem(change.key, previous);
      } catch (rollbackError) { errors.push(rollbackError); }
      change.restoreState?.();
    }
    if (errors.length > 1) throw new AggregateError(errors, '保存和回滚均失败，请检查本地存储并核对备份。');
    throw error;
  }
}

function mapChanged<T>(rows: readonly T[], update: (row: T) => T) {
  let count = 0;
  const next = rows.map(row => {
    const result = update(row);
    if (result !== row) count++;
    return result;
  });
  return { next, count };
}

type ArchiveFields = Pick<InvoiceFact, 'project' | 'projectAllocations' | 'buyer' | 'allocation' |
  'payer' | 'reimburser' | 'expenseOwner' | 'purpose' | 'tags' | 'payment'> & { paymentMethod?: string };

const referenceFields = {
  buyers: ['buyer'], projects: ['project'], people: ['reimburser', 'payer', 'expenseOwner'],
  allocations: ['allocation'], purposes: ['purpose'], tags: [], paymentMethods: ['payment', 'paymentMethod'],
} as const;

export function renameArchiveEntry(kind: DirectoryKind, oldValue: string, newValue: string) {
  newValue = newValue.trim();
  const names = directory[kind];
  if (!names.includes(oldValue)) throw new Error('原档案不存在');
  if (!newValue) throw new Error('请输入新名称');
  if (newValue === oldValue) throw new Error('新名称与原名称相同');
  const key = normalizeEntityName(newValue);
  if (names.some(name => name !== oldValue && normalizeEntityName(name) === key) ||
      ((kind === 'projects' || kind === 'buyers') && directory.aliases.some(alias => normalizeEntityName(alias.name) === key)) ||
      (kind === 'projects' && store.partitions.some(p => p.name !== oldValue && normalizeEntityName(p.name) === key))) {
    throw new Error('目标名称与现有档案或别名重复');
  }

  function renameFields<T extends ArchiveFields>(row: T): T {
    let next = row;
    for (const field of referenceFields[kind]) {
      if (row[field] === oldValue) next = { ...next, [field]: newValue };
    }
    if (kind === 'tags' && row.tags) {
      const tags = splitTags(row.tags);
      if (tags.includes(oldValue)) next = { ...next, tags: [...new Set(tags.map(tag => tag === oldValue ? newValue : tag))].join('、') };
    }
    if (kind === 'projects' && row.projectAllocations?.some(part => part.project === oldValue)) {
      next = { ...next, projectAllocations: row.projectAllocations.map(part =>
        part.project === oldValue ? { ...part, project: newValue } : part) };
    }
    return next;
  }

  const changes: StoreChange[] = [];
  const previousLedger = invoiceStore.ledger;
  const ledger = { ...previousLedger };
  let updatedInvoices = 0;
  for (const [id, entry] of Object.entries(ledger)) {
    ledger[id] = renameFields(entry);
    if (ledger[id] !== entry) updatedInvoices++;
  }
  if (updatedInvoices) changes.push({
    key: 'invoiceLedger.v1', write: () => saveLedger(ledger),
  });
  const { updatedPayments, updatedJournals } = planPaymentChanges(changes, renameFields);
  let updatedSuppliers = 0;
  if (kind === 'projects') {
    const previous = supplierStore.list;
    const suppliers = mapChanged(previous, supplier => {
      let next = renameFields(supplier);
      for (const field of ['purchases', 'payments'] as const) {
        if (supplier[field]?.some(row => row.site === oldValue)) {
          next = { ...next, [field]: supplier[field].map(row => row.site === oldValue ? { ...row, site: newValue } : row) };
        }
      }
      return next;
    });
    updatedSuppliers = suppliers.count;
    if (updatedSuppliers) changes.push({
      key: 'supplierDb.v1', write: () => saveSuppliers(suppliers.next), restoreState: () => { supplierStore.list = previous; },
    });

    const prefs = loadBookkeepingPrefs();
    if (prefs.recentProjects.includes(oldValue)) changes.push({
      key: 'bookkeepingPrefs.v1',
      write: () => saveBookkeepingPrefs({ ...prefs, recentProjects: prefs.recentProjects.map(name => name === oldValue ? newValue : name) }),
      restoreState: () => Object.assign(bookkeepingPrefs, prefs),
    });

    const partitions = store.partitions.filter(p => p.name === oldValue);
    if (partitions.length) changes.push({
      key: 'deliveryPartitions.v1',
      write() {
        appStorage.setItem('deliveryPartitions.v1', JSON.stringify(store.partitions.map(p => p.name === oldValue ? { ...p, name: newValue } : p)));
        for (const p of partitions) p.name = newValue;
      },
      restoreState() { for (const p of partitions) p.name = oldValue; },
    });
  }

  const rules = mapChanged(directory.rules, renameFields);
  const aliases = mapChanged(directory.aliases, alias =>
    alias.kind === kind && alias.target === oldValue ? { ...alias, target: newValue } : alias);
  changes.push({
    key: 'expenseDirectory.v1',
    write: () => saveDirectory({ ...directory, [kind]: names.map(name => name === oldValue ? newValue : name), rules: rules.next, aliases: aliases.next }),
  });
  commitChanges(changes);
  if (updatedInvoices) {
    invoiceStore.ledger = ledger;
    invoiceActions.refreshHistory();
  }
  return { kind, oldValue, newValue, updatedInvoices, updatedPayments, updatedJournals, updatedSuppliers, updatedRules: rules.count, updatedAliases: aliases.count };
}

function planPaymentChanges(changes: StoreChange[], update: (row: PaymentRow) => PaymentRow) {
  const previousPayments = paymentStore.rows;
  const payments = mapChanged(previousPayments, update);
  if (payments.count) changes.push({
    key: 'paymentRecords.v1', write: () => savePayments(payments.next), restoreState: () => { paymentStore.rows = previousPayments; },
  });
  const previousJournals = dailyJournalStore.rows;
  const journals = mapChanged(previousJournals, update);
  if (journals.count) changes.push({
    key: 'dailyJournal.v1', write: () => saveDailyJournal(journals.next), restoreState: () => { dailyJournalStore.rows = previousJournals; },
  });
  return { updatedPayments: payments.count, updatedJournals: journals.count };
}

export function cleanupDeletedLedgerReferences(deletedKeys: readonly string[]) {
  const keys = new Set(deletedKeys);
  const changes: StoreChange[] = [];
  const { updatedPayments, updatedJournals } = planPaymentChanges(changes, row =>
    row.linkedLedgerKey && keys.has(row.linkedLedgerKey) ? { ...row, linkedLedgerKey: '', invoiceState: 'pending_invoice' } : row);
  commitChanges(changes);
  return { unlinkedPayments: updatedPayments, unlinkedJournals: updatedJournals };
}
