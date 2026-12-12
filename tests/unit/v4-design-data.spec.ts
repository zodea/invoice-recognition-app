import { beforeEach, describe, expect, it } from 'vitest';
import { installAppStorage, type AppStorage } from '../../src/lib/app-storage.ts';
import { emptySupplier, saveSuppliers, supplierStore } from '../../src/lib/supplier-directory.ts';
import { calendarGrid, parseFlexibleDate } from '../../src/lib/date-input.ts';
import {
  createReimbursementBatch,
  deleteReimbursementBatch,
  reimbursementBatchStore,
  revokeReimbursementBatch,
  saveReimbursementBatches,
} from '../../src/lib/reimbursement-batches.ts';
import { directory, saveDirectory } from '../../src/lib/expense-directory.ts';
import { mergeArchiveEntry, previewArchiveMerge } from '../../src/lib/archive-cascade.ts';
import { invoiceStore } from '../../src/invoiceStore.ts';
import { dailyJournalStore, saveDailyJournal } from '../../src/lib/daily-journal-store.ts';
import { savePayments } from '../../src/lib/payment-store.ts';
import {
  buildLedgerBookComposition,
  buildLedgerMonthlyBars,
  buildLedgerYearCards,
  buildMissingMaterialsList,
  supplierProfileBadge,
} from '../../src/lib/v4-analytics.ts';
import type { InvoiceFact, Ledger } from '../../src/lib/invoice-domain.ts';

function makeMemStorage(): AppStorage {
  const map = new Map<string, string>();
  return {
    getItem: k => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: k => { map.delete(k); },
  };
}

describe('v4 design data foundations', () => {
  beforeEach(() => {
    installAppStorage(makeMemStorage());
    saveReimbursementBatches([]);
    saveDirectory({
      buyers: ['广东瑞航建设工程有限公司'],
      projects: ['合和新城', '合和新城二期'],
      allocations: ['指定工地'],
      people: ['赵东'],
      tags: [],
      purposes: [],
      paymentMethods: ['微信', '银行转账'],
      rules: [],
      aliases: [],
      deletedArchives: [],
      projectMeta: { 合和新城: { status: '在建', defaultBuyer: '广东瑞航建设工程有限公司' } },
      buyerMeta: {},
      peopleMeta: {},
    });
    invoiceStore.ledger = {};
    savePayments([]);
    saveDailyJournal([]);
    saveSuppliers([]);
  });

  it('parses flexible date inputs accurately', () => {
    const ref = new Date(2026, 11, 1);
    expect(parseFlexibleDate('1206', ref)?.iso).toBe('2026-12-06');
    expect(parseFlexibleDate('12.6', ref)?.iso).toBe('2026-12-06');
    expect(parseFlexibleDate('12-6', ref)?.iso).toBe('2026-12-06');
    expect(parseFlexibleDate('2026/12/6', ref)?.iso).toBe('2026-12-06');
    expect(parseFlexibleDate('20261206', ref)?.iso).toBe('2026-12-06');
    expect(parseFlexibleDate('2026-02-30', ref)).toBeNull();
    expect(calendarGrid(2026, 12).length % 7).toBe(0);
  });

  it('creates, revokes, and deletes reimbursement batches', () => {
    const batch = createReimbursementBatch({
      name: '2026年12月工程报销 · 第1批',
      date: '2026-12-11',
      reimburser: '赵东',
      templateId: 'default',
      attachmentPattern: 'YYYY-MM-DD-收款方-金额元',
      recordKeys: ['journal:j1', 'payment:p1'],
      totalAmount: 1200.5,
      buyerGroups: [{ buyer: '广东瑞航建设工程有限公司', sheetName: '瑞航', count: 2, total: 1200.5, voucherSummary: ['转账截图 2'] }],
      splitByReadiness: false,
    });
    expect(reimbursementBatchStore.rows).toHaveLength(1);
    expect(batch.status).toBe('active');

    revokeReimbursementBatch(batch.id);
    expect(reimbursementBatchStore.rows[0]?.status).toBe('revoked');

    deleteReimbursementBatch(batch.id);
    expect(reimbursementBatchStore.rows).toHaveLength(0);
  });

  it('previews and merges archive entries with alias registration and cascade updates', () => {
    invoiceStore.ledger = {
      inv1: { number: '44021180', date: '2026-11-08', seller: '大板东建材', buyer: '广东瑞航建设工程有限公司', project: '合和新城二期', total: 3280 },
    };
    saveDailyJournal([
      { id: 'j1', date: '2026-11-10', seller: '五金店', project: '合和新城二期', total: 120 },
    ]);
    saveSuppliers([
      { ...emptySupplier(), id: 's1', name: '广州市大板东建材有限公司', project: '合和新城二期', aliases: ['大板东'] },
    ]);

    const preview = previewArchiveMerge('projects', '合和新城二期', '合和新城');
    expect(preview.invoices).toBe(1);
    expect(preview.invoiceAmount).toBe(3280);
    expect(preview.journals).toBe(1);
    expect(preview.suppliers).toBe(1);

    const res = mergeArchiveEntry('projects', '合和新城二期', '合和新城', { addAlias: true });
    expect(res.updatedInvoices).toBe(1);
    expect(res.updatedJournals).toBe(1);
    expect(res.updatedSuppliers).toBe(1);
    expect(directory.projects).toEqual(['合和新城']);
    expect(directory.aliases).toContainEqual({ kind: 'projects', name: '合和新城二期', target: '合和新城' });
    expect(invoiceStore.ledger.inv1?.project).toBe('合和新城');
    expect(dailyJournalStore.rows[0]?.project).toBe('合和新城');
    expect(supplierStore.list[0]?.project).toBe('合和新城');
  });

  it('computes v4 analytics charts and missing materials accurately', () => {
    const ledger: Ledger = {
      k1: { number: '1001', date: '2026-11-10', seller: '大板东', buyer: '广东瑞航建设工程有限公司', project: '合和新城', type: '增值税专用发票', total: 1000, tax: 130, amount: 870 },
      k2: { number: '1002', date: '2026-10-05', seller: '滴滴', buyer: '个人', project: '个人', type: '电子发票（普通）', total: 200, tax: 12, amount: 188 },
    };
    const entries = Object.entries(ledger).map(([key, e]) => ({ ...(e as InvoiceFact), key }));
    const monthly = buildLedgerMonthlyBars(entries, ledger, 2026, 'amount');
    expect(monthly.maxMonth?.month).toBe(11);
    expect(monthly.bars[10]?.amount).toBe(1000);

    const comp = buildLedgerBookComposition(entries, directory.buyers);
    expect(comp.totalCount).toBe(2);
    expect(comp.slices[0]?.count).toBe(1);

    const years = buildLedgerYearCards(entries, ledger);
    expect(years[0]?.year).toBe(2026);
    expect(years[0]?.total).toBe(1200);

    const missing = buildMissingMaterialsList(
      ledger,
      [],
      [{ ...emptySupplier(), id: 's1', name: '测试分供方', taxNo: '91440000', bank: '', bankAccount: '' }],
      new Set(),
      directory.buyers,
      name => name,
    );
    expect(missing.some(m => m.category === 'missing_original')).toBe(true);
    expect(missing.some(m => m.category === 'incomplete_supplier')).toBe(true);
    expect(supplierProfileBadge(undefined).label).toBe('不在分供方库');
  });
});
