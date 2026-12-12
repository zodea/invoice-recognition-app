import type { InvoiceFact, Ledger } from './invoice-domain.ts';
import type { PaymentRow } from './payment-types.ts';
import type { PaymentInvoiceLink } from './payment-invoice-links.ts';
import type { Supplier } from './supplier-types.ts';
import type { ExpenseDirectory } from './expense-types.ts';
import { isExcludedFromEffectiveTotals, invoiceRedCategory } from './invoice-red-flush.ts';
import { deductionStatus } from './invoice-ledger-state.ts';
import { projectExpenseRows } from './invoice-allocation.ts';
import { inferPaymentAccountBook, inferInvoiceAccountBook, invoiceSettlementBadge } from './account-book.ts';
import { invoicePaymentStats, hasPaymentInvoiceLink } from './payment-invoice-links.ts';
import { isCashExemptRecord, isInflowPayment, recordDisplayProject } from './bookkeeping.ts';
import { normalizeEntityName } from './entity-resolver.ts';

function toCents(val: unknown): number {
  const n = Math.round(Number(val) * 100);
  return Number.isSafeInteger(n) ? n : 0;
}

export interface MonthlyMetric {
  month: number; // 1..12
  amount: number;
  count: number;
  tax: number;
  pct: number;
}

export interface DonutSlice {
  label: string;
  color: string;
  count: number;
  amount: number;
  pct: number;
}

export interface RankedBar {
  name: string;
  amount: number;
  count: number;
  widthPct: number;
}

export interface LedgerYearCard {
  year: number;
  isCurrent: boolean;
  total: number;
  count: number;
  tax: number;
  deductionPct: number;
  monthlyBars: number[];
}

export interface LedgerSiteCard {
  project: string;
  status: string;
  buyerShort: string;
  total: number;
  count: number;
  tax: number;
  deductionPct: number;
  missingOriginals: number;
  projectBookPct: number;
  personalBookPct: number;
}

export interface MissingMaterialItem {
  id: string;
  category: 'missing_original' | 'missing_receipt' | 'awaiting_invoice' | 'incomplete_supplier';
  tone: 'er' | 'wn' | 'idle';
  label: string;
  object: string;
  site: string;
  amount: number | null;
  description: string;
  actionLabel: string;
  targetKey: string;
}

export interface PaymentYearCard {
  year: number;
  isCurrent: boolean;
  total: number;
  count: number;
  monthlyBars: number[];
  topSites: { name: string; invoiceCount: number; paidCount: number; pct: number }[];
}

export function buildLedgerMonthlyBars(
  entries: (InvoiceFact & { key: string })[],
  ledger: Ledger,
  year: number,
  metric: 'amount' | 'count' | 'tax' = 'amount',
): { bars: MonthlyMetric[]; maxMonth: MonthlyMetric | null; avgValue: number } {
  const yearPrefix = `${year}-`;
  const buckets = Array.from({ length: 12 }, (_, idx) => ({
    month: idx + 1,
    amountCents: 0,
    count: 0,
    taxCents: 0,
  }));

  for (const entry of entries) {
    if (isExcludedFromEffectiveTotals(entry, ledger).excluded) continue;
    const d = String(entry.date || '');
    if (!d.startsWith(yearPrefix)) continue;
    const m = Number(d.slice(5, 7));
    if (m < 1 || m > 12) continue;
    const b = buckets[m - 1]!;
    b.amountCents += toCents(entry.total);
    b.taxCents += toCents(entry.tax);
    b.count += 1;
  }

  const raw = buckets.map(b => ({
    month: b.month,
    amount: b.amountCents / 100,
    count: b.count,
    tax: b.taxCents / 100,
  }));
  const maxVal = Math.max(1, ...raw.map(r => r[metric]));
  const bars: MonthlyMetric[] = raw.map(r => ({
    ...r,
    pct: r[metric] > 0 ? Math.max(6, Math.round((r[metric] / maxVal) * 100)) : 0,
  }));
  const nonZero = bars.filter(b => b[metric] > 0);
  const maxMonth = nonZero.length ? nonZero.reduce((a, b) => (b[metric] > a[metric] ? b : a)) : null;
  const sum = raw.reduce((s, r) => s + r[metric], 0);
  const avgValue = nonZero.length ? sum / nonZero.length : 0;
  return { bars, maxMonth, avgValue };
}

export function buildLedgerBookComposition(
  entries: (InvoiceFact & { key: string; book?: 'project' | 'personal' })[],
  buyers: readonly string[],
): { totalCount: number; slices: DonutSlice[]; gradient: string } {
  const counts = [
    { label: '工程公账 · 专票', color: '#2563eb', count: 0, cents: 0 },
    { label: '工程公账 · 普票', color: '#60a5fa', count: 0, cents: 0 },
    { label: '个人报销 · 普票', color: '#93c5fd', count: 0, cents: 0 },
    { label: '医疗 / 行程 / 其他', color: '#dbeafe', count: 0, cents: 0 },
  ];

  for (const e of entries) {
    const book = e.book ?? inferInvoiceAccountBook(e, { buyerArchive: [...buyers] });
    const typeStr = `${e.docType || ''} ${e.type || ''} ${e.taxKind || ''}`;
    const isSpecial = /专用|专票/.test(typeStr);
    const isOther = /医疗|行程|其他/.test(typeStr);
    const c = toCents(e.total);
    let idx = 2;
    if (isOther) idx = 3;
    else if (book === 'project' && isSpecial) idx = 0;
    else if (book === 'project') idx = 1;
    else idx = 2;
    counts[idx]!.count += 1;
    counts[idx]!.cents += c;
  }

  const totalCount = entries.length;
  let acc = 0;
  const stops: string[] = [];
  const slices: DonutSlice[] = counts.map(item => {
    const pct = totalCount ? Math.round((item.count / totalCount) * 100) : 0;
    const start = acc;
    acc += totalCount ? (item.count / totalCount) * 100 : 0;
    stops.push(`${item.color} ${start.toFixed(1)}% ${acc.toFixed(1)}%`);
    return { label: item.label, color: item.color, count: item.count, amount: item.cents / 100, pct };
  });

  const gradient = totalCount
    ? `conic-gradient(${stops.join(', ')})`
    : 'conic-gradient(#e2e8f0 0% 100%)';

  return { totalCount, slices, gradient };
}

export function buildLedgerDistributions(
  entries: (InvoiceFact & { key: string })[],
  ledger: Ledger,
  resolveProject: (name: string) => string,
): { sites: RankedBar[]; suppliers: RankedBar[] } {
  const siteMap = new Map<string, { cents: number; count: number }>();
  const supMap = new Map<string, { cents: number; count: number }>();

  for (const e of entries) {
    if (isExcludedFromEffectiveTotals(e, ledger).excluded) continue;
    const parts = projectExpenseRows(e);
    for (const part of parts) {
      const name = part.project ? resolveProject(part.project) : (e.allocation || '未指定工地');
      const cur = siteMap.get(name) || { cents: 0, count: 0 };
      cur.cents += toCents(part.total);
      cur.count += 1;
      siteMap.set(name, cur);
    }
    const seller = (e.seller || '未知销售方').trim();
    const sc = supMap.get(seller) || { cents: 0, count: 0 };
    sc.cents += toCents(e.total);
    sc.count += 1;
    supMap.set(seller, sc);
  }

  const toRanked = (map: Map<string, { cents: number; count: number }>) => {
    const arr = [...map.entries()]
      .map(([name, v]) => ({ name, amount: v.cents / 100, count: v.count }))
      .sort((a, b) => b.amount - a.amount);
    const top = arr[0]?.amount || 1;
    return arr.map(item => ({
      ...item,
      widthPct: Math.max(4, Math.round((item.amount / top) * 100)),
    }));
  };

  return { sites: toRanked(siteMap), suppliers: toRanked(supMap) };
}

export function buildLedgerYearCards(
  entries: (InvoiceFact & { key: string })[],
  ledger: Ledger,
): LedgerYearCard[] {
  const currentYear = new Date().getFullYear();
  const byYear = new Map<number, (InvoiceFact & { key: string })[]>();
  for (const e of entries) {
    const y = Number(String(e.date || '').slice(0, 4));
    if (!Number.isFinite(y) || y < 2000) continue;
    const list = byYear.get(y) || [];
    list.push(e);
    byYear.set(y, list);
  }
  const years = [...byYear.keys()].sort((a, b) => b - a);
  return years.map(year => {
    const list = byYear.get(year)!;
    let totalCents = 0;
    let taxCents = 0;
    let normalCount = 0;
    let deductedCount = 0;
    for (const e of list) {
      if (isExcludedFromEffectiveTotals(e, ledger).excluded) continue;
      totalCents += toCents(e.total);
      taxCents += toCents(e.tax);
      if (invoiceRedCategory(e) === 'normal') {
        normalCount++;
        if (deductionStatus(e) === '已抵税') deductedCount++;
      }
    }
    const { bars } = buildLedgerMonthlyBars(list, ledger, year, 'amount');
    return {
      year,
      isCurrent: year === currentYear,
      total: totalCents / 100,
      count: list.length,
      tax: taxCents / 100,
      deductionPct: normalCount ? Math.round((deductedCount / normalCount) * 100) : 0,
      monthlyBars: bars.map(b => b.pct),
    };
  });
}

export function buildLedgerSiteCards(
  entries: (InvoiceFact & { key: string })[],
  ledger: Ledger,
  directory: ExpenseDirectory,
  attachmentKeys: ReadonlySet<string>,
  resolveProject: (name: string) => string,
  yearFilter = 0,
): LedgerSiteCard[] {
  const map = new Map<string, {
    totalCents: number;
    taxCents: number;
    count: number;
    normalCount: number;
    deductedCount: number;
    missingOriginals: number;
    projectBookCents: number;
    personalBookCents: number;
  }>();

  for (const e of entries) {
    if (yearFilter && Number(String(e.date || '').slice(0, 4)) !== yearFilter) continue;
    if (isExcludedFromEffectiveTotals(e, ledger).excluded) continue;
    const book = inferInvoiceAccountBook(e, { buyerArchive: [...directory.buyers] });
    const parts = projectExpenseRows(e);
    const entryTotal = toCents(e.total) || 1;
    for (const part of parts) {
      const name = part.project ? resolveProject(part.project) : (e.allocation || '未指定工地');
      const cur = map.get(name) || {
        totalCents: 0, taxCents: 0, count: 0, normalCount: 0, deductedCount: 0,
        missingOriginals: 0, projectBookCents: 0, personalBookCents: 0,
      };
      const partCents = toCents(part.total);
      cur.totalCents += partCents;
      cur.taxCents += Math.round((toCents(e.tax) * partCents) / entryTotal);
      cur.count += 1;
      if (invoiceRedCategory(e) === 'normal') {
        cur.normalCount++;
        if (deductionStatus(e) === '已抵税') cur.deductedCount++;
      }
      if (!attachmentKeys.has(e.key)) cur.missingOriginals++;
      if (book === 'project') cur.projectBookCents += Math.abs(partCents);
      else cur.personalBookCents += Math.abs(partCents);
      map.set(name, cur);
    }
  }

  return [...map.entries()]
    .map(([project, v]) => {
      const meta = directory.projectMeta?.[project];
      const buyerName = meta?.defaultBuyer || '';
      const buyerShort = buyerName ? (directory.buyerMeta?.[buyerName]?.shortName || buyerName.slice(0, 4)) : '';
      const sumBook = v.projectBookCents + v.personalBookCents;
      const projectBookPct = sumBook ? Math.round((v.projectBookCents / sumBook) * 100) : 100;
      return {
        project,
        status: meta?.status || '在建',
        buyerShort,
        total: v.totalCents / 100,
        count: v.count,
        tax: v.taxCents / 100,
        deductionPct: v.normalCount ? Math.round((v.deductedCount / v.normalCount) * 100) : 0,
        missingOriginals: v.missingOriginals,
        projectBookPct,
        personalBookPct: 100 - projectBookPct,
      };
    })
    .sort((a, b) => b.total - a.total);
}

export function buildPaymentYearCards(
  ledger: Ledger,
  payments: PaymentRow[],
  links: PaymentInvoiceLink[],
  buyers: readonly string[],
  resolveProject: (name: string) => string,
): PaymentYearCard[] {
  const currentYear = new Date().getFullYear();
  const byYear = new Map<number, { key: string; entry: InvoiceFact }[]>();
  for (const [key, entry] of Object.entries(ledger)) {
    if (inferInvoiceAccountBook(entry, { buyerArchive: [...buyers] }) !== 'project') continue;
    if (isExcludedFromEffectiveTotals(entry, ledger).excluded) continue;
    const y = Number(String(entry.date || '').slice(0, 4));
    if (!Number.isFinite(y) || y < 2000) continue;
    const list = byYear.get(y) || [];
    list.push({ key, entry });
    byYear.set(y, list);
  }
  const years = [...byYear.keys()].sort((a, b) => b - a);
  return years.map(year => {
    const items = byYear.get(year)!;
    let totalCents = 0;
    const monthBuckets = Array.from({ length: 12 }, () => 0);
    const siteMap = new Map<string, { invoiceCount: number; paidCount: number }>();

    for (const { key, entry } of items) {
      const c = toCents(entry.total);
      totalCents += c;
      const m = Number(String(entry.date || '').slice(5, 7));
      if (m >= 1 && m <= 12) monthBuckets[m - 1]! += c;

      const stats = invoicePaymentStats(key, entry, links, payments, []);
      const badge = invoiceSettlementBadge(entry, stats, 'project');
      const isPaid = badge.label === '已支付';
      const siteName = resolveProject(projectExpenseRows(entry)[0]?.project || '') || '未指定工地';
      const cur = siteMap.get(siteName) || { invoiceCount: 0, paidCount: 0 };
      cur.invoiceCount += 1;
      if (isPaid) cur.paidCount += 1;
      siteMap.set(siteName, cur);
    }

    const maxMonth = Math.max(1, ...monthBuckets);
    const topSites = [...siteMap.entries()]
      .map(([name, v]) => ({
        name,
        invoiceCount: v.invoiceCount,
        paidCount: v.paidCount,
        pct: v.invoiceCount ? Math.round((v.paidCount / v.invoiceCount) * 100) : 0,
      }))
      .sort((a, b) => b.invoiceCount - a.invoiceCount)
      .slice(0, 4);

    return {
      year,
      isCurrent: year === currentYear,
      total: totalCents / 100,
      count: items.length,
      monthlyBars: monthBuckets.map(v => (v > 0 ? Math.max(8, Math.round((v / maxMonth) * 100)) : 0)),
      topSites,
    };
  });
}

export function buildMissingMaterialsList(
  ledger: Ledger,
  payments: PaymentRow[],
  suppliers: readonly Supplier[],
  attachmentKeys: ReadonlySet<string>,
  buyers: readonly string[],
  resolveProject: (name: string) => string,
): MissingMaterialItem[] {
  const items: MissingMaterialItem[] = [];

  // 1. 缺发票原件（工程公账）
  for (const [key, entry] of Object.entries(ledger)) {
    if (inferInvoiceAccountBook(entry, { buyerArchive: [...buyers] }) !== 'project') continue;
    if (isExcludedFromEffectiveTotals(entry, ledger).excluded) continue;
    if (!attachmentKeys.has(key)) {
      const site = resolveProject(projectExpenseRows(entry)[0]?.project || '') || '未指定工地';
      items.push({
        id: 'orig:' + key,
        category: 'missing_original',
        tone: 'er',
        label: '缺发票原件',
        object: `发票 ${entry.number || key} · ${entry.seller || '未知销售方'}`,
        site,
        amount: Number(entry.total) || 0,
        description: '台账有记录，未关联 PDF / 图片原件',
        actionLabel: '关联原件',
        targetKey: key,
      });
    }
  }

  // 2. 缺付款回单 / 3. 付款待收票
  for (const row of payments) {
    if (isInflowPayment(row) || row.transferredPaymentId || row.duplicateOf || row.supplementOnly || row.recordType === '合计') continue;
    const book = inferPaymentAccountBook(row, { hasInvoiceLinks: hasPaymentInvoiceLink(row), buyerArchive: [...buyers] });
    if (book !== 'project') continue;
    const site = resolveProject(recordDisplayProject(row)) || '未指定工地';
    const hasEvidence = isCashExemptRecord(row) || Boolean(row.evidenceConfirmed || row.evidenceHash || row.evidenceName);
    if (!hasEvidence) {
      items.push({
        id: 'rcpt:' + row.id,
        category: 'missing_receipt',
        tone: 'wn',
        label: '缺付款回单',
        object: `付款 ${row.date || ''} · ${row.payer || row.seller || ''}`,
        site,
        amount: Number(row.total) || 0,
        description: '已登记付款但未上传银行回单或转账截图',
        actionLabel: '补传回单',
        targetKey: row.id,
      });
    }
    if (row.invoiceState === 'pending' || (!hasPaymentInvoiceLink(row) && !row.linkedLedgerKey)) {
      items.push({
        id: 'inv:' + row.id,
        category: 'awaiting_invoice',
        tone: 'wn',
        label: '付款待收票',
        object: `付款 ${row.date || ''} · ${row.seller || row.payer || ''}`,
        site,
        amount: Number(row.total) || 0,
        description: '付款已登记，未关联对应进项发票',
        actionLabel: '去关联发票',
        targetKey: row.id,
      });
    }
  }

  // 4. 分供方资料不全
  for (const sup of suppliers) {
    const missingFields: string[] = [];
    if (!sup.bank?.trim()) missingFields.push('开户行');
    if (!sup.bankAccount?.trim()) missingFields.push('银行账号');
    if (!sup.taxNo?.trim()) missingFields.push('税号');
    if (missingFields.length) {
      items.push({
        id: 'sup:' + sup.id,
        category: 'incomplete_supplier',
        tone: 'idle',
        label: '分供方资料不全',
        object: sup.name,
        site: sup.project || '—',
        amount: null,
        description: `缺${missingFields.join('、')}`,
        actionLabel: '完善档案',
        targetKey: sup.id,
      });
    }
  }

  return items;
}

export function supplierProfileBadge(supplier: Supplier | undefined): { tone: 'o' | 'w' | 'n'; label: string } {
  if (!supplier) return { tone: 'n', label: '不在分供方库' };
  if (!supplier.bank?.trim() || !supplier.bankAccount?.trim()) return { tone: 'w', label: '缺开户行' };
  if (!supplier.taxNo?.trim()) return { tone: 'w', label: '缺税号' };
  return { tone: 'o', label: '资料齐全' };
}

export function findSupplierByName(suppliers: readonly Supplier[], name: string): Supplier | undefined {
  const key = normalizeEntityName(name);
  if (!key) return undefined;
  return suppliers.find(s =>
    [s.name, s.shortName, s.invoiceName, ...(s.aliases || [])]
      .some(n => normalizeEntityName(n) === key)
  );
}
