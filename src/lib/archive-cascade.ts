import { invoiceActions, invoiceStore } from '../invoiceStore.ts';
import { store } from '../store.ts';
import { appStorage, commitChanges, type StoreChange } from './app-storage.ts';
import { bookkeepingPrefs, loadBookkeepingPrefs, saveBookkeepingPrefs } from './bookkeeping.ts';
import { dailyJournalStore, saveDailyJournal } from './daily-journal-store.ts';
import { normalizeEntityName } from './entity-resolver.ts';
import { directory, saveDirectory } from './expense-directory.ts';
import { splitTags } from './expense-options.ts';
import type { DirectoryKind } from './expense-types.ts';
import type { InvoiceFact } from './invoice-domain.ts';
import { saveLedger } from './invoice-ledger-state.ts';
import { paymentStore, savePayments } from './payment-store.ts';
import { removeLinksForLedgerKeys } from './payment-invoice-links.ts';
import type { PaymentRow } from './payment-types.ts';
import { saveSuppliers, supplierStore } from './supplier-directory.ts';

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
  const nextMeta = migrateArchiveMeta(kind, oldValue, newValue);
  changes.push({
    key: 'expenseDirectory.v1',
    write: () => saveDirectory({ ...directory, ...nextMeta, [kind]: names.map(name => name === oldValue ? newValue : name), rules: rules.next, aliases: aliases.next }),
  });
  commitChanges(changes);
  if (updatedInvoices) {
    invoiceStore.ledger = ledger;
    invoiceActions.refreshHistory();
  }
  return { kind, oldValue, newValue, updatedInvoices, updatedPayments, updatedJournals, updatedSuppliers, updatedRules: rules.count, updatedAliases: aliases.count };
}

function migrateArchiveMeta(kind: DirectoryKind, oldValue: string, newValue: string | null) {
  const key = kind === 'projects' ? 'projectMeta' : kind === 'buyers' ? 'buyerMeta' : kind === 'people' ? 'peopleMeta' : null;
  if (!key) return {};
  const map = { ...(directory[key] || {}) };
  const entry = map[oldValue];
  if (!entry) return {};
  delete map[oldValue];
  if (newValue && !map[newValue]) map[newValue] = entry;
  return { [key]: map };
}

export interface ArchiveMergePreview {
  kind: DirectoryKind;
  sourceName: string;
  targetName: string;
  invoices: number;
  invoiceAmount: number;
  payments: number;
  journals: number;
  suppliers: number;
  partitions: number;
  totalRecords: number;
}

export function previewArchiveMerge(kind: DirectoryKind, sourceName: string, targetName: string): ArchiveMergePreview {
  let invoices = 0;
  let invoiceCents = 0;
  const fields = referenceFields[kind];
  const matchesRow = (row: ArchiveFields) => {
    for (const field of fields) if (row[field] === sourceName) return true;
    if (kind === 'tags' && row.tags && splitTags(row.tags).includes(sourceName)) return true;
    if (kind === 'projects' && row.projectAllocations?.some(part => part.project === sourceName)) return true;
    return false;
  };
  for (const entry of Object.values(invoiceStore.ledger)) {
    if (matchesRow(entry)) {
      invoices++;
      invoiceCents += Math.round((Number(entry.total) || 0) * 100);
    }
  }
  const payments = paymentStore.rows.filter(matchesRow).length;
  const journals = dailyJournalStore.rows.filter(matchesRow).length;
  let suppliers = 0;
  let partitions = 0;
  if (kind === 'projects') {
    suppliers = supplierStore.list.filter(s =>
      s.project === sourceName ||
      s.purchases?.some(r => r.site === sourceName) ||
      s.payments?.some(r => r.site === sourceName)
    ).length;
    partitions = store.partitions.filter(p => p.name === sourceName).length;
  }
  return {
    kind,
    sourceName,
    targetName,
    invoices,
    invoiceAmount: invoiceCents / 100,
    payments,
    journals,
    suppliers,
    partitions,
    totalRecords: invoices + payments + journals + suppliers + partitions,
  };
}

export function mergeArchiveEntry(
  kind: DirectoryKind,
  sourceName: string,
  targetName: string,
  options: { addAlias?: boolean } = {}
) {
  sourceName = sourceName.trim();
  targetName = targetName.trim();
  const names = directory[kind];
  if (!names.includes(sourceName)) throw new Error('被合并的档案不存在');
  if (!names.includes(targetName)) throw new Error('目标档案不存在');
  if (sourceName === targetName) throw new Error('不能合并到自身');

  function rewriteFields<T extends ArchiveFields>(row: T): T {
    let next = row;
    for (const field of referenceFields[kind]) {
      if (row[field] === sourceName) next = { ...next, [field]: targetName };
    }
    if (kind === 'tags' && row.tags) {
      const tags = splitTags(row.tags);
      if (tags.includes(sourceName)) next = { ...next, tags: [...new Set(tags.map(tag => tag === sourceName ? targetName : tag))].join('、') };
    }
    if (kind === 'projects' && row.projectAllocations?.some(part => part.project === sourceName)) {
      next = {
        ...next,
        projectAllocations: row.projectAllocations.map(part =>
          part.project === sourceName ? { ...part, project: targetName } : part
        ),
      };
    }
    return next;
  }

  const changes: StoreChange[] = [];
  const previousLedger = invoiceStore.ledger;
  const ledger = { ...previousLedger };
  let updatedInvoices = 0;
  for (const [id, entry] of Object.entries(ledger)) {
    ledger[id] = rewriteFields(entry);
    if (ledger[id] !== entry) updatedInvoices++;
  }
  if (updatedInvoices) changes.push({ key: 'invoiceLedger.v1', write: () => saveLedger(ledger) });

  const { updatedPayments, updatedJournals } = planPaymentChanges(changes, rewriteFields);
  let updatedSuppliers = 0;
  if (kind === 'projects') {
    const previous = supplierStore.list;
    const suppliers = mapChanged(previous, supplier => {
      let next = rewriteFields(supplier);
      for (const field of ['purchases', 'payments'] as const) {
        if (supplier[field]?.some(row => row.site === sourceName)) {
          next = { ...next, [field]: supplier[field].map(row => row.site === sourceName ? { ...row, site: targetName } : row) };
        }
      }
      return next;
    });
    updatedSuppliers = suppliers.count;
    if (updatedSuppliers) changes.push({
      key: 'supplierDb.v1',
      write: () => saveSuppliers(suppliers.next),
      restoreState: () => { supplierStore.list = previous; },
    });

    const prefs = loadBookkeepingPrefs();
    if (prefs.recentProjects.includes(sourceName)) changes.push({
      key: 'bookkeepingPrefs.v1',
      write: () => saveBookkeepingPrefs({
        ...prefs,
        recentProjects: [...new Set(prefs.recentProjects.map(name => name === sourceName ? targetName : name))],
      }),
      restoreState: () => Object.assign(bookkeepingPrefs, prefs),
    });

    const partitions = store.partitions.filter(p => p.name === sourceName);
    if (partitions.length) changes.push({
      key: 'deliveryPartitions.v1',
      write() {
        appStorage.setItem('deliveryPartitions.v1', JSON.stringify(store.partitions.map(p => p.name === sourceName ? { ...p, name: targetName } : p)));
        for (const p of partitions) p.name = targetName;
      },
      restoreState() { for (const p of partitions) p.name = sourceName; },
    });
  }

  const rules = mapChanged(directory.rules, rewriteFields);
  const existingAliases = mapChanged(directory.aliases, alias =>
    alias.kind === kind && alias.target === sourceName ? { ...alias, target: targetName } : alias
  );
  const nextAliases = [...existingAliases.next];
  if (options.addAlias && (kind === 'projects' || kind === 'buyers')) {
    const key = normalizeEntityName(sourceName);
    if (!nextAliases.some(a => a.kind === kind && normalizeEntityName(a.name) === key)) {
      nextAliases.push({ kind, name: sourceName, target: targetName });
    }
  }
  const nextMeta = migrateArchiveMeta(kind, sourceName, null);
  const nextDeleted = [
    ...directory.deletedArchives.filter(r => r.kind !== kind || r.value !== sourceName),
    { kind, value: sourceName, deletedAt: new Date().toISOString() },
  ];

  changes.push({
    key: 'expenseDirectory.v1',
    write: () => saveDirectory({
      ...directory,
      ...nextMeta,
      [kind]: names.filter(name => name !== sourceName),
      rules: rules.next,
      aliases: nextAliases,
      deletedArchives: nextDeleted,
    }),
  });

  commitChanges(changes);
  if (updatedInvoices) {
    invoiceStore.ledger = ledger;
    invoiceActions.refreshHistory();
  }
  return {
    kind,
    sourceName,
    targetName,
    updatedInvoices,
    updatedPayments,
    updatedJournals,
    updatedSuppliers,
    updatedRules: rules.count,
  };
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
  return removeLinksForLedgerKeys(deletedKeys);
}
