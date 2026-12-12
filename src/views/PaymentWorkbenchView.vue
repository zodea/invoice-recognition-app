<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { UiTabsParts } from '../components/ui/tabs';
import { UiModal } from '../components/ui/modal';
import AppIcon from '../components/AppIcon.vue';
import V4DateInput from '../components/v4/V4DateInput.vue';
import V4SiteCombobox from '../components/v4/V4SiteCombobox.vue';
import PaymentLedgerEmpty from '../components/bookkeeping/PaymentLedgerEmpty.vue';
import ConfirmAction from '../components/ConfirmAction.vue';
import InvoiceLedgerDetail from '../components/InvoiceLedgerDetail.vue';
import BookkeepingDetailDrawer from '../components/bookkeeping/BookkeepingDetailDrawer.vue';
import PaymentImportWorkbench from '../components/bookkeeping/PaymentImportWorkbench.vue';
import ExpenseAssignmentImport from '../components/ExpenseAssignmentImport.vue';
import { invoiceStore, invoiceBookState } from '../invoiceStore.ts';
import { inferPaymentAccountBook, invoiceSettlementBadge } from '../lib/account-book.ts';
import { projectExpenseRows, projectNames } from '../lib/invoice-allocation.ts';
import { useConfirmation } from '../composables/useConfirmation.ts';
import { useDebouncedFilter } from '../composables/useDebouncedFilter.ts';
import { directory, resolveArchiveName } from '../lib/expense-directory.ts';
import { downloadBytes } from '../lib/file-utils.ts';
import { formatMoney } from '../lib/format.ts';
import { flushLocalData } from '../lib/local-data.ts';
import { listLedgerAttachmentMetadata } from '../lib/ledger-attachments.ts';
import { linkPaymentFile } from '../lib/payment-attachments.ts';
import { paymentStore, savePayments } from '../lib/payment-store.ts';
import { hasPaymentInvoiceLink, paymentInvoiceLinkStore, paymentReconciliationStats, type PaymentInvoiceLink } from '../lib/payment-invoice-links.ts';
import {
  buildDailyBookkeepingRecord,
  effectivePaymentMethod,
  filterBookkeepingRecords,
  isCashExemptRecord,
  isInflowPayment,
  paginateRecords,
  recordDisplayProject,
} from '../lib/bookkeeping.ts';
import { summarizeSiteReconciliation, collectSupplierLedgerActivity } from '../lib/site-reconciliation.ts';
import { saveSuppliers, supplierStore } from '../lib/supplier-directory.ts';
import { dailyJournalStore } from '../lib/daily-journal-store.ts';
import {
  buildMissingMaterialsList,
  buildPaymentYearCards,
  findSupplierByName,
  supplierProfileBadge,
  type MissingMaterialItem,
} from '../lib/v4-analytics.ts';
import { toast, toastError, toastInfo, toastWarn } from '../lib/toast.ts';
import type { PaymentRow, PaymentSelection } from '../lib/payment-types.ts';
import type { PaymentBatchEntry } from '../composables/usePaymentBatch.ts';

const emit = defineEmits<{
  'open-archive-site': [project: string];
  'open-supplier': [nameOrId: string];
}>();

const importStudioRef = useTemplateRef<InstanceType<typeof PaymentImportWorkbench>>('importStudio');
const { confirmation, requestConfirmation, answerConfirmation } = useConfirmation();

const stageTab = shallowRef<'invoices' | 'ledger' | 'import'>('invoices');
function setStage(value: unknown) {
  if (value === 'invoices' || value === 'ledger' || value === 'import') stageTab.value = value;
}

type DrillMode = 'time' | 'site' | 'site-detail' | 'supplier' | 'supplier-detail' | 'year' | 'year-detail' | 'missing';
const drillMode = shallowRef<DrillMode>('time');
const activeSiteName = shallowRef('');
const activeSupplierName = shallowRef('');
const activeYear = shallowRef(new Date().getFullYear());
const missingCatFilter = shallowRef<'all' | MissingMaterialItem['category']>('all');

const attachmentKeys = ref<Set<string>>(new Set());
async function refreshAttachments() {
  try {
    const rows = await listLedgerAttachmentMetadata();
    attachmentKeys.value = new Set(rows.filter(r => r.hasOriginal).map(r => r.key));
  } catch { /* ignore */ }
}
onMounted(refreshAttachments);
watch(() => invoiceStore.attachmentVersion, refreshAttachments);

const stageDesc = computed(() => ({
  invoices: '按工地、分供方、年份查看工程发票的收票与付款情况',
  ledger: '登记和核销每一笔工程付款，追踪凭证是否补齐',
  import: '导入付款清单与截图，逐笔配图、平账后入库',
}[stageTab.value]));

/* ==================== 付款管理数据 ==================== */
const allBooks = shallowRef(false);
const statusFilter = shallowRef('全部');
const projectFilter = shallowRef('');
const selectedMonth = shallowRef('');
const searchQuery = shallowRef('');
const { applied: appliedSearch } = useDebouncedFilter(searchQuery);
const page = shallowRef(1);
const pageSize = shallowRef(20);
const batchPeriod = shallowRef('');
const savingImport = shallowRef(false);
const drawerOpen = shallowRef(false);
const activeRecordId = shallowRef('');
const activeRecord = computed(() => paymentStore.rows.find(r => r.id === activeRecordId.value) || null);

function paymentBook(row: PaymentRow) {
  return inferPaymentAccountBook(row, { hasInvoiceLinks: hasPaymentInvoiceLink(row), buyerArchive: directory.buyers });
}
const projectPayments = computed(() =>
  filterBookkeepingRecords(paymentStore.rows).filter(
    row => !isInflowPayment(row) && !row.transferredPaymentId && (allBooks.value || paymentBook(row) === 'project')
  )
);
const projectOptions = computed(() => [...new Set(projectPayments.value.map(row => resolveArchiveName('projects', recordDisplayProject(row))))].sort());

const allProjectPaymentRows = computed(() => {
  const groups = new Map<string, PaymentInvoiceLink[]>();
  for (const link of paymentInvoiceLinkStore.rows) {
    const list = groups.get(link.paymentId);
    if (list) list.push(link);
    else groups.set(link.paymentId, [link]);
  }
  return projectPayments.value.map(record => {
    const stats = paymentReconciliationStats(record, groups.get(record.id) ?? [], invoiceStore.ledger);
    const badge = invoiceSettlementBadge({}, {
      invoiceTotal: stats.paymentTotal,
      paidAllocatedTotal: stats.allocatedTotal,
      unpaidBalance: stats.remainingPayment,
    }, 'project');
    const status = badge.label === '未支付' ? '待核销' : badge.label;
    const voucher = isCashExemptRecord(record)
      ? '现金免凭'
      : record.evidenceConfirmed || record.evidenceHash || record.evidenceName
        ? '已有凭证'
        : '待补凭证';
    return { record, stats, status, voucher };
  });
});

const pendingPayCount = computed(() => allProjectPaymentRows.value.filter(r => r.status === '待核销' || r.voucher === '待补凭证').length);
const pendingVerifyCount = computed(() => allProjectPaymentRows.value.filter(r => r.status === '待核销').length);
const pendingVoucherCount = computed(() => allProjectPaymentRows.value.filter(r => r.voucher === '待补凭证').length);

const paymentRows = computed(() => {
  const filteredBase = filterBookkeepingRecords(projectPayments.value, {
    month: selectedMonth.value,
    projectFilter: projectFilter.value,
    query: appliedSearch.value,
    resolveProject: name => resolveArchiveName('projects', name),
  });
  const idSet = new Set(filteredBase.map(r => r.id));
  return allProjectPaymentRows.value
    .filter(r => idSet.has(r.record.id))
    .filter(row => statusFilter.value === '全部' || row.status === statusFilter.value || row.voucher === statusFilter.value)
    .sort((a, b) => (b.record.date || '').localeCompare(a.record.date || ''));
});

const paged = computed(() => paginateRecords(paymentRows.value, page.value, pageSize.value));
const payTotals = computed(() => {
  let total = 0; let allocated = 0; let remaining = 0;
  for (const r of paymentRows.value) {
    total += Math.round((Number(r.record.total) || 0) * 100);
    allocated += Math.round((Number(r.stats.allocatedTotal) || 0) * 100);
    remaining += Math.round((Number(r.stats.remainingPayment) || 0) * 100);
  }
  return { total: total / 100, allocated: allocated / 100, remaining: remaining / 100 };
});
watch([statusFilter, projectFilter, selectedMonth, appliedSearch, allBooks, pageSize], () => { page.value = 1; });

/* ==================== 收票登记 & 4 模式卡数据 ==================== */
const invoiceSearch = shallowRef('');
const invoiceProject = shallowRef('');
const invoiceSeller = shallowRef('');
const invoiceStatus = shallowRef('全部');
const invoiceSortKey = shallowRef<'date' | 'seller' | 'total'>('date');
const invoiceSortAsc = shallowRef(false);
const invoicePage = shallowRef(1);
const invoicePageSize = shallowRef(20);
const selectedInvoiceKey = shallowRef('');
const selectedInvoice = computed(() => {
  const key = selectedInvoiceKey.value;
  const entry = invoiceStore.ledger[key];
  return key && entry ? { ...entry, key } : null;
});

const projectInvoices = computed(() =>
  Object.entries(invoiceStore.ledger).flatMap(([key, entry]) => {
    const state = invoiceBookState(key, entry);
    if (state.book !== 'project') return [];
    const projects = projectExpenseRows(entry).map(part => resolveArchiveName('projects', part.project || ''));
    return [{ key, entry, state, projects }];
  })
);

const invoiceProjects = computed(() => [...new Set(projectInvoices.value.flatMap(row => row.projects).filter(Boolean))].sort());
const invoiceSellers = computed(() => [...new Set(projectInvoices.value.map(row => row.entry.seller || '').filter(Boolean))].sort());

function toggleInvSort(key: 'date' | 'seller' | 'total') {
  if (invoiceSortKey.value === key) invoiceSortAsc.value = !invoiceSortAsc.value;
  else { invoiceSortKey.value = key; invoiceSortAsc.value = false; }
}

const filteredInvoices = computed(() => {
  const q = invoiceSearch.value.trim().toLowerCase();
  const dir = invoiceSortAsc.value ? 1 : -1;
  return projectInvoices.value
    .filter(({ entry, state, projects }) => {
      if (invoiceProject.value && !projects.includes(invoiceProject.value)) return false;
      if (invoiceSeller.value && entry.seller !== invoiceSeller.value) return false;
      if (invoiceStatus.value !== '全部' && state.badge.label !== invoiceStatus.value) return false;
      if (q && ![entry.number, entry.seller, ...projects].some(v => String(v || '').toLowerCase().includes(q))) return false;
      return true;
    })
    .sort((a, b) => {
      if (invoiceSortKey.value === 'total') return ((Number(a.entry.total) || 0) - (Number(b.entry.total) || 0)) * dir;
      if (invoiceSortKey.value === 'seller') return (a.entry.seller || '').localeCompare(b.entry.seller || '', 'zh-CN') * dir;
      return (a.entry.date || '').localeCompare(b.entry.date || '') * dir;
    });
});
const invoicePaged = computed(() => paginateRecords(filteredInvoices.value, invoicePage.value, invoicePageSize.value));
const invTotals = computed(() => {
  let face = 0; let paid = 0; let unpaid = 0;
  for (const r of filteredInvoices.value) {
    face += Math.round((Number(r.entry.total) || 0) * 100);
    paid += Math.round((Number(r.state.paid) || 0) * 100);
    unpaid += Math.round((Number(r.state.balance) || 0) * 100);
  }
  return { face: face / 100, paid: paid / 100, unpaid: unpaid / 100 };
});
watch([invoiceSearch, invoiceProject, invoiceSeller, invoiceStatus, invoicePageSize], () => { invoicePage.value = 1; });

/* ---- 汇总：按工地 / 按分供方 / 按年份 / 资料补充 ---- */
const siteSummary = computed(() =>
  summarizeSiteReconciliation(invoiceStore.ledger, paymentStore.rows, paymentInvoiceLinkStore.rows, {
    resolveProject: name => resolveArchiveName('projects', name),
    resolveBuyer: name => resolveArchiveName('buyers', name),
    suppliers: supplierStore.list,
    journals: dailyJournalStore.rows,
  })
);

const siteSearch = shallowRef('');
const siteRows = computed(() => {
  const q = siteSearch.value.trim().toLowerCase();
  return siteSummary.value.sites
    .filter(s => !q || s.project.toLowerCase().includes(q))
    .map(s => {
      const latest = s.suppliers.flatMap(sup => sup.invoices.map(i => i.entry.date || '')).sort().at(-1) || '—';
      return { ...s, latestDate: latest };
    });
});

const supSearch = shallowRef('');
const supplierRows = computed(() => {
  const map = new Map<string, {
    name: string;
    sites: Set<string>;
    invoiceCount: number;
    invoicedCents: number;
    paidCents: number;
    unpaidCents: number;
  }>();
  for (const site of siteSummary.value.sites) {
    for (const sup of site.suppliers) {
      const cur = map.get(sup.supplier) || { name: sup.supplier, sites: new Set<string>(), invoiceCount: 0, invoicedCents: 0, paidCents: 0, unpaidCents: 0 };
      if (site.project) cur.sites.add(site.project);
      cur.invoiceCount += sup.invoiceCount;
      cur.invoicedCents += Math.round(sup.invoiced * 100);
      cur.paidCents += Math.round(sup.paid * 100);
      cur.unpaidCents += Math.round(sup.unpaid * 100);
      map.set(sup.supplier, cur);
    }
  }
  const q = supSearch.value.trim().toLowerCase();
  return [...map.values()]
    .filter(s => !q || s.name.toLowerCase().includes(q))
    .map(s => {
      const profile = findSupplierByName(supplierStore.list, s.name);
      return {
        name: s.name,
        sites: [...s.sites],
        invoiceCount: s.invoiceCount,
        invoiced: s.invoicedCents / 100,
        paid: s.paidCents / 100,
        unpaid: s.unpaidCents / 100,
        badge: supplierProfileBadge(profile),
        profile,
      };
    })
    .sort((a, b) => b.invoiced - a.invoiced);
});

const yearCards = computed(() =>
  buildPaymentYearCards(
    invoiceStore.ledger,
    paymentStore.rows,
    paymentInvoiceLinkStore.rows,
    directory.buyers,
    name => resolveArchiveName('projects', name),
  )
);

const missingItems = computed(() =>
  buildMissingMaterialsList(
    invoiceStore.ledger,
    paymentStore.rows,
    supplierStore.list,
    attachmentKeys.value,
    directory.buyers,
    name => resolveArchiveName('projects', name),
  )
);
const missingCounts = computed(() => {
  const c = { all: missingItems.value.length, missing_original: 0, missing_receipt: 0, awaiting_invoice: 0, incomplete_supplier: 0 };
  for (const m of missingItems.value) c[m.category]++;
  return c;
});
const filteredMissing = computed(() =>
  missingCatFilter.value === 'all' ? missingItems.value : missingItems.value.filter(m => m.category === missingCatFilter.value)
);
const missingAmountTotal = computed(() =>
  filteredMissing.value.reduce((s, m) => s + Math.round((m.amount || 0) * 100), 0) / 100
);

/* ---- 工地详情 ---- */
const activeSiteRow = computed(() => siteSummary.value.sites.find(s => s.project === activeSiteName.value) || null);
const siteDetailSort = shallowRef<'date' | 'seller' | 'total'>('date');
const siteDetailSupplier = shallowRef('');
const siteDetailStatus = shallowRef('全部');
const siteDetailInvoices = computed(() => {
  return projectInvoices.value
    .filter(({ entry, state, projects }) =>
      projects.includes(activeSiteName.value) &&
      (!siteDetailSupplier.value || entry.seller === siteDetailSupplier.value) &&
      (siteDetailStatus.value === '全部' || state.badge.label === siteDetailStatus.value)
    )
    .sort((a, b) => {
      if (siteDetailSort.value === 'total') return (Number(b.entry.total) || 0) - (Number(a.entry.total) || 0);
      if (siteDetailSort.value === 'seller') return (a.entry.seller || '').localeCompare(b.entry.seller || '', 'zh-CN');
      return (b.entry.date || '').localeCompare(a.entry.date || '');
    });
});

/* ---- 分供方详情 ---- */
const activeSupplierProfile = computed(() => findSupplierByName(supplierStore.list, activeSupplierName.value) || null);
const activeSupplierActivity = computed(() => {
  if (!activeSupplierName.value) return null;
  const target = activeSupplierProfile.value || { name: activeSupplierName.value };
  return collectSupplierLedgerActivity(
    target,
    invoiceStore.ledger,
    paymentStore.rows,
    paymentInvoiceLinkStore.rows,
    { suppliers: supplierStore.list, journals: dailyJournalStore.rows },
  );
});
const activeSupplierSites = computed(() => {
  const result: { project: string; invoiced: number; paid: number; unpaid: number; invoiceCount: number; pct: number }[] = [];
  for (const s of siteSummary.value.sites) {
    const match = s.suppliers.find(sup => sup.supplier === activeSupplierName.value);
    if (match) {
      result.push({
        project: s.project,
        invoiced: match.invoiced,
        paid: match.paid,
        unpaid: match.unpaid,
        invoiceCount: match.invoiceCount,
        pct: Math.round(match.progressPct),
      });
    }
  }
  return result;
});
const supDetailTab = shallowRef<'all' | 'invoices' | 'payments'>('all');
const supDetailTimeline = computed(() => {
  const act = activeSupplierActivity.value;
  if (!act) return [];
  const items: {
    id: string;
    date: string;
    kind: 'inv' | 'pay';
    site: string;
    desc: string;
    invoiceAmt: number | null;
    payAmt: number | null;
    statusTone: string;
    statusLabel: string;
    invoiceKey?: string;
    payment?: PaymentRow;
  }[] = [];
  if (supDetailTab.value !== 'payments') {
    for (const inv of act.invoices) {
      const st = inv.unpaid <= 0.01 ? { t: 'o', l: '已支付' } : inv.paid > 0 ? { t: 'w', l: '部分支付' } : { t: 'n', l: '待付款' };
      items.push({
        id: 'inv:' + inv.key,
        date: inv.entry.date || '',
        kind: 'inv',
        site: projectNames(inv.entry) || '未指定工地',
        desc: inv.entry.number || inv.key,
        invoiceAmt: inv.invoiced,
        payAmt: null,
        statusTone: st.t,
        statusLabel: st.l,
        invoiceKey: inv.key,
      });
    }
  }
  if (supDetailTab.value !== 'invoices') {
    for (const pay of act.payments) {
      items.push({
        id: 'pay:' + pay.id,
        date: pay.date || '',
        kind: 'pay',
        site: recordDisplayProject(pay),
        desc: [pay.payer, effectivePaymentMethod(pay)].filter(Boolean).join(' · ') || '付款',
        invoiceAmt: null,
        payAmt: act.paymentAmounts.get(pay.id) ?? (Number(pay.total) || 0),
        statusTone: pay.evidenceHash || pay.evidenceName ? 'o' : 'n',
        statusLabel: pay.evidenceHash || pay.evidenceName ? '回单' : '无回单',
        payment: pay,
      });
    }
  }
  return items.sort((a, b) => b.date.localeCompare(a.date));
});

const newAliasText = shallowRef('');
const addingAlias = shallowRef(false);
function saveSupplierAlias() {
  const sup = activeSupplierProfile.value;
  const text = newAliasText.value.trim();
  if (!sup || !text) { addingAlias.value = false; return; }
  const aliases = [...new Set([...(sup.aliases || []), text])];
  saveSuppliers(supplierStore.list.map(s => (s.id === sup.id ? { ...s, aliases } : s)));
  newAliasText.value = '';
  addingAlias.value = false;
  toast(`已添加别名「${text}」`);
}

/* ---- 年份详情 ---- */
const yearDetailSite = shallowRef('');
const yearDetailMonth = shallowRef('');
const yearDetailGroups = computed(() => {
  const prefix = `${activeYear.value}-`;
  const list = projectInvoices.value.filter(({ entry, projects }) =>
    String(entry.date || '').startsWith(prefix) &&
    (!yearDetailSite.value || projects.includes(yearDetailSite.value)) &&
    (!yearDetailMonth.value || String(entry.date || '').slice(5, 7) === yearDetailMonth.value)
  );
  const byMonth = new Map<string, typeof list>();
  for (const item of list) {
    const m = String(item.entry.date || '').slice(5, 7) || '00';
    const arr = byMonth.get(m) || [];
    arr.push(item);
    byMonth.set(m, arr);
  }
  return [...byMonth.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([m, rows]) => ({
      month: m,
      label: m === '00' ? '未知月份' : `${Number(m)} 月`,
      rows,
      total: rows.reduce((s, r) => s + Math.round((Number(r.entry.total) || 0) * 100), 0) / 100,
    }));
});

/* ---- 快速登记工程付款弹窗 ---- */
const regPayOpen = shallowRef(false);
const regForm = reactive({
  date: new Date().toISOString().slice(0, 10),
  seller: '',
  project: directory.projects[0] || '',
  buyer: directory.buyers[0] || '',
  payer: '公司账户',
  paymentMethod: '银行转账',
  amount: '',
  note: '',
});
async function submitRegPayment() {
  if (!regForm.seller.trim() || !(Number(regForm.amount) > 0)) {
    toastWarn('请填写分供方和实付金额');
    return;
  }
  try {
    const rec = buildDailyBookkeepingRecord({
      kind: 'site_expense',
      date: regForm.date,
      seller: regForm.seller.trim(),
      project: regForm.project,
      buyer: regForm.buyer,
      payer: regForm.payer,
      paymentMethod: regForm.paymentMethod,
      amount: regForm.amount,
      note: regForm.note,
      invoiceState: 'pending',
    });
    savePayments([rec, ...paymentStore.rows]);
    await flushLocalData();
    regPayOpen.value = false;
    regForm.seller = '';
    regForm.amount = '';
    regForm.note = '';
    toast('已登记工程付款');
  } catch (err) {
    toastError(err instanceof Error ? err.message : String(err));
  }
}

/* ---- 导航与操作 ---- */
function toggleMode(mode: 'site' | 'supplier' | 'year' | 'missing') {
  stageTab.value = 'invoices';
  drillMode.value = drillMode.value === mode ? 'time' : mode;
}

function openSiteDetail(project: string) {
  activeSiteName.value = project;
  siteDetailSupplier.value = '';
  siteDetailStatus.value = '全部';
  stageTab.value = 'invoices';
  drillMode.value = 'site-detail';
}

function openSupplierDetail(name: string) {
  activeSupplierName.value = name;
  supDetailTab.value = 'all';
  stageTab.value = 'invoices';
  drillMode.value = 'supplier-detail';
}

function openYearDetail(year: number) {
  activeYear.value = year;
  yearDetailSite.value = '';
  yearDetailMonth.value = '';
  stageTab.value = 'invoices';
  drillMode.value = 'year-detail';
}

function handleMissingAction(item: MissingMaterialItem) {
  if (item.category === 'missing_original') {
    selectedInvoiceKey.value = item.targetKey;
  } else if (item.category === 'missing_receipt' || item.category === 'awaiting_invoice') {
    const found = paymentStore.rows.find(r => r.id === item.targetKey);
    if (found) openRecordDrawer(found);
  } else if (item.category === 'incomplete_supplier') {
    emit('open-supplier', item.targetKey);
  }
}

function exportInvoiceCsv(rows: typeof filteredInvoices.value, filename: string) {
  if (!rows.length) { toastWarn('当前没有可导出的发票'); return; }
  const head = ['开票日期', '发票号', '分供方', '工地', '价税合计', '已付', '待付', '支付状态'].join(',');
  const body = rows.map(r => [
    r.entry.date || '', r.entry.number || r.key, r.entry.seller || '', projectNames(r.entry) || '未指定工地',
    r.entry.total ?? 0, r.state.paid, r.state.balance, r.state.badge.label,
  ].map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
  downloadBytes(new TextEncoder().encode('\uFEFF' + head + '\n' + body), filename, 'text/csv;charset=utf-8');
  toast(`已导出 ${filename}`);
}

function openRecordDrawer(record: PaymentRow) {
  if (!record?.id) return;
  activeRecordId.value = record.id;
  drawerOpen.value = true;
}

function saveDrawerRecord(updated: PaymentRow, onError: (message: string) => void) {
  try {
    savePayments(paymentStore.rows.map(r => (r.id === updated.id ? { ...updated } : r)));
  } catch (error) {
    onError('保存失败：' + (error instanceof Error ? error.message : String(error)));
  }
}

async function deleteDrawerRecord(record: PaymentRow) {
  if (!record) return;
  const ok = await requestConfirmation(
    '删除付款记录',
    `确认删除「${record.date || ''} ${record.seller || ''} ¥${formatMoney(record.total)}」吗？`,
    '确认删除'
  );
  if (!ok) return;
  drawerOpen.value = false;
  savePayments(paymentStore.rows.filter(r => r.id !== record.id));
  toastInfo('已删除该笔付款记录');
}

async function handleImportCommit(entries: PaymentBatchEntry[]) {
  if (savingImport.value) return;
  savingImport.value = true;
  try {
    const keepDrafts = importStudioRef.value?.hasRemainingDrafts(new Set(entries.map(e => e.record.id)));
    const next = new Map(paymentStore.rows.map(r => [r.id, r]));
    let additions = 0;
    const jobs = [];
    for (const { record, attachments, existing } of entries) {
      const prior = next.get(record.id);
      if (Boolean(prior) !== existing || prior?.linkedLedgerKey || prior?.duplicateOf || prior?.supplementOnly) {
        throw new Error('付款记录有变动，请重新核对');
      }
      const plan = attachments.map(({ candidate, kind, omit }) => ({
        hash: candidate.hash,
        name: candidate.file.name,
        kind,
        omit,
      }));
      const merge = (items?: PaymentSelection[]) => [...new Map([...(items || []), ...plan].map(p => [p.hash, p])).values()];
      const row = prior || record;
      next.set(
        record.id,
        plan.length
          ? { ...row, evidenceConfirmed: prior?.evidenceConfirmed ?? false, evidenceSelection: merge(row.evidenceSelection), pendingCopies: merge(row.pendingCopies) }
          : row
      );
      if (!prior) additions++;
      jobs.push(...attachments.map(a => ({ ...a, id: record.id })));
    }
    savePayments([...next.values()]);
    let failed = 0;
    for (const job of jobs) {
      try {
        const current = paymentStore.rows.find(r => r.id === job.id);
        if (!current) continue;
        const changes = await linkPaymentFile(current, job.candidate, job.kind);
        const hasVoucher = job.kind === '付款凭证' || Boolean(changes.evidenceHash);
        savePayments(
          paymentStore.rows.map(r =>
            r.id === job.id
              ? {
                  ...r,
                  ...changes,
                  pendingCopies: r.pendingCopies?.filter(p => p.hash !== job.candidate.hash),
                  evidenceConfirmed: hasVoucher ? true : r.evidenceConfirmed,
                }
              : r
          )
        );
      } catch {
        failed++;
      }
    }
    await flushLocalData();
    if (!keepDrafts && !failed) {
      importStudioRef.value?.reset();
      stageTab.value = 'ledger';
    }
    toast(
      `入库完成：新增 ${additions} 笔，关联 ${jobs.length - failed} 份凭证。` +
      (failed ? `${failed} 份原件待补存，可再次确认入库。` : keepDrafts ? '其余凭证草稿可继续核对。' : '已切回付款台账。')
    );
  } catch (err) {
    toastError(err instanceof Error ? err.message : String(err));
  } finally {
    savingImport.value = false;
  }
}

async function openExternalFilesOrRecord(files?: File[], id?: string) {
  if (files?.length) {
    stageTab.value = 'import';
    await nextTick();
    return importStudioRef.value?.prepare(files);
  }
  if (id) {
    stageTab.value = 'ledger';
    const found = paymentStore.rows.find(r => r.id === id);
    if (found) {
      if (paymentBook(found) !== 'project') allBooks.value = true;
      openRecordDrawer(found);
    }
  }
}

defineExpose({ openExternalFilesOrRecord });

function pillTone(tone: string) {
  if (tone === 'ok' || tone === 'success') return 'o';
  if (tone === 'warn' || tone === 'warning') return 'w';
  if (tone === 'danger' || tone === 'error') return 'e';
  if (tone === 'brand') return 'a';
  return 'n';
}

const topSiteHint = computed(() => {
  const top = siteSummary.value.sites[0];
  return top ? `${top.project}开票最多 ¥${formatMoney(top.invoiced)}` : '暂无开票记录';
});
const topUnpaidSupHint = computed(() => {
  const top = [...supplierRows.value].sort((a, b) => b.unpaid - a.unpaid)[0];
  return top && top.unpaid > 0 ? `待付最多：${top.name.slice(0, 8)} ¥${formatMoney(top.unpaid)}` : '暂无待付款项';
});
const yearSpanText = computed(() => {
  if (!yearCards.value.length) return String(new Date().getFullYear());
  const min = yearCards.value.at(-1)!.year;
  const max = yearCards.value[0]!.year;
  return min === max ? String(max) : `${min} – ${max}`;
});
const curYearSummary = computed(() => {
  const cur = yearCards.value.find(y => y.isCurrent) || yearCards.value[0];
  return cur ? `${cur.year} 年收票 ${cur.count} 张 ¥${formatMoney(cur.total)}` : '暂无年份数据';
});
</script>

<template>
  <div class="v4-page" :class="{ fill: stageTab === 'import' }">
    <ConfirmAction v-if="confirmation" :request="confirmation" @answer="answerConfirmation" />

    <UiTabsParts.Root :model-value="stageTab" class="flex min-h-0 flex-1 flex-col" style="gap:var(--gap)" @update:model-value="setStage">
      <header class="ph">
        <span class="hic"><AppIcon name="payment" :size="22" /></span>
        <div>
          <h1>工程付款管理</h1>
          <p>{{ stageDesc }}</p>
        </div>
        <UiTabsParts.List class="ptabs" label="工作阶段切换">
          <UiTabsParts.Item value="invoices">收票登记</UiTabsParts.Item>
          <UiTabsParts.Item value="ledger">
            付款管理<b v-if="pendingPayCount">{{ pendingPayCount }}</b>
          </UiTabsParts.Item>
          <UiTabsParts.Item value="import">导入清单与配图核对</UiTabsParts.Item>
        </UiTabsParts.List>
        <div class="sp1"></div>
        <div class="acts">
          <button
            v-if="stageTab === 'invoices' && drillMode === 'site-detail'"
            type="button"
            class="v4-btn"
            @click="emit('open-archive-site', activeSiteName)"
          >
            <AppIcon name="external" :size="16" />在费用汇总中查看
          </button>
          <button
            v-if="stageTab === 'invoices' && drillMode === 'supplier-detail' && activeSupplierProfile"
            type="button"
            class="v4-btn"
            @click="emit('open-supplier', activeSupplierProfile.id)"
          >
            <AppIcon name="edit" :size="16" />编辑档案
          </button>
          <button v-if="stageTab !== 'import'" type="button" class="v4-btn p" @click="regPayOpen = true">
            <AppIcon name="plus" :size="16" />登记付款
          </button>
        </div>
      </header>

      <!-- Tab 1: 收票登记 -->
      <UiTabsParts.Panel value="invoices" class="stage-panel" style="gap:var(--gap)">
        <!-- 4 张模式卡（在顶层模式显示） -->
        <div v-if="!['site-detail', 'supplier-detail', 'year-detail'].includes(drillMode)" class="modes">
          <button type="button" class="mode" :class="{ on: drillMode === 'site' }" @click="toggleMode('site')">
            <span class="mi"><AppIcon name="map" :size="20" /></span>
            <span>
              <span class="lb">按工地</span>
              <div class="v">{{ siteSummary.sites.length }} 个工地</div>
              <div class="sub">{{ topSiteHint }}</div>
            </span>
            <span class="go"><AppIcon name="right" :size="16" /></span>
          </button>
          <button type="button" class="mode" :class="{ on: drillMode === 'supplier' }" @click="toggleMode('supplier')">
            <span class="mi"><AppIcon name="supplier" :size="20" /></span>
            <span>
              <span class="lb">按分供方</span>
              <div class="v">{{ supplierRows.length }} 家</div>
              <div class="sub">{{ topUnpaidSupHint }}</div>
            </span>
            <span class="go"><AppIcon name="right" :size="16" /></span>
          </button>
          <button type="button" class="mode" :class="{ on: drillMode === 'year' }" @click="toggleMode('year')">
            <span class="mi"><AppIcon name="calendarRange" :size="20" /></span>
            <span>
              <span class="lb">按年份</span>
              <div class="v">{{ yearSpanText }}</div>
              <div class="sub">{{ curYearSummary }}</div>
            </span>
            <span class="go"><AppIcon name="right" :size="16" /></span>
          </button>
          <button
            type="button"
            class="mode"
            :class="{ on: drillMode === 'missing', warn: drillMode !== 'missing' && missingCounts.all > 0 }"
            @click="toggleMode('missing')"
          >
            <span class="mi"><AppIcon name="alert" :size="20" /></span>
            <span>
              <span class="lb">按资料补充</span>
              <div class="v">{{ missingCounts.all }} 项待补</div>
              <div class="sub">缺原件 {{ missingCounts.missing_original }} · 缺回单 {{ missingCounts.missing_receipt }} · 待收票 {{ missingCounts.awaiting_invoice }}</div>
            </span>
            <span class="go"><AppIcon name="right" :size="16" /></span>
          </button>
        </div>

        <!-- 1.1 默认：按时间 -->
        <section v-if="drillMode === 'time'" class="card">
          <div class="ch">
            <div class="crumb"><b>全部工程发票</b><AppIcon name="right" :size="14" />按开票时间倒序</div>
            <span class="sp1"></span>
            <span class="fs12 muted">点击上方卡片切换为按工地 / 分供方 / 年份查看</span>
          </div>
          <div class="sortbar">
            <input v-model="invoiceSearch" type="search" class="in sr" style="width:220px;height:34px" placeholder="票号、分供方" />
            <select v-model="invoiceProject" class="sel" style="width:140px;height:34px" aria-label="筛选收票工地">
              <option value="">全部工地</option>
              <option v-for="name in invoiceProjects" :key="name" :value="name">{{ name }}</option>
            </select>
            <select v-model="invoiceSeller" class="sel" style="width:160px;height:34px" aria-label="筛选分供方">
              <option value="">全部分供方</option>
              <option v-for="name in invoiceSellers" :key="name" :value="name">{{ name }}</option>
            </select>
            <select v-model="invoiceStatus" class="sel" style="width:140px;height:34px" aria-label="筛选支付状态">
              <option value="全部">全部支付状态</option>
              <option>未支付</option>
              <option>部分支付</option>
              <option>已支付</option>
            </select>
            <span class="sp1"></span>
            <button type="button" class="v4-btn s" @click="exportInvoiceCsv(filteredInvoices, '工程发票清单.csv')">
              <AppIcon name="download" :size="15" />导出当前清单
            </button>
          </div>
          <div style="overflow:auto">
            <table v-if="invoicePaged.total" class="v4-table">
              <thead>
                <tr>
                  <th><button type="button" class="sorth" :class="{ on: invoiceSortKey === 'date' }" @click="toggleInvSort('date')">开票日期 <AppIcon :name="invoiceSortKey === 'date' ? (invoiceSortAsc ? 'up' : 'down') : 'sort'" :size="13" /></button></th>
                  <th>发票号</th>
                  <th><button type="button" class="sorth" :class="{ on: invoiceSortKey === 'seller' }" @click="toggleInvSort('seller')">分供方 <AppIcon :name="invoiceSortKey === 'seller' ? (invoiceSortAsc ? 'up' : 'down') : 'sort'" :size="13" /></button></th>
                  <th>工地</th>
                  <th class="n"><button type="button" class="sorth" :class="{ on: invoiceSortKey === 'total' }" @click="toggleInvSort('total')">价税合计 <AppIcon :name="invoiceSortKey === 'total' ? (invoiceSortAsc ? 'up' : 'down') : 'sort'" :size="13" /></button></th>
                  <th class="n">已付</th>
                  <th class="n">待付</th>
                  <th>支付状态</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="{ key, entry, state } in invoicePaged.items" :key="key" style="cursor:pointer" @click="selectedInvoiceKey = key">
                  <td>{{ entry.date || '—' }}</td>
                  <td class="mono">{{ entry.number || key }}</td>
                  <td @click.stop>
                    <button type="button" class="lk" @click="openSupplierDetail(entry.seller || '')">
                      {{ entry.seller || '—' }}<AppIcon name="right" :size="13" />
                    </button>
                  </td>
                  <td><span class="cap site"><AppIcon name="map" :size="12" />{{ projectNames(entry) || '未指定工地' }}</span></td>
                  <td class="n">¥{{ formatMoney(entry.total) }}</td>
                  <td class="n soft">¥{{ formatMoney(state.paid) }}</td>
                  <td class="n" :style="state.balance > 0 ? 'color:var(--wn)' : ''">¥{{ formatMoney(state.balance) }}</td>
                  <td><span class="pill" :class="pillTone(state.badge.tone)"><i></i>{{ state.badge.label }}</span></td>
                </tr>
              </tbody>
            </table>
            <PaymentLedgerEmpty v-else title="当前没有匹配的工程发票" description="工程公账的发票可在历史进项台账中导入或划分。" />
          </div>
          <div class="pager2">
            <span class="tot">
              <span>票面合计<b>¥{{ formatMoney(invTotals.face) }}</b></span>
              <span>已付<b>¥{{ formatMoney(invTotals.paid) }}</b></span>
              <span class="w">待付<b>¥{{ formatMoney(invTotals.unpaid) }}</b></span>
              <span class="muted">共 {{ invoicePaged.total }} 张</span>
            </span>
            <span class="pgn">
              每页
              <select v-model.number="invoicePageSize" class="sel" style="width:74px;height:30px" aria-label="每页发票数">
                <option v-for="size in [20, 50, 100]" :key="size" :value="size">{{ size }}</option>
              </select>
              <button type="button" class="v4-btn s" :disabled="invoicePaged.page <= 1" @click="invoicePage = invoicePaged.page - 1">上一页</button>
              <span class="mono">{{ invoicePaged.page }} / {{ invoicePaged.totalPages }}</span>
              <button type="button" class="v4-btn s" :disabled="invoicePaged.page >= invoicePaged.totalPages" @click="invoicePage = invoicePaged.page + 1">下一页</button>
            </span>
          </div>
        </section>

        <!-- 1.2 按工地 -->
        <section v-else-if="drillMode === 'site'" class="card">
          <div class="ch">
            <div class="crumb"><button type="button" @click="drillMode = 'time'">全部工程发票</button><AppIcon name="right" :size="14" /><b>按工地</b></div>
            <span class="sp1"></span>
            <input v-model="siteSearch" type="search" class="in sr" style="width:220px;height:34px" placeholder="搜索工地" />
          </div>
          <div style="overflow:auto">
            <table class="v4-table">
              <thead>
                <tr>
                  <th>工地</th>
                  <th class="n">合作分供方</th>
                  <th class="n">发票</th>
                  <th class="n">票面合计</th>
                  <th class="n">已付</th>
                  <th class="n">待付</th>
                  <th style="width:180px">付款进度</th>
                  <th>最近开票</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="s in siteRows" :key="s.project" style="cursor:pointer" @click="openSiteDetail(s.project)">
                  <td><span class="lk"><AppIcon name="map" :size="14" />{{ s.project }}</span></td>
                  <td class="n">{{ s.suppliers.length }} 家</td>
                  <td class="n">{{ s.invoiceCount }} 张</td>
                  <td class="n">¥{{ formatMoney(s.invoiced) }}</td>
                  <td class="n soft">¥{{ formatMoney(s.paid) }}</td>
                  <td class="n" :style="s.unpaid > 0 ? 'color:var(--wn)' : ''">¥{{ formatMoney(s.unpaid) }}</td>
                  <td>
                    <div class="row" style="gap:8px">
                      <div class="prog" style="flex:1"><i :style="{ width: Math.min(100, s.progressPct) + '%', background: s.progressPct >= 100 ? '#10b981' : '' }"></i></div>
                      <span class="mono fs12 soft" style="width:36px">{{ Math.round(s.progressPct) }}%</span>
                    </div>
                  </td>
                  <td class="soft">{{ s.latestDate }}</td>
                  <td><button type="button" class="v4-btn s g" @click.stop="openSiteDetail(s.project)">查看清单 <AppIcon name="right" :size="14" /></button></td>
                </tr>
                <tr v-if="!siteRows.length"><td colspan="9" class="empty">暂无工地开票数据</td></tr>
              </tbody>
            </table>
          </div>
          <div class="pager2">
            <span class="tot">
              <span>{{ siteRows.length }} 个工地合计<b>¥{{ formatMoney(siteSummary.totals.invoiced) }}</b></span>
              <span>已付<b>¥{{ formatMoney(siteSummary.totals.paid) }}</b></span>
              <span class="w">待付<b>¥{{ formatMoney(siteSummary.totals.unpaid) }}</b></span>
            </span>
          </div>
        </section>

        <!-- 1.3 工地详情 -->
        <template v-else-if="drillMode === 'site-detail'">
          <div class="crumb">
            <button type="button" @click="drillMode = 'time'">全部工程发票</button><AppIcon name="right" :size="14" />
            <button type="button" @click="drillMode = 'site'">按工地</button><AppIcon name="right" :size="14" />
            <b>{{ activeSiteName }}</b>
          </div>
          <div class="dhead">
            <span class="avt"><AppIcon name="map" :size="26" /></span>
            <div>
              <h2>{{ activeSiteName }}</h2>
              <div class="row fs12 soft" style="margin-top:6px">
                <span class="pill a">{{ directory.projectMeta?.[activeSiteName]?.status || '在建' }}</span>
                <span v-if="directory.projectMeta?.[activeSiteName]?.startDate">{{ directory.projectMeta[activeSiteName]?.startDate }} 起 ·</span>
                <span>{{ activeSiteRow?.suppliers.length || 0 }} 家分供方</span>
                <span v-if="directory.projectMeta?.[activeSiteName]?.defaultBuyer">· 购买方：{{ directory.projectMeta[activeSiteName]?.defaultBuyer }}</span>
              </div>
            </div>
            <div class="facts">
              <div>发票<b>{{ activeSiteRow?.invoiceCount || 0 }} 张</b></div>
              <div>票面合计<b>¥{{ formatMoney(activeSiteRow?.invoiced || 0) }}</b></div>
              <div>已付<b>¥{{ formatMoney(activeSiteRow?.paid || 0) }}</b></div>
              <div>待付<b style="color:var(--wn)">¥{{ formatMoney(activeSiteRow?.unpaid || 0) }}</b></div>
            </div>
          </div>
          <section class="card">
            <div class="sortbar">
              <span class="fs12 soft">排序</span>
              <div class="segline" style="width:260px">
                <button type="button" :class="{ on: siteDetailSort === 'seller' }" @click="siteDetailSort = 'seller'">分供方</button>
                <button type="button" :class="{ on: siteDetailSort === 'date' }" @click="siteDetailSort = 'date'">日期 ↓</button>
                <button type="button" :class="{ on: siteDetailSort === 'total' }" @click="siteDetailSort = 'total'">金额</button>
              </div>
              <select v-model="siteDetailSupplier" class="sel" style="width:170px;height:34px">
                <option value="">全部分供方（{{ activeSiteRow?.suppliers.length || 0 }}）</option>
                <option v-for="sup in (activeSiteRow?.suppliers || [])" :key="sup.supplier" :value="sup.supplier">{{ sup.supplier }}</option>
              </select>
              <select v-model="siteDetailStatus" class="sel" style="width:140px;height:34px">
                <option value="全部">全部支付状态</option>
                <option>未支付</option><option>部分支付</option><option>已支付</option>
              </select>
              <span class="sp1"></span>
              <button type="button" class="v4-btn s" @click="exportInvoiceCsv(siteDetailInvoices, `${activeSiteName}_发票清单.csv`)">
                <AppIcon name="download" :size="15" />导出本工地清单
              </button>
            </div>
            <div style="overflow:auto">
              <table class="v4-table">
                <thead>
                  <tr><th>开票日期</th><th>发票号</th><th>分供方</th><th class="n">价税合计</th><th class="n">已付</th><th class="n">待付</th><th>支付状态</th></tr>
                </thead>
                <tbody>
                  <tr v-for="{ key, entry, state } in siteDetailInvoices" :key="key" style="cursor:pointer" @click="selectedInvoiceKey = key">
                    <td>{{ entry.date || '—' }}</td>
                    <td class="mono">{{ entry.number || key }}</td>
                    <td @click.stop><button type="button" class="lk" @click="openSupplierDetail(entry.seller || '')">{{ entry.seller || '—' }}<AppIcon name="right" :size="13" /></button></td>
                    <td class="n">¥{{ formatMoney(entry.total) }}</td>
                    <td class="n soft">¥{{ formatMoney(state.paid) }}</td>
                    <td class="n" :style="state.balance > 0 ? 'color:var(--wn)' : ''">¥{{ formatMoney(state.balance) }}</td>
                    <td><span class="pill" :class="pillTone(state.badge.tone)"><i></i>{{ state.badge.label }}</span></td>
                  </tr>
                  <tr v-if="!siteDetailInvoices.length"><td colspan="7" class="empty">该工地暂无匹配发票</td></tr>
                </tbody>
              </table>
            </div>
          </section>
        </template>

        <!-- 1.4 按分供方 -->
        <section v-else-if="drillMode === 'supplier'" class="card">
          <div class="ch">
            <div class="crumb"><button type="button" @click="drillMode = 'time'">全部工程发票</button><AppIcon name="right" :size="14" /><b>按分供方</b></div>
            <span class="sp1"></span>
            <input v-model="supSearch" type="search" class="in sr" style="width:220px;height:34px" placeholder="搜索分供方" />
          </div>
          <div style="overflow:auto">
            <table class="v4-table">
              <thead>
                <tr><th>分供方</th><th>合作工地</th><th class="n">发票</th><th class="n">票面合计</th><th class="n">已付</th><th class="n">待付</th><th>档案</th><th></th></tr>
              </thead>
              <tbody>
                <tr v-for="sup in supplierRows" :key="sup.name" style="cursor:pointer" @click="openSupplierDetail(sup.name)">
                  <td><span class="lk">{{ sup.name }}<AppIcon name="right" :size="13" /></span></td>
                  <td>
                    <div class="row" style="gap:4px;flex-wrap:wrap">
                      <span v-for="s in sup.sites.slice(0, 3)" :key="s" class="cap site"><AppIcon name="map" :size="12" />{{ s }}</span>
                    </div>
                  </td>
                  <td class="n">{{ sup.invoiceCount }} 张</td>
                  <td class="n">¥{{ formatMoney(sup.invoiced) }}</td>
                  <td class="n soft">¥{{ formatMoney(sup.paid) }}</td>
                  <td class="n" :style="sup.unpaid > 0 ? 'color:var(--wn)' : ''">¥{{ formatMoney(sup.unpaid) }}</td>
                  <td><span class="pill" :class="sup.badge.tone">{{ sup.badge.label }}</span></td>
                  <td><button type="button" class="v4-btn s g" @click.stop="openSupplierDetail(sup.name)">款项详情 <AppIcon name="right" :size="14" /></button></td>
                </tr>
                <tr v-if="!supplierRows.length"><td colspan="8" class="empty">暂无分供方数据</td></tr>
              </tbody>
            </table>
          </div>
          <div class="pager2">
            <span class="tot">
              <span>{{ supplierRows.length }} 家合计<b>¥{{ formatMoney(siteSummary.totals.invoiced) }}</b></span>
              <span>已付<b>¥{{ formatMoney(siteSummary.totals.paid) }}</b></span>
              <span class="w">待付<b>¥{{ formatMoney(siteSummary.totals.unpaid) }}</b></span>
            </span>
          </div>
        </section>

        <!-- 1.5 分供方详情 -->
        <template v-else-if="drillMode === 'supplier-detail'">
          <div class="crumb">
            <button type="button" @click="drillMode = 'time'">全部工程发票</button><AppIcon name="right" :size="14" />
            <button type="button" @click="drillMode = 'supplier'">按分供方</button><AppIcon name="right" :size="14" />
            <b>{{ activeSupplierName }}</b>
          </div>
          <div class="dhead">
            <span class="avt">{{ activeSupplierName.slice(0, 1) || '供' }}</span>
            <div>
              <h2>{{ activeSupplierName }}</h2>
              <div class="row fs12 soft" style="margin-top:6px">
                <span v-if="activeSupplierProfile?.type" class="pill a">{{ activeSupplierProfile.type }}</span>
                <span v-if="activeSupplierProfile?.aliases?.length">别名：{{ activeSupplierProfile.aliases.join(' · ') }}</span>
              </div>
            </div>
            <div class="facts">
              <div>发票<b>{{ activeSupplierActivity?.invoices.length || 0 }} 张</b></div>
              <div>合作工地<b>{{ activeSupplierSites.length }} 个</b></div>
              <div>累计开票<b>¥{{ formatMoney(activeSupplierActivity?.totalInvoiced || 0) }}</b></div>
              <div>已付<b>¥{{ formatMoney(activeSupplierActivity?.totalPaid || 0) }}</b></div>
              <div>待付<b style="color:var(--wn)">¥{{ formatMoney(activeSupplierActivity?.unpaidBalance || 0) }}</b></div>
            </div>
          </div>
          <div class="sdetail">
            <div class="col" style="gap:var(--gap)">
              <section class="card">
                <div class="ch"><h3>合作工地</h3><small>点击工地跳到该工地清单</small></div>
                <div class="cb">
                  <div class="sitecards">
                    <button v-for="s in activeSupplierSites" :key="s.project" type="button" class="sitecard" @click="openSiteDetail(s.project)">
                      <div class="row"><AppIcon name="map" :size="15" /><b>{{ s.project }}</b><span class="sp1"></span><AppIcon name="right" :size="14" /></div>
                      <div class="mono" style="font-size:18px;font-weight:700">¥{{ formatMoney(s.invoiced) }}</div>
                      <div class="row" style="gap:8px;width:100%"><div class="prog" style="flex:1"><i :style="{ width: Math.min(100, s.pct) + '%', background: s.pct >= 100 ? '#10b981' : '' }"></i></div><span class="mono fs12 soft">{{ s.pct }}%</span></div>
                      <div class="fs12 muted">{{ s.invoiceCount }} 张 · {{ s.unpaid > 0 ? `待付 ¥${formatMoney(s.unpaid)}` : '已付清' }}</div>
                    </button>
                    <div class="sitecard" style="border-style:dashed;color:var(--tx3);justify-content:center;align-items:center">共 {{ activeSupplierSites.length }} 个工地</div>
                  </div>
                </div>
              </section>

              <section class="card">
                <div class="ch">
                  <div class="tgrp">
                    <button type="button" :class="{ on: supDetailTab === 'all' }" @click="supDetailTab = 'all'">款项明细</button>
                    <button type="button" :class="{ on: supDetailTab === 'invoices' }" @click="supDetailTab = 'invoices'">发票 {{ activeSupplierActivity?.invoices.length || 0 }}</button>
                    <button type="button" :class="{ on: supDetailTab === 'payments' }" @click="supDetailTab = 'payments'">付款 {{ activeSupplierActivity?.payments.length || 0 }}</button>
                  </div>
                </div>
                <div style="overflow:auto">
                  <table class="v4-table">
                    <thead><tr><th>日期</th><th>类型</th><th>工地</th><th>票号 / 付款方式</th><th class="n">发票金额</th><th class="n">付款金额</th><th>状态</th></tr></thead>
                    <tbody>
                      <tr v-for="item in supDetailTimeline" :key="item.id" style="cursor:pointer" @click="item.invoiceKey ? (selectedInvoiceKey = item.invoiceKey) : item.payment && openRecordDrawer(item.payment)">
                        <td>{{ item.date || '—' }}</td>
                        <td><span class="vk" :class="item.kind"><AppIcon :name="item.kind === 'inv' ? 'receipt' : 'wallet'" :size="13" />{{ item.kind === 'inv' ? '发票' : '付款' }}</span></td>
                        <td><span class="cap site"><AppIcon name="map" :size="12" />{{ item.site }}</span></td>
                        <td class="mono">{{ item.desc }}</td>
                        <td class="n">{{ item.invoiceAmt != null ? `¥${formatMoney(item.invoiceAmt)}` : '—' }}</td>
                        <td class="n" :style="item.payAmt != null ? 'color:var(--ok)' : ''">{{ item.payAmt != null ? `¥${formatMoney(item.payAmt)}` : '—' }}</td>
                        <td><span class="pill" :class="item.statusTone">{{ item.statusLabel }}</span></td>
                      </tr>
                      <tr v-if="!supDetailTimeline.length"><td colspan="7" class="empty">暂无往来明细</td></tr>
                    </tbody>
                  </table>
                </div>
              </section>
            </div>

            <aside class="card">
              <div class="ch">
                <h3>档案信息</h3>
                <span class="sp1"></span>
                <button v-if="activeSupplierProfile" type="button" class="lk fs12" @click="emit('open-supplier', activeSupplierProfile.id)">
                  在分供方库打开<AppIcon name="external" :size="13" />
                </button>
              </div>
              <div class="cb col" style="gap:16px">
                <dl class="kv">
                  <div class="w"><dt>统一社会信用代码</dt><dd class="mono">{{ activeSupplierProfile?.taxNo || '—' }}</dd></div>
                  <div class="w"><dt>开户行</dt><dd>{{ activeSupplierProfile?.bank || '—' }}</dd></div>
                  <div class="w"><dt>银行账号</dt><dd class="mono">{{ activeSupplierProfile?.bankAccount || '—' }}</dd></div>
                  <div><dt>联系人</dt><dd>{{ activeSupplierProfile?.contact || '—' }}</dd></div>
                  <div><dt>电话</dt><dd class="mono">{{ activeSupplierProfile?.contactPhone || activeSupplierProfile?.phone || '—' }}</dd></div>
                </dl>
                <div v-if="activeSupplierProfile">
                  <div class="fs12 muted" style="margin-bottom:8px">别名（用于识别匹配）</div>
                  <span v-for="al in (activeSupplierProfile.aliases || [])" :key="al" class="alias">{{ al }}</span>
                  <button v-if="!addingAlias" type="button" class="alias" style="border:1px dashed #cbd5e1;background:#fff;cursor:pointer" @click="addingAlias = true">+ 添加</button>
                  <div v-else class="row mt-1">
                    <input v-model="newAliasText" class="in" style="height:30px;font-size:12px" placeholder="输入别名" @keydown.enter="saveSupplierAlias" />
                    <button type="button" class="v4-btn s p" @click="saveSupplierAlias">确定</button>
                  </div>
                </div>
                <div class="note blue"><AppIcon name="link" :size="16" /><span>此卡片与「分供方库」同一份档案，任一处修改都会同步。</span></div>
              </div>
            </aside>
          </div>
        </template>

        <!-- 1.6 按年份 -->
        <div v-else-if="drillMode === 'year'" class="ycards">
          <div v-for="yc in yearCards" :key="yc.year" class="ycard" :class="{ cur: yc.isCurrent }">
            <div class="row">
              <span class="yr">{{ yc.year }}</span>
              <span v-if="yc.isCurrent" class="pill a">本年</span>
              <span class="sp1"></span>
              <button type="button" class="v4-btn s" @click="openYearDetail(yc.year)">查看明细 <AppIcon name="right" :size="14" /></button>
            </div>
            <div class="row" style="align-items:flex-end">
              <div><div class="fs12 soft">收票合计</div><div class="big">¥{{ formatMoney(yc.total) }}</div></div>
              <span class="sp1"></span>
              <div style="text-align:right"><div class="fs12 soft">发票</div><b class="mono" style="font-size:18px">{{ yc.count }} 张</b></div>
            </div>
            <div>
              <div class="minibars">
                <i v-for="(h, idx) in yc.monthlyBars" :key="idx" :style="{ height: h + '%' }" :class="{ hi: h > 70 }"></i>
              </div>
              <div class="row fs11 muted" style="justify-content:space-between;margin-top:4px"><span>1月</span><span>6月</span><span>12月</span></div>
            </div>
            <div class="sitelist">
              <div class="row fs12 soft" style="justify-content:space-between"><span>工地</span><span>收票 / 已付笔数</span></div>
              <div v-for="st in yc.topSites" :key="st.name" class="r">
                <span class="row" style="gap:6px"><AppIcon name="map" :size="13" />{{ st.name }}</span>
                <span class="mono fs12 soft">{{ st.invoiceCount }} / {{ st.paidCount }}</span>
                <div class="bar"><i :style="{ width: st.pct + '%' }"></i></div>
              </div>
            </div>
          </div>
          <div v-if="!yearCards.length" class="card empty" style="grid-column:1/-1">暂无年份收票数据</div>
        </div>

        <!-- 1.7 年份详情 -->
        <template v-else-if="drillMode === 'year-detail'">
          <div class="crumb">
            <button type="button" @click="drillMode = 'time'">全部工程发票</button><AppIcon name="right" :size="14" />
            <button type="button" @click="drillMode = 'year'">按年份</button><AppIcon name="right" :size="14" />
            <b>{{ activeYear }} 年</b>
          </div>
          <section class="card">
            <div class="sortbar">
              <select v-model="yearDetailSite" class="sel" style="width:150px;height:34px">
                <option value="">全部工地</option>
                <option v-for="s in invoiceProjects" :key="s" :value="s">{{ s }}</option>
              </select>
              <select v-model="yearDetailMonth" class="sel" style="width:120px;height:34px">
                <option value="">全部月份</option>
                <option v-for="m in 12" :key="m" :value="String(m).padStart(2, '0')">{{ m }} 月</option>
              </select>
            </div>
            <template v-for="grp in yearDetailGroups" :key="grp.month">
              <div class="row fs12" style="padding:10px 20px;background:#f8fafc;border-block:1px solid var(--bd2)">
                <b style="font-size:13px">{{ grp.label }}</b>
                <span class="muted">{{ grp.rows.length }} 张</span>
                <span class="sp1"></span>
                <span class="mono b">¥{{ formatMoney(grp.total) }}</span>
              </div>
              <div style="overflow:auto">
                <table class="v4-table">
                  <tbody>
                    <tr v-for="{ key, entry, state } in grp.rows" :key="key" style="cursor:pointer" @click="selectedInvoiceKey = key">
                      <td style="width:110px">{{ entry.date }}</td>
                      <td class="mono" style="width:140px">{{ entry.number || key }}</td>
                      <td>{{ entry.seller || '—' }}</td>
                      <td><span class="cap site"><AppIcon name="map" :size="12" />{{ projectNames(entry) || '未指定工地' }}</span></td>
                      <td class="n">¥{{ formatMoney(entry.total) }}</td>
                      <td class="n soft">¥{{ formatMoney(state.paid) }}</td>
                      <td class="n" :style="state.balance > 0 ? 'color:var(--wn)' : ''">¥{{ formatMoney(state.balance) }}</td>
                      <td><span class="pill" :class="pillTone(state.badge.tone)"><i></i>{{ state.badge.label }}</span></td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </template>
            <div v-if="!yearDetailGroups.length" class="empty">该年份暂无工程发票</div>
          </section>
        </template>

        <!-- 1.8 资料补充 -->
        <section v-else-if="drillMode === 'missing'" class="card">
          <div class="ch" style="flex-wrap:wrap">
            <div class="crumb"><button type="button" @click="drillMode = 'time'">全部工程发票</button><AppIcon name="right" :size="14" /><b>资料补充</b></div>
            <span class="sp1"></span>
            <div class="segline" style="width:460px">
              <button type="button" :class="{ on: missingCatFilter === 'all' }" @click="missingCatFilter = 'all'">全部 {{ missingCounts.all }}</button>
              <button type="button" :class="{ on: missingCatFilter === 'missing_original' }" @click="missingCatFilter = 'missing_original'">缺原件 {{ missingCounts.missing_original }}</button>
              <button type="button" :class="{ on: missingCatFilter === 'missing_receipt' }" @click="missingCatFilter = 'missing_receipt'">缺回单 {{ missingCounts.missing_receipt }}</button>
              <button type="button" :class="{ on: missingCatFilter === 'awaiting_invoice' }" @click="missingCatFilter = 'awaiting_invoice'">待收票 {{ missingCounts.awaiting_invoice }}</button>
              <button type="button" :class="{ on: missingCatFilter === 'incomplete_supplier' }" @click="missingCatFilter = 'incomplete_supplier'">档案不全 {{ missingCounts.incomplete_supplier }}</button>
            </div>
          </div>
          <div style="overflow:auto">
            <table class="v4-table">
              <thead><tr><th>缺失项</th><th>对象</th><th>工地</th><th class="n">金额</th><th>说明</th><th></th></tr></thead>
              <tbody>
                <tr v-for="m in filteredMissing" :key="m.id">
                  <td><span class="row" style="gap:8px"><span class="st" :class="m.tone"><AppIcon :name="m.tone === 'idle' ? 'user' : 'alert'" :size="12" /></span><b>{{ m.label }}</b></span></td>
                  <td>{{ m.object }}</td>
                  <td><span class="cap site"><AppIcon name="map" :size="12" />{{ m.site }}</span></td>
                  <td class="n">{{ m.amount == null ? '—' : `¥${formatMoney(m.amount)}` }}</td>
                  <td class="soft fs12">{{ m.description }}</td>
                  <td><button type="button" class="v4-btn s l" @click="handleMissingAction(m)">{{ m.actionLabel }}</button></td>
                </tr>
                <tr v-if="!filteredMissing.length"><td colspan="6" class="empty">当前没有待补充资料项</td></tr>
              </tbody>
            </table>
          </div>
          <div class="pager2">
            <span class="tot">
              <span>待补 <b>{{ filteredMissing.length }}</b> 项</span>
              <span class="w">涉及金额<b>¥{{ formatMoney(missingAmountTotal) }}</b></span>
            </span>
          </div>
        </section>
      </UiTabsParts.Panel>

      <!-- Tab 2: 付款管理 -->
      <UiTabsParts.Panel value="ledger" class="stage-panel" style="gap:var(--gap)">
        <section class="card">
          <div class="sortbar" style="flex-wrap:wrap">
            <div class="segline" style="width:420px">
              <button type="button" :class="{ on: statusFilter === '全部' }" @click="statusFilter = '全部'">全部</button>
              <button type="button" :class="{ on: statusFilter === '待核销' }" @click="statusFilter = '待核销'">待核销 {{ pendingVerifyCount }}</button>
              <button type="button" :class="{ on: statusFilter === '部分支付' }" @click="statusFilter = '部分支付'">部分支付</button>
              <button type="button" :class="{ on: statusFilter === '已支付' }" @click="statusFilter = '已支付'">已支付</button>
              <button type="button" :class="{ on: statusFilter === '待补凭证' }" @click="statusFilter = '待补凭证'">待补凭证 {{ pendingVoucherCount }}</button>
            </div>
            <select v-model="projectFilter" class="sel" style="width:140px;height:34px" aria-label="筛选付款工地">
              <option value="">全部工地</option>
              <option v-for="name in projectOptions" :key="name" :value="name">{{ name }}</option>
            </select>
            <input v-model="selectedMonth" type="month" class="in mono" style="width:140px;height:34px" aria-label="筛选月份" />
            <input v-model="searchQuery" type="search" class="in sr" style="width:180px;height:34px" placeholder="搜索付款记录" aria-label="搜索付款记录" />
            <span class="sp1"></span>
            <ExpenseAssignmentImport label="批量导入归属" compact />
            <label class="row fs12 soft" style="cursor:pointer"><input v-model="allBooks" type="checkbox" />查看全部账本</label>
          </div>
          <div style="overflow:auto">
            <table v-if="paged.total" class="v4-table">
              <thead>
                <tr>
                  <th>付款日期</th>
                  <th>付款人 / 方式</th>
                  <th>分供方</th>
                  <th>工地</th>
                  <th class="n">实付</th>
                  <th class="n">已核销</th>
                  <th class="n">待核销</th>
                  <th>凭证</th>
                  <th>核销状态</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="{ record, stats, voucher, status } in paged.items" :key="record.id" style="cursor:pointer" @click="openRecordDrawer(record)">
                  <td>{{ record.date || record.dateRange || '—' }}</td>
                  <td>
                    <span class="cap payer"><AppIcon name="user" :size="12" />{{ record.payer || '未填' }}</span>
                    <span class="s2">{{ effectivePaymentMethod(record) || '—' }}</span>
                  </td>
                  <td @click.stop>
                    <button type="button" class="lk" @click="openSupplierDetail(record.seller || '')">
                      {{ record.seller || '—' }}<AppIcon name="right" :size="13" />
                    </button>
                  </td>
                  <td><span class="cap site"><AppIcon name="map" :size="12" />{{ recordDisplayProject(record) }}</span></td>
                  <td class="n">¥{{ formatMoney(record.total) }}</td>
                  <td class="n soft">¥{{ formatMoney(stats.allocatedTotal) }}</td>
                  <td class="n" :style="stats.remainingPayment > 0 ? 'color:var(--wn)' : ''">¥{{ formatMoney(stats.remainingPayment) }}</td>
                  <td>
                    <span v-if="voucher === '已有凭证'" class="pill o" style="height:22px">回单 / 截图</span>
                    <span v-else-if="voucher === '现金免凭'" class="pill n" style="height:22px">现金免凭</span>
                    <span v-else class="cap ghost">待补传</span>
                  </td>
                  <td>
                    <span class="pill" :class="status === '已支付' ? 'o' : status === '部分支付' ? 'w' : 'n'"><i></i>{{ status }}</span>
                  </td>
                </tr>
              </tbody>
            </table>
            <PaymentLedgerEmpty v-else title="当前没有匹配的付款记录" description="可调整筛选条件，或点右上角「登记付款」/「导入清单与配图核对」录入。" />
          </div>
          <div class="pager2">
            <span class="tot">
              <span>实付合计<b>¥{{ formatMoney(payTotals.total) }}</b></span>
              <span>已核销<b>¥{{ formatMoney(payTotals.allocated) }}</b></span>
              <span class="w">待核销<b>¥{{ formatMoney(payTotals.remaining) }}</b></span>
              <span class="muted">共 {{ paged.total }} 笔</span>
            </span>
            <span class="pgn">
              每页
              <select v-model.number="pageSize" class="sel" style="width:74px;height:30px" aria-label="每页付款数">
                <option v-for="size in [20, 50, 100]" :key="size" :value="size">{{ size }}</option>
              </select>
              <button type="button" class="v4-btn s" :disabled="paged.page <= 1" @click="page = paged.page - 1">上一页</button>
              <span class="mono">{{ paged.page }} / {{ paged.totalPages }}</span>
              <button type="button" class="v4-btn s" :disabled="paged.page >= paged.totalPages" @click="page = paged.page + 1">下一页</button>
            </span>
          </div>
        </section>
      </UiTabsParts.Panel>

      <!-- Tab 3: 导入清单与配图核对 -->
      <UiTabsParts.Panel value="import" class="stage-panel">
        <PaymentImportWorkbench
          v-if="stageTab === 'import'"
          ref="importStudio"
          :existing-rows="paymentStore.rows"
          :period="batchPeriod"
          :saving="savingImport"
          @commit="handleImportCommit"
          @error="toastWarn($event)"
        >
          <template #tools>
            <label class="row fs12 soft nowrap">
              <span>清单期间</span>
              <input v-model="batchPeriod" class="in" style="width:150px;height:34px" placeholder="如：2026年四季度" />
            </label>
          </template>
        </PaymentImportWorkbench>
      </UiTabsParts.Panel>
    </UiTabsParts.Root>

    <!-- 快速登记工程付款弹窗 -->
    <UiModal.Root v-model="regPayOpen">
      <UiModal.Content class="v4-scope reg-pay-modal">
        <div class="ch">
          <h3>登记工程付款</h3>
          <span class="sp1"></span>
          <UiModal.Close class="v4-btn g s ico"><AppIcon name="close" :size="16" /></UiModal.Close>
        </div>
        <div class="cb fg">
          <label class="f">付款日期<V4DateInput v-model="regForm.date" label="付款日期" /></label>
          <label class="f">实付金额<input v-model="regForm.amount" type="number" step=".01" class="in mono" placeholder="0.00" /></label>
          <label class="f w">分供方<input v-model="regForm.seller" list="reg-pay-suppliers" class="in" placeholder="输入或选择分供方" /><datalist id="reg-pay-suppliers"><option v-for="s in supplierStore.list" :key="s.id" :value="s.name" /></datalist></label>
          <label class="f w">使用工地<V4SiteCombobox v-model="regForm.project" placeholder="搜索工地档案" /></label>
          <label class="f">付款账户 / 人<input v-model="regForm.payer" class="in" /></label>
          <label class="f">付款方式<select v-model="regForm.paymentMethod" class="sel"><option v-for="m in directory.paymentMethods" :key="m" :value="m">{{ m }}</option></select></label>
          <label class="f w">归属公司<input v-model="regForm.buyer" list="reg-pay-buyers" class="in" /><datalist id="reg-pay-buyers"><option v-for="b in directory.buyers" :key="b" :value="b" /></datalist></label>
          <label class="f w">备注<input v-model="regForm.note" class="in" placeholder="可选" /></label>
        </div>
        <div class="dock">
          <button type="button" class="v4-btn g" @click="regPayOpen = false">取消</button>
          <span class="sp1"></span>
          <button type="button" class="v4-btn p" @click="submitRegPayment">确认登记</button>
        </div>
      </UiModal.Content>
    </UiModal.Root>

    <UiModal.Root :model-value="!!selectedInvoice" @update:model-value="value => { if (!value) selectedInvoiceKey = '' }">
      <UiModal.Content class="ui-dialog ledger-detail-dialog z-51 flex flex-col overflow-hidden w-[92vw] max-w-[1280px] h-[86vh]">
        <UiModal.Title class="sr-only">发票详情</UiModal.Title>
        <InvoiceLedgerDetail
          v-if="selectedInvoice"
          :key="selectedInvoice.key"
          :entry="selectedInvoice"
          :version="invoiceStore.attachmentVersion"
          @select-entry="selectedInvoiceKey = $event"
          @close="selectedInvoiceKey = ''"
        />
      </UiModal.Content>
    </UiModal.Root>

    <BookkeepingDetailDrawer
      v-model:open="drawerOpen"
      :record="activeRecord"
      @save="saveDrawerRecord"
      @delete="deleteDrawerRecord"
    />
  </div>
</template>

<style scoped>
.stage-panel:not([hidden]) {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.sortbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 20px;
  border-bottom: 1px solid var(--bd2);
}
.lk {
  color: var(--a-d);
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 0;
  background: transparent;
  padding: 0;
  cursor: pointer;
  font: inherit;
}
.lk:hover { text-decoration: underline; }
.sdetail {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 340px;
  gap: var(--gap);
}
.sitecards {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.sitecard {
  border: 1px solid var(--bd);
  border-radius: 12px;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: #fff;
  text-align: left;
  cursor: pointer;
  transition: .15s;
}
.sitecard:hover { border-color: var(--a-l); background: var(--a-t); }
.reg-pay-modal {
  position: fixed;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: min(520px, 92vw);
  z-index: 61;
  background: #fff;
  border-radius: 16px;
  box-shadow: 0 30px 80px -20px #0f172a80;
  overflow: hidden;
  outline: none;
}
@media (max-width: 1080px) {
  .sdetail { grid-template-columns: 1fr; }
  .sitecards { grid-template-columns: repeat(2, 1fr); }
}
</style>
