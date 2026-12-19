import { reactive } from 'vue';
import type { PaymentRow, PaymentLine, PaymentCandidate } from './payment-types.ts'
import type { InvoiceFields, SupplierIdentity, InputAmount } from '../types/domain.ts'

interface Preferences {recentProjects:string[]; lastPayer:string; lastPaymentMethod:string; sidebarCollapsed:boolean}
interface Draft extends Partial<PaymentRow> {kind:string; amount?:InputAmount; evidenceCount?:number}
interface EvidenceChoice {index:number;kind:string;omit?:number[];reason?:string}
interface ReviewItem {record:PaymentRow; existing?:unknown; canImport?:boolean; blocked?:boolean; duplicate?:boolean}
interface EvidenceOptions {record:PaymentRow;candidates?:{file:File|PaymentCandidate;hint?:string}[];choices?:EvidenceChoice[];allFiles?:PaymentCandidate[];claimedByIndex?:Map<number,string>;savedHashes?:Set<string>;showUnassigned?:boolean}
interface FilterOptions {
  month?: string; filter?: string; reimbursementFilter?: string; projectFilter?: string; query?: string;
  resolveProject?: (name: string) => string;
  excludeLinkedFromUnreimbursed?: boolean;
}
import { appStorage, takeStoredJson } from './app-storage.ts';
import { hasPaymentInvoiceLink, linksByPaymentId, paymentInvoiceLinkStore, paymentReconciliationStats, replaceLinksForPayment, type PaymentInvoiceLink } from './payment-invoice-links.ts';
import type { Ledger } from './invoice-domain.ts';
import { countPaymentExpense, isInflowPayment, isPendingInvoicePayment, needsPaymentEvidence } from './payment-store.ts';
import { reconcileEvidenceTransactions } from './payment-transactions.ts';
import { matchSupplierExact, normalizeCompanyName } from './supplier-directory.ts';

const PREFS_KEY = 'bookkeepingPrefs.v1';

export const INFLOW_KINDS = ['备用金拨入', '报销回款', '商家退款'];
export const PERSONAL_PROJECT_LABEL = '赵东个人费用';

export function loadBookkeepingPrefs():Preferences {
  try {
    const parsed = takeStoredJson<Record<string, unknown>>(PREFS_KEY);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return {
        recentProjects: Array.isArray(parsed.recentProjects) ? parsed.recentProjects.filter(Boolean).slice(0, 2) : [],
        lastPayer: typeof parsed.lastPayer === 'string' ? parsed.lastPayer : '',
        lastPaymentMethod: typeof parsed.lastPaymentMethod === 'string' ? parsed.lastPaymentMethod : '微信',
        sidebarCollapsed: Boolean(parsed.sidebarCollapsed),
      };
    }
  } catch { /* ignore invalid cache */ }
  return { recentProjects: [], lastPayer: '', lastPaymentMethod: '微信', sidebarCollapsed: false };
}

export const bookkeepingPrefs = reactive(loadBookkeepingPrefs());

export function saveBookkeepingPrefs(next:Partial<Preferences>) {
  const clean = {
    recentProjects: Array.isArray(next.recentProjects) ? [...new Set(next.recentProjects.filter(Boolean))].slice(0, 2) : [],
    lastPayer: String(next.lastPayer || '').trim(),
    lastPaymentMethod: String(next.lastPaymentMethod || '微信').trim(),
    sidebarCollapsed: Boolean(next.sidebarCollapsed),
  };
  appStorage.setItem(PREFS_KEY, JSON.stringify(clean));
  Object.assign(bookkeepingPrefs, clean);
  return clean;
}

export function toCents(value:unknown) {
  const num = Number(value);
  return Number.isFinite(num) ? Math.round(num * 100) : 0;
}

export function isCashExemptRecord(record:PaymentRow) {
  return Boolean(record && (record.cashWithoutEvidence || record.recordType === '现金无凭证'));
}

export function effectivePaymentMethod(record:PaymentRow) {
  if (!record) return '微信';
  if (record.paymentMethod) return record.paymentMethod;
  if (isCashExemptRecord(record)) return '现金';
  return '';
}

export function calcLineSubtotal(line:PaymentLine = {}) {
  const qtyText = String(line.quantity ?? '').trim();
  const priceText = String(line.unitPrice ?? '').trim();
  if (qtyText !== '' && priceText !== '') {
    const qty = Number(qtyText);
    const price = Number(priceText);
    if (Number.isFinite(qty) && Number.isFinite(price)) {
      return Math.round(qty * price * 100) / 100;
    }
  }
  const explicit = String(line.lineAmount ?? '').trim();
  if (explicit !== '' && Number.isFinite(Number(explicit))) {
    return Math.round(Number(explicit) * 100) / 100;
  }
  return 0;
}

export function calcDraftLinesTotal(lines:PaymentLine[] = []) {
  const cents = (lines || []).reduce((sum, line) => sum + toCents(calcLineSubtotal(line)), 0);
  return cents / 100;
}

export function entryCategoryOf(record:PaymentRow) {
  if (!record) return 'site_expense';
  if (isInflowPayment(record)) return 'inflow';
  if (
    record.entryCategory === 'personal_expense' ||
    record.allocation === '个人报账' ||
    record.project === PERSONAL_PROJECT_LABEL ||
    record.project === '个人日常'
  ) {
    return 'personal_expense';
  }
  return 'site_expense';
}

export function invoiceStateOf(record:PaymentRow) {
  if (!record || isInflowPayment(record)) return 'none';
  if (hasPaymentInvoiceLink(record) || record.invoiceState === 'linked_invoice') return 'linked_invoice';
  if (record.invoiceState === 'pending_invoice') return 'pending_invoice';
  return 'none';
}

export function recordDisplayProject(record:PaymentRow) {
  const category = entryCategoryOf(record);
  if (category === 'personal_expense') return record.project || PERSONAL_PROJECT_LABEL;
  if (category === 'inflow') return record.project || record.inflowKind || '备用金/回款';
  return record.project || record.allocation || '未指定工地';
}

export function formatPayerMethod(payer = '', method = '', record:PaymentRow | null = null) {
  const resolvedMethod = method || (record ? effectivePaymentMethod(record) : '');
  const cleanPayer = String(payer || '').trim().replace(/（/g, '(').replace(/）/g, ')');
  const cleanMethod = String(resolvedMethod || '').trim();
  if (cleanPayer && cleanMethod) {
    if (cleanPayer.includes(cleanMethod)) return cleanPayer;
    return `${cleanPayer} · ${cleanMethod}`;
  }
  return cleanPayer || cleanMethod || '未填付款人';
}

export function formatLinesSummary(lines:PaymentLine[] = [], fallbackPurpose = '') {
  const valid = (lines || []).filter(l => l && String(l.purpose || '').trim());
  if (!valid.length) return String(fallbackPurpose || '').trim() || '日常费用明细';
  const first = valid[0]!;
  const name = String(first.purpose).trim();
  const hasQtyPrice = String(first.quantity ?? '').trim() !== '' && String(first.unitPrice ?? '').trim() !== '';
  const spec = hasQtyPrice ? ` ${first.quantity}${first.unit || ''}×${first.unitPrice}` : '';
  const suffix = valid.length > 1 ? ` 等 ${valid.length} 项` : '';
  return `${name}${spec}${suffix}`;
}

export function paymentSettlementStatus(record: PaymentRow, links: PaymentInvoiceLink[] = paymentInvoiceLinkStore.rows, ledger: Ledger = {}) {
  if (record.supplementOnly || record.transferredPaymentId) return null;
  if (links === paymentInvoiceLinkStore.rows && !hasPaymentInvoiceLink(record)) return null;
  const stats = paymentReconciliationStats(record, links, ledger);
  if (!stats.linkedInvoicesCount) return null;
  // 迁移前的单键记录可能只有回单。显式分配存在时，一律以实际核销金额为准。
  const hasExplicitLink = links === paymentInvoiceLinkStore.rows
    ? linksByPaymentId.value.has(record.id)
    : links.some(link => link.paymentId === record.id);
  const legacyReceipt = record.linkedLedgerKey && (record.evidenceConfirmed || record.evidenceHash || record.evidenceName)
    && !hasExplicitLink;
  if ((stats.allocatedTotal > 0 && stats.remainingPayment <= 0.01) || legacyReceipt)
    return { key: 'paid', label: '已支付', tone: 'ok' };
  if (stats.allocatedTotal > 0) return { key: 'partial', label: '部分支付', tone: 'brand' };
  return { key: 'linked_unpaid', label: '已联待核销', tone: 'warn' };
}

export function recordStatusCapsule(record:PaymentRow) {
  if (!record) return null;
  if (record.transferredPaymentId) {
    return { key: 'transferred', label: '已转付款单', tone: 'brand' };
  }
  if (isInflowPayment(record)) {
    return { key: 'inflow', label: record.inflowKind || '资金流入', tone: 'ok' };
  }
  const settlement = paymentSettlementStatus(record);
  if (settlement) return settlement;
  const invState = invoiceStateOf(record);
  if (invState === 'pending_invoice') {
    return { key: 'pending_invoice', label: '待收发票', tone: 'warn' };
  }
  if (invState === 'linked_invoice') {
    return { key: 'linked_invoice', label: '已联发票', tone: 'brand' };
  }
  if (isCashExemptRecord(record)) {
    return { key: 'cash', label: '现金免凭', tone: 'neutral' };
  }
  if (needsPaymentEvidence(record)) {
    return { key: 'missing_evidence', label: '待补截图', tone: 'danger' };
  }
  if (record.evidenceConfirmed || record.evidenceHash || record.evidenceName) {
    return { key: 'verified', label: '已有凭证', tone: 'ok' };
  }
  return { key: 'normal', label: record.reimbursement || '未核对', tone: 'neutral' };
}

export function checkReimbursementEligibility(record:PaymentRow) {
  if (!record) return { ok: false, missingFields: ['record'], reason: '记录不存在' };
  if (isInflowPayment(record)) {
    return { ok: false, missingFields: ['direction'], reason: '备用金或回款记录无需报销' };
  }
  if (hasPaymentInvoiceLink(record)) {
    return { ok: false, missingFields: [], reason: '这笔付款已关联发票，支付状态随核销金额自动更新。' };
  }
  const missingNames = [];
  const missingFields = [];
  if (!String(record.payer || '').trim()) {
    missingNames.push('付款人');
    missingFields.push('payer');
  }
  const isPersonal = entryCategoryOf(record) === 'personal_expense';
  const proj = String(record.project || '').trim();
  if (!isPersonal && (!proj || proj === '未指定工地')) {
    missingNames.push('使用工地');
    missingFields.push('project');
  }
  if (missingNames.length) {
    return {
      ok: false,
      missingFields,
      reason: `请先补全「${missingNames.join('、')}」后再标记为已报销`,
    };
  }
  if (!isCashExemptRecord(record) && !record.evidenceHash && !record.evidenceName) {
    return {
      ok: false,
      missingFields: ['evidence'],
      reason: '缺少支付凭证（若为现金支付请先勾选现金免凭）',
    };
  }
  return { ok: true, missingFields: [], reason: '' };
}

export function paginateRecords<T>(records: T[] = [], page = 1, pageSize = 20) {
  const size = Math.max(1, Number(pageSize) || 20);
  const total = records.length;
  const totalPages = Math.max(1, Math.ceil(total / size));
  const safePage = Math.min(Math.max(1, Number(page) || 1), totalPages);
  const start = (safePage - 1) * size;
  return {
    items: records.slice(start, start + size),
    page: safePage,
    pageSize: size,
    total,
    totalPages,
  };
}

export function planBatchReimbursement(records:PaymentRow[] = [], selectedIds:string[] = [], targetStatus = '已报销') {
  const idSet = new Set(selectedIds);
  const targets = (records || []).filter(r => idSet.has(r.id));
  if (targetStatus !== '已报销') {
    const updatable = targets.filter(r => !isInflowPayment(r) && !hasPaymentInvoiceLink(r));
    const totalCents = updatable.reduce((s, r) => s + toCents(r.total), 0);
    return { eligible: updatable, blocked: [], totalAmount: totalCents / 100 };
  }
  const eligible = [];
  const blocked = [];
  let totalCents = 0;
  for (const r of targets) {
    const check = checkReimbursementEligibility(r);
    if (check.ok) {
      eligible.push(r);
      totalCents += toCents(r.total);
    } else {
      blocked.push({ record: r, reason: check.reason });
    }
  }
  return { eligible, blocked, totalAmount: totalCents / 100 };
}

let dailySeq = 0;
export function buildDailyBookkeepingRecord(draft:Draft, options:{id?:string} = {}) {
  const date = String(draft.date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error('请选择有效的记账日期');
  }
  const kind = ['site_expense', 'personal_expense', 'inflow'].includes(draft.kind) ? draft.kind : 'site_expense';
  const rawLines = Array.isArray(draft.lines) ? draft.lines : [];
  const normalizedLines = rawLines
    .map(line => {
      const purpose = String(line.purpose || '').trim();
      const unit = String(line.unit || '').trim();
      const quantity = String(line.quantity ?? '').trim();
      const unitPrice = String(line.unitPrice ?? '').trim();
      const sub = calcLineSubtotal(line);
      return {
        purpose,
        unit,
        quantity: quantity === '' ? '' : Number.isFinite(Number(quantity)) ? Number(quantity) : quantity,
        unitPrice: unitPrice === '' ? '' : Number.isFinite(Number(unitPrice)) ? Number(unitPrice) : unitPrice,
        lineAmount: sub > 0 ? sub : '',
      };
    })
    .filter(line => line.purpose || line.quantity !== '' || line.unitPrice !== '' || line.lineAmount !== '');

  const linesSum = calcDraftLinesTotal(rawLines);
  const explicitAmount = String(draft.amount ?? '').trim();
  const totalValue = explicitAmount !== '' ? Number(explicitAmount) : linesSum;
  if (!Number.isFinite(totalValue) || totalValue <= 0) {
    throw new Error('请填写材料数量单价，或输入大于 0 的金额');
  }
  const total = Math.round(totalValue * 100) / 100;

  const inflowKind = kind === 'inflow' ? (INFLOW_KINDS.includes(draft.inflowKind ?? '') ? draft.inflowKind : '备用金拨入') : '';
  const seller = String(draft.seller || '').trim() || (kind === 'inflow' ? inflowKind : '');
  if (!seller) {
    throw new Error(kind === 'inflow' ? '请填写款项来源或对方名称' : '请填写收款方名称');
  }

  const project = kind === 'personal_expense'
    ? (String(draft.project || '').trim() || PERSONAL_PROJECT_LABEL)
    : String(draft.project || '').trim();

  if (kind === 'site_expense' && !project) {
    throw new Error('请选择使用工地');
  }

  const finalLines = normalizedLines.length
    ? normalizedLines.map((line, idx) => ({
        ...line,
        purpose: line.purpose || (kind === 'inflow' ? inflowKind : '日常采购'),
        lineAmount: line.lineAmount !== '' ? line.lineAmount : (normalizedLines.length === 1 && idx === 0 ? total : ''),
      }))
    : [{
        purpose: String(draft.purpose || '').trim() || (kind === 'inflow' ? inflowKind : '日常零星开支'),
        unit: '',
        quantity: '',
        unitPrice: '',
        lineAmount: total,
      }];

  const purpose = finalLines.map(l => l.purpose).filter(Boolean).join(' / ');
  const cashWithoutEvidence = kind !== 'inflow' && Boolean(draft.cashWithoutEvidence);
  const resolvedPaymentMethod = cashWithoutEvidence ? '现金' : String(draft.paymentMethod || '微信').trim();
  const invoiceState = kind === 'site_expense' && ['none', 'pending_invoice', 'linked_invoice'].includes(draft.invoiceState ?? '')
    ? draft.invoiceState
    : 'none';
  const linkedLedgerKey = invoiceState === 'linked_invoice' ? String(draft.linkedLedgerKey || '') : '';
  const allocation = kind === 'personal_expense'
    ? '个人报账'
    : (project ? '指定工地' : '待确认');

  const id = options.id || `daily:${Date.now().toString(36)}_${(dailySeq++).toString(36)}`;
  return {
    id,
    createdVia: 'daily',
    source: `每日记账 / ${date}`,
    date,
    dateRange: '',
    direction: kind === 'inflow' ? 'inflow' : 'outflow',
    entryCategory: kind,
    inflowKind,
    recordType: cashWithoutEvidence ? '现金无凭证' : '',
    cashWithoutEvidence,
    payer: String(draft.payer || '').trim(),
    paymentMethod: resolvedPaymentMethod,
    seller,
    buyer: kind === 'personal_expense' ? (String(draft.buyer || '').trim() || '') : String(draft.buyer || '').trim(),
    project,
    allocation,
    purpose,
    lines: finalLines,
    lineTotal: linesSum > 0 ? linesSum : total,
    explicitTotal: total,
    total,
    refund: kind === 'inflow' && inflowKind === '商家退款' ? total : '',
    team: String(draft.team || '').trim(),
    deliveryNumber: String(draft.deliveryNumber || '').trim(),
    expenseOwner: kind === 'personal_expense' ? (String(draft.payer || '').trim() || '赵东') : String(draft.expenseOwner || '').trim(),
    assignmentNote: '',
    note: String(draft.note || '').trim(),
    tags: String(draft.tags || '').trim(),
    reimbursementPeriod: String(draft.reimbursementPeriod || '').trim(),
    reimbursement: kind === 'inflow' ? '已核对' : (draft.reimbursement || '未报销'),
    invoiceState: linkedLedgerKey ? 'linked_invoice' : invoiceState,
    linkedLedgerKey,
    evidenceHash: String(draft.evidenceHash || ''),
    evidenceOriginalHash: String(draft.evidenceOriginalHash || ''),
    evidenceName: String(draft.evidenceName || ''),
    evidenceKind: String(draft.evidenceKind || ''),
    evidenceCount: Number(draft.evidenceCount || 0),
    evidenceConfirmed: Boolean(draft.evidenceConfirmed),
  };
}

export function recordMatchesMonth(record:PaymentRow, month = '') {
  if (!month) return true;
  const d = String(record?.date || '').slice(0, 7);
  if (d) return d === month;
  const range = String(record?.dateRange || '');
  return range.includes(month);
}

function isUnreimbursedOutflow(row: PaymentRow, excludeLinked = false) {
  return !isInflowPayment(row) && row.reimbursement !== '已报销' && !(excludeLinked && hasPaymentInvoiceLink(row));
}

export function filterBookkeepingRecords<T extends PaymentRow>(records:T[] = [], filters:FilterOptions = {}) {
  const { month = '', filter = 'all', reimbursementFilter = 'all', projectFilter = '', query = '' } = filters;
  const resolveProject = filters.resolveProject ?? (name => name);
  const selectedProject = projectFilter && resolveProject(projectFilter);
  const q = String(query || '').trim().toLowerCase();
  return (records || []).filter(r => {
    if (!r || r.duplicateOf || r.supplementOnly || r.recordType === '合计') return false;
    if (month && !recordMatchesMonth(r, month)) return false;
    if (projectFilter && resolveProject(recordDisplayProject(r)) !== selectedProject) return false;
    if (reimbursementFilter !== 'all') {
      if (reimbursementFilter === 'reimbursed' && r.reimbursement !== '已报销') return false;
      if (reimbursementFilter === 'unreimbursed' && !isUnreimbursedOutflow(r, filters.excludeLinkedFromUnreimbursed)) return false;
      if (reimbursementFilter === 'unchecked' && r.reimbursement !== '未核对') return false;
    }
    if (filter === 'pending_invoice' && !isPendingInvoicePayment(r)) return false;
    if (filter === 'missing_evidence' && !needsPaymentEvidence(r)) return false;
    if (filter === 'personal' && entryCategoryOf(r) !== 'personal_expense') return false;
    if (filter === 'inflow' && !isInflowPayment(r)) return false;
    if (q) {
      const lineText = (r.lines || []).map(l => l?.purpose || '').join(' ');
      const hay = [r.seller, r.payer, r.project, r.project && filters.resolveProject?.(r.project), r.purpose, r.buyer, effectivePaymentMethod(r), r.note, lineText]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function computeBookkeepingSummary(records:PaymentRow[] = [], options:{month?:string; excludeTransferred?:boolean; excludeLinkedFromUnreimbursed?:boolean} = {}) {
  const { month = '' } = options;
  let siteOutCents = 0;
  let personalOutCents = 0;
  let inflowCents = 0;
  let unreimbursedOutCents = 0;
  let pendingInvoiceCount = 0;
  let missingEvidenceCount = 0;

  for (const r of records || []) {
    if (!r || r.duplicateOf || r.supplementOnly || r.recordType === '合计') continue;
    if (options.excludeTransferred && r.transferredPaymentId) continue;
    if (isPendingInvoicePayment(r)) pendingInvoiceCount++;
    if (needsPaymentEvidence(r)) missingEvidenceCount++;

    if (month && !recordMatchesMonth(r, month)) continue;
    const cents = toCents(r.total);
    const category = entryCategoryOf(r);
    if (category === 'inflow') {
      inflowCents += cents;
    } else {
      if (category === 'personal_expense') personalOutCents += cents;
      else siteOutCents += cents;
      if (isUnreimbursedOutflow(r, options.excludeLinkedFromUnreimbursed)) {
        unreimbursedOutCents += cents;
      }
    }
  }

  const netAdvanceCents = unreimbursedOutCents - inflowCents;
  return {
    siteOut: siteOutCents / 100,
    personalOut: personalOutCents / 100,
    inflowTotal: inflowCents / 100,
    unreimbursedOut: unreimbursedOutCents / 100,
    netAdvance: netAdvanceCents / 100,
    pendingInvoiceCount,
    missingEvidenceCount,
  };
}

export function groupRecordsByDate<T extends PaymentRow>(records:T[] = []) {
  const sorted = [...(records || [])].sort((a, b) => {
    const da = String(a.date || '');
    const db = String(b.date || '');
    if (da !== db) return db.localeCompare(da);
    return String(b.id || '').localeCompare(String(a.id || ''));
  });
  const map = new Map<string,{date:string;items:T[];outCents:number;inCents:number}>();
  for (const r of sorted) {
    const key = r.date || r.dateRange || '日期未填';
    if (!map.has(key)) {
      map.set(key, { date: key, items: [], outCents: 0, inCents: 0 });
    }
    const group = map.get(key)!;
    group.items.push(r);
    const cents = toCents(r.total);
    if (isInflowPayment(r)) group.inCents += cents;
    else group.outCents += cents;
  }
  return [...map.values()].map(g => ({
    date: g.date,
    items: g.items,
    dayOut: g.outCents / 100,
    dayIn: g.inCents / 100,
  }));
}

export function recentProjectsList(configuredProjects:string[] = [], storedRecent:string[] = [], records:PaymentRow[] = []) {
  const validSet = new Set(configuredProjects.filter(Boolean));
  const candidates:string[] = [];
  for (const name of storedRecent || []) {
    if (name && (validSet.size === 0 || validSet.has(name)) && !candidates.includes(name)) {
      candidates.push(name);
    }
  }
  for (const r of records || []) {
    const p = String(r?.project || '').trim();
    if (p && p !== PERSONAL_PROJECT_LABEL && p !== '未指定工地' && (validSet.size === 0 || validSet.has(p)) && !candidates.includes(p)) {
      candidates.push(p);
    }
    if (candidates.length >= 2) break;
  }
  for (const p of configuredProjects || []) {
    if (p && !candidates.includes(p)) candidates.push(p);
    if (candidates.length >= 2) break;
  }
  return candidates.slice(0, 2);
}

// --- 批量导入配图排他过滤与金额配平判断（解决重复候选与已平账继续弹出问题） ---

export function collectSavedEvidenceHashes(existingRows:PaymentRow[] = []) {
  const hashes = new Set<string>();
  for (const r of existingRows || []) {
    const pending = new Set((r?.pendingCopies || []).map(p => p.hash));
    for (const h of [r?.evidenceHash, r?.evidenceOriginalHash, ...(r?.evidenceSelection || []).map(p => p.hash)]) {
      if (h && !pending.has(h)) hashes.add(h);
    }
  }
  return hashes;
}

export function collectClaimedEvidenceMap(reviewedItems:Pick<ReviewItem,'record'>[] = [], getSelectedFor:(id:string)=>EvidenceChoice[] | undefined) {
  const claimed = new Map<number,string>();
  for (const item of reviewedItems || []) {
    const rowId = item?.record?.id;
    if (!rowId) continue;
    const choices = getSelectedFor(rowId) || [];
    for (const choice of choices) {
      if (choice && typeof choice.index === 'number' && !claimed.has(choice.index)) {
        claimed.set(choice.index, rowId);
      }
    }
  }
  return claimed;
}

export function isImportSelectionBalanced(record:PaymentRow, choices:EvidenceChoice[] = [], allFiles:PaymentCandidate[] = []) {
  if (!record) return false;
  if (isCashExemptRecord(record)) return true;
  const paymentChoices = (choices || []).filter(c => c.kind === '付款凭证' && allFiles[c.index]);
  if (!paymentChoices.length) return false;
  const targetCents = toCents(record.total);
  if (targetCents <= 0) return false;

  if (record.recordType === '阶段汇总') {
    const txs = paymentChoices.flatMap(sel => {
      const candidate = allFiles[sel.index];
      const list = candidate?.transactions?.length ? candidate.transactions.map(t => t.fields || t) : [candidate?.fields || {}];
      return list.filter((_, idx) => !(sel.omit || []).includes(idx));
    });
    if (reconcileEvidenceTransactions(txs, record.total, record.dateRange).matches) {
      return true;
    }
    // 单笔截图被人工勾选关联且合计金额精确等于阶段清单金额时，同样视为已配平
    const allSingle = paymentChoices.every(sel => (allFiles[sel.index]?.transactions?.length ?? 0) <= 1);
    if (allSingle && txs.length > 0 && txs.every(t => t.direction !== 'income' && !['failed', 'pending'].includes(t.paymentStatus ?? '') && t.total !== '' && t.total != null)) {
      const manualSum = txs.reduce((s, t) => s + toCents(t.total), 0);
      return manualSum === targetCents;
    }
    return false;
  }

  let sumCents = 0;
  for (const sel of paymentChoices) {
    const f = allFiles[sel.index]?.fields || {};
    if (f.total !== '' && f.total != null && Number.isFinite(Number(f.total))) {
      sumCents += toCents(f.total);
    }
  }
  return sumCents === targetCents;
}

export function buildRowEvidenceOptions({
  record,
  candidates = [],
  choices = [],
  allFiles = [],
  claimedByIndex = new Map(),
  savedHashes = new Set(),
  showUnassigned = false,
}:EvidenceOptions) {
  const rowId = record?.id || '';
  const selectedByIndex = new Map((choices || []).map(c => [c.index, c]));
  const hintMap = new Map<File,string>();
  for (const c of candidates || []) {
    const target = 'file' in c.file ? c.file.file : c.file;
    if (target) hintMap.set(target, c.hint || '自动匹配候选');
  }

  const balanced = isImportSelectionBalanced(record, choices, allFiles);
  type Option = {candidate:PaymentCandidate; index:number; choice:EvidenceChoice|null; hint:string};
  const availableMatched:Option[] = [];
  const unassignedOthers:Option[] = [];

  allFiles.forEach((candidate, index) => {
    const ownChoice = selectedByIndex.get(index);
    const owner = claimedByIndex.get(index);
    const claimedElsewhere = owner !== undefined && owner !== rowId;
    const alreadyInLedger = candidate?.hash && savedHashes.has(candidate.hash);

    if (ownChoice) {
      availableMatched.push({
        candidate,
        index,
        choice: ownChoice,
        hint: ownChoice.reason || hintMap.get(candidate.file) || '已关联此笔款项',
      });
      return;
    }

    // 已被其他款项勾选或已在历史台账中的照片不再重复放出
    if (claimedElsewhere || alreadyInLedger) return;

    const hint = hintMap.get(candidate.file);
    if (hint) {
      // 若当前记录已选凭证且金额已对上，不再展示多余未选候选，避免干扰
      if (!balanced) {
        availableMatched.push({ candidate, index, choice: null, hint });
      } else {
        unassignedOthers.push({ candidate, index, choice: null, hint });
      }
    } else if ( candidate?.fields?.direction !== 'income' ) {
      unassignedOthers.push({ candidate, index, choice: null, hint: '未关联凭证' });
    }
  });

  return {
    balanced,
    matchedList: availableMatched,
    unassignedList: unassignedOthers,
    visibleList: showUnassigned ? [...availableMatched, ...unassignedOthers] : availableMatched,
  };
}

export function classifyImportRow(item:ReviewItem, choices:EvidenceChoice[] = [], allFiles:PaymentCandidate[] = []) {
  if (!item?.record) return 'skipped';
  if (item.record.recordType === '合计') return 'skipped';
  if (item.existing && !choices.length) return 'existing';
  if (item.canImport && isImportSelectionBalanced(item.record, choices, allFiles)) {
    return 'ready';
  }
  return 'pending';
}

function sameSellerEntity(sellerA:string|undefined, sellerB:string|undefined, suppliers:SupplierIdentity[] = []) {
  const normA = normalizeCompanyName(sellerA || '');
  const normB = normalizeCompanyName(sellerB || '');
  if (!normA || !normB) return false;
  if (normA === normB || normA.includes(normB) || normB.includes(normA)) return true;
  const matchA = matchSupplierExact(suppliers, sellerA);
  const matchB = matchSupplierExact(suppliers, sellerB);
  return Boolean(matchA?.supplier?.id && matchA.supplier.id === matchB?.supplier?.id);
}

function daysBetween(dateA:string|undefined, dateB:string|undefined) {
  const a = Date.parse(String(dateA || '').slice(0, 10));
  const b = Date.parse(String(dateB || '').slice(0, 10));
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 999;
  return Math.abs(Math.round((a - b) / 86400000));
}

export function findMatchingLedgerInvoices(record:PaymentRow, ledger:import('./invoice-domain').Ledger = {}, suppliers:SupplierIdentity[] = []) {
  if (!record || isInflowPayment(record)) return [];
  const targetCents = toCents(record.total);
  const results = [];
  for (const [key, entry] of Object.entries(ledger || {})) {
    if (!entry) continue;
    const sellerMatched = sameSellerEntity(record.seller, entry.seller, suppliers);
    const entryCents = toCents(entry.total);
    const exactAmount = targetCents > 0 && targetCents === entryCents;
    const dayDiff = daysBetween(record.date, entry.date);
    if (!sellerMatched && !exactAmount) continue;
    let score = 0;
    if (sellerMatched) score += 50;
    if (exactAmount) score += 40;
    if (dayDiff <= 7) score += 15;
    else if (dayDiff <= 45) score += 8;
    if (record.project && entry.project && record.project === entry.project) score += 10;
    results.push({ key, entry, score, exactAmount, sellerMatched, dayDiff });
  }
  return results.sort((a, b) => b.score - a.score || a.dayDiff - b.dayDiff);
}

export function findPendingPaymentsForInvoice(invoiceFields:Partial<InvoiceFields> = {}, paymentRows:PaymentRow[] = [], suppliers:SupplierIdentity[] = []) {
  const targetCents = toCents(invoiceFields.total);
  return (paymentRows || [])
    .filter(row => isPendingInvoicePayment(row))
    .map(row => {
      const sellerMatched = sameSellerEntity(row.seller, invoiceFields.seller, suppliers);
      const exactAmount = targetCents > 0 && toCents(row.total) === targetCents;
      const dayDiff = daysBetween(row.date, invoiceFields.date);
      let score = 0;
      if (sellerMatched) score += 50;
      if (exactAmount) score += 40;
      if (dayDiff <= 45) score += 10;
      return { row, score, sellerMatched, exactAmount, dayDiff };
    })
    .filter(item => item.sellerMatched && (item.exactAmount || item.dayDiff <= 60))
    .sort((a, b) => b.score - a.score || a.dayDiff - b.dayDiff);
}

export function linkPaymentToInvoice<T extends PaymentRow>(record:T, ledgerKey:string) {
  if (!record || !ledgerKey) throw new Error('请选择要关联的发票');
  replaceLinksForPayment(record.id, [{ ledgerKey, allocatedAmount: Number(record.total) || 0 }]);
  return {
    ...record,
    linkedLedgerKey: String(ledgerKey),
    invoiceState: 'linked_invoice',
  };
}

export function unlinkPaymentFromInvoice<T extends PaymentRow>(record:T, revertToPending = true) {
  if (!record) return record;
  replaceLinksForPayment(record.id, [], revertToPending ? 'pending_invoice' : 'none');
  return {
    ...record,
    linkedLedgerKey: '',
    invoiceState: revertToPending ? 'pending_invoice' : 'none',
  };
}

export { countPaymentExpense, isInflowPayment, isPendingInvoicePayment, needsPaymentEvidence };
