import { appStorage } from './app-storage.js';
import { countPaymentExpense, isInflowPayment, isPendingInvoicePayment, needsPaymentEvidence } from './payment-store.js';
import { matchSupplierExact, normalizeCompanyName } from './supplier-directory.js';

const PREFS_KEY = 'bookkeepingPrefs.v1';

export const INFLOW_KINDS = ['备用金拨入', '报销回款', '商家退款'];
export const PERSONAL_PROJECT_LABEL = '赵东个人费用';

export function loadBookkeepingPrefs() {
  try {
    const parsed = JSON.parse(appStorage.getItem(PREFS_KEY) || '{}');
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

export function saveBookkeepingPrefs(next) {
  const clean = {
    recentProjects: Array.isArray(next.recentProjects) ? [...new Set(next.recentProjects.filter(Boolean))].slice(0, 2) : [],
    lastPayer: String(next.lastPayer || '').trim(),
    lastPaymentMethod: String(next.lastPaymentMethod || '微信').trim(),
    sidebarCollapsed: Boolean(next.sidebarCollapsed),
  };
  appStorage.setItem(PREFS_KEY, JSON.stringify(clean));
  return clean;
}

export function toCents(value) {
  const num = Number(value);
  return Number.isFinite(num) ? Math.round(num * 100) : 0;
}

export function calcLineSubtotal(line = {}) {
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

export function calcDraftLinesTotal(lines = []) {
  const cents = (lines || []).reduce((sum, line) => sum + toCents(calcLineSubtotal(line)), 0);
  return cents / 100;
}

export function entryCategoryOf(record) {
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

export function invoiceStateOf(record) {
  if (!record || isInflowPayment(record)) return 'none';
  if (record.linkedLedgerKey || record.invoiceState === 'linked_invoice') return 'linked_invoice';
  if (record.invoiceState === 'pending_invoice') return 'pending_invoice';
  return 'none';
}

export function recordDisplayProject(record) {
  const category = entryCategoryOf(record);
  if (category === 'personal_expense') return record.project || PERSONAL_PROJECT_LABEL;
  if (category === 'inflow') return record.project || record.inflowKind || '备用金/回款';
  return record.project || record.allocation || '未指定工地';
}

export function formatPayerMethod(payer = '', method = '') {
  const cleanPayer = String(payer || '').trim().replace(/（/g, '(').replace(/）/g, ')');
  const cleanMethod = String(method || '').trim();
  if (cleanPayer && cleanMethod) {
    if (cleanPayer.includes(cleanMethod)) return cleanPayer;
    return `${cleanPayer} · ${cleanMethod}`;
  }
  return cleanPayer || cleanMethod || '未填付款人';
}

export function formatLinesSummary(lines = [], fallbackPurpose = '') {
  const valid = (lines || []).filter(l => l && String(l.purpose || '').trim());
  if (!valid.length) return String(fallbackPurpose || '').trim() || '日常费用明细';
  const first = valid[0];
  const name = String(first.purpose).trim();
  const hasQtyPrice = String(first.quantity ?? '').trim() !== '' && String(first.unitPrice ?? '').trim() !== '';
  const spec = hasQtyPrice ? ` ${first.quantity}${first.unit || ''}×${first.unitPrice}` : '';
  const suffix = valid.length > 1 ? ` 等 ${valid.length} 项` : '';
  return `${name}${spec}${suffix}`;
}

export function recordStatusCapsule(record) {
  if (!record) return null;
  if (isInflowPayment(record)) {
    return { key: 'inflow', label: record.inflowKind || '资金流入', tone: 'ok' };
  }
  const invState = invoiceStateOf(record);
  if (invState === 'pending_invoice') {
    return { key: 'pending_invoice', label: '待收发票', tone: 'warn' };
  }
  if (invState === 'linked_invoice') {
    return { key: 'linked_invoice', label: '已联发票', tone: 'brand' };
  }
  if (record.recordType === '现金无凭证' || record.cashWithoutEvidence) {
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

let dailySeq = 0;
export function buildDailyBookkeepingRecord(draft, options = {}) {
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

  const inflowKind = kind === 'inflow' ? (INFLOW_KINDS.includes(draft.inflowKind) ? draft.inflowKind : '备用金拨入') : '';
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
  const cashWithoutEvidence = kind !== 'inflow' && Boolean(draft.cashWithoutEvidence || draft.paymentMethod === '现金' && draft.cashWithoutEvidence);
  const invoiceState = kind === 'site_expense' && ['none', 'pending_invoice', 'linked_invoice'].includes(draft.invoiceState)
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
    source: `日常记账 / ${date}`,
    date,
    dateRange: '',
    direction: kind === 'inflow' ? 'inflow' : 'outflow',
    entryCategory: kind,
    inflowKind,
    recordType: cashWithoutEvidence ? '现金无凭证' : '',
    cashWithoutEvidence,
    payer: String(draft.payer || '').trim(),
    paymentMethod: String(draft.paymentMethod || '微信').trim(),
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

export function recordMatchesMonth(record, month = '') {
  if (!month) return true;
  const d = String(record?.date || '').slice(0, 7);
  if (d) return d === month;
  const range = String(record?.dateRange || '');
  return range.includes(month);
}

export function filterBookkeepingRecords(records = [], filters = {}) {
  const { month = '', filter = 'all', query = '' } = filters;
  const q = String(query || '').trim().toLowerCase();
  return (records || []).filter(r => {
    if (!r || r.duplicateOf || r.supplementOnly || r.recordType === '合计') return false;
    if (month && !recordMatchesMonth(r, month)) return false;
    if (filter === 'pending_invoice' && !isPendingInvoicePayment(r)) return false;
    if (filter === 'missing_evidence' && !needsPaymentEvidence(r)) return false;
    if (filter === 'personal' && entryCategoryOf(r) !== 'personal_expense') return false;
    if (filter === 'inflow' && !isInflowPayment(r)) return false;
    if (q) {
      const lineText = (r.lines || []).map(l => l?.purpose || '').join(' ');
      const hay = [r.seller, r.payer, r.project, r.purpose, r.buyer, r.paymentMethod, r.note, lineText]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function computeBookkeepingSummary(records = [], options = {}) {
  const { month = '' } = options;
  let siteOutCents = 0;
  let personalOutCents = 0;
  let inflowCents = 0;
  let unreimbursedOutCents = 0;
  let pendingInvoiceCount = 0;
  let missingEvidenceCount = 0;

  for (const r of records || []) {
    if (!r || r.duplicateOf || r.supplementOnly || r.recordType === '合计') continue;
    if (isPendingInvoicePayment(r)) pendingInvoiceCount++;
    if (needsPaymentEvidence(r)) missingEvidenceCount++;

    if (month && !recordMatchesMonth(r, month)) continue;
    const cents = toCents(r.total);
    const category = entryCategoryOf(r);
    if (category === 'inflow') {
      inflowCents += cents;
    } else if (category === 'personal_expense') {
      personalOutCents += cents;
      if (r.reimbursement !== '已报销') unreimbursedOutCents += cents;
    } else {
      siteOutCents += cents;
      if (r.reimbursement !== '已报销') unreimbursedOutCents += cents;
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

export function groupRecordsByDate(records = []) {
  const sorted = [...(records || [])].sort((a, b) => {
    const da = String(a.date || '');
    const db = String(b.date || '');
    if (da !== db) return db.localeCompare(da);
    return String(b.id || '').localeCompare(String(a.id || ''));
  });
  const map = new Map();
  for (const r of sorted) {
    const key = r.date || r.dateRange || '日期未填';
    if (!map.has(key)) {
      map.set(key, { date: key, items: [], outCents: 0, inCents: 0 });
    }
    const group = map.get(key);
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

export function recentProjectsList(configuredProjects = [], storedRecent = [], records = []) {
  const validSet = new Set(configuredProjects.filter(Boolean));
  const candidates = [];
  for (const name of storedRecent || []) {
    if (name && (validSet.size === 0 || validSet.has(name)) && !candidates.includes(name)) {
      candidates.push(name);
    }
  }
  for (const r of records || []) {
    const p = String(r?.project || '').trim();
    if (p && p !== PERSONAL_PROJECT_LABEL && (validSet.size === 0 || validSet.has(p)) && !candidates.includes(p)) {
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

function sameSellerEntity(sellerA, sellerB, suppliers = []) {
  const normA = normalizeCompanyName(sellerA || '');
  const normB = normalizeCompanyName(sellerB || '');
  if (!normA || !normB) return false;
  if (normA === normB || normA.includes(normB) || normB.includes(normA)) return true;
  const matchA = matchSupplierExact(suppliers, sellerA);
  const matchB = matchSupplierExact(suppliers, sellerB);
  return Boolean(matchA?.supplier?.id && matchA.supplier.id === matchB?.supplier?.id);
}

function daysBetween(dateA, dateB) {
  const a = Date.parse(String(dateA || '').slice(0, 10));
  const b = Date.parse(String(dateB || '').slice(0, 10));
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 999;
  return Math.abs(Math.round((a - b) / 86400000));
}

export function findMatchingLedgerInvoices(record, ledger = {}, suppliers = []) {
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

export function findPendingPaymentsForInvoice(invoiceFields = {}, paymentRows = [], suppliers = []) {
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

export function linkPaymentToInvoice(record, ledgerKey) {
  if (!record || !ledgerKey) throw new Error('请选择要关联的发票');
  return {
    ...record,
    linkedLedgerKey: String(ledgerKey),
    invoiceState: 'linked_invoice',
  };
}

export function unlinkPaymentFromInvoice(record, revertToPending = true) {
  if (!record) return record;
  return {
    ...record,
    linkedLedgerKey: '',
    invoiceState: revertToPending ? 'pending_invoice' : 'none',
  };
}

export { countPaymentExpense, isInflowPayment, isPendingInvoicePayment, needsPaymentEvidence };
