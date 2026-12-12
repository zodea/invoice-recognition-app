<script setup lang="ts">
import { computed, reactive, ref, shallowRef, watch } from 'vue';
import AppIcon from '../components/AppIcon.vue';
import SiteSummaryDetail from '../components/SiteSummaryDetail.vue';
import ArchiveMergeDialog from '../components/ArchiveMergeDialog.vue';
import V4DateInput from '../components/v4/V4DateInput.vue';
import V4SiteCombobox from '../components/v4/V4SiteCombobox.vue';
import { summarizeBuyerReconciliation, summarizeSiteReconciliation } from '../lib/site-reconciliation';
import { paymentInvoiceLinkStore } from '../lib/payment-invoice-links';
import { supplierStore } from '../lib/supplier-directory';
import { renameArchiveEntry } from '../lib/archive-cascade.ts';
import { collectExpenseSummarySources } from '../lib/ledger-metrics.ts';
import type { ExpenseBasis } from '../lib/payment-invoice-links.ts';
import { notifyArchiveRemoval } from '../lib/archive-feedback.ts';
import { useConfirmation } from '../composables/useConfirmation.ts';
import {
  addArchiveAlias,
  deleteArchive,
  directory,
  purgeDeletedArchives,
  removeArchiveAlias,
  resolveArchiveName,
  restoreArchive,
  saveDirectory,
} from '../lib/expense-directory.ts';
import { invoiceStore } from '../invoiceStore.ts';
import { dailyJournalStore } from '../lib/daily-journal-store.ts';
import { paymentStore } from '../lib/payment-store.ts';
import { expenseSummary } from '../lib/expense-summary.ts';
import { formatMoney } from '../lib/format.ts';
import { flushLocalData } from '../lib/local-data.ts';
import { isInflowPayment } from '../lib/bookkeeping.ts';
import { store as deliveryStore } from '../store.ts';
import { toast, toastError, toastInfo, toastWarn } from '../lib/toast.ts';
import { archiveKinds } from '../lib/directory-merge.ts';
import type { DirectoryKind } from '../lib/expense-types';
import type { ExpenseSource, SummaryGroup } from '../components/expense-presentation';

const props = withDefaults(defineProps<{ initialSite?: string }>(), { initialSite: '' });
const emit = defineEmits<{
  'inspect-buyers': [];
  'open-bookkeeping-site': [project: string];
}>();

const { confirmation, requestConfirmation, answerConfirmation } = useConfirmation();

type MainTab = 'overview' | 'maintain' | 'alias';
const tab = shallowRef<MainTab>('overview');
const activeSiteDetail = shallowRef('');

watch(() => props.initialSite, site => {
  if (site) {
    tab.value = 'overview';
    activeSiteDetail.value = site;
  }
}, { immediate: true });

const tabSubtitle = computed(() => ({
  overview: '按工地查看开票与实付，逐级展开到分供方与单据',
  maintain: '工地、购买方、报销人等基础档案集中维护，改名自动同步到全部记录',
  alias: '按工地与费用归属汇总，维护别名映射',
}[tab.value]));

const resolvers = {
  resolveBuyer: (name: string) => resolveArchiveName('buyers', name),
  resolveProject: (name: string) => resolveArchiveName('projects', name),
};

/* ==================== 工地对账总览 ==================== */
const reconciliation = computed(() =>
  summarizeSiteReconciliation(invoiceStore.ledger, paymentStore.rows, paymentInvoiceLinkStore.rows, {
    ...resolvers,
    suppliers: supplierStore.list,
    journals: dailyJournalStore.rows,
  })
);
const buyerReconciliation = computed(() =>
  summarizeBuyerReconciliation(invoiceStore.ledger, paymentStore.rows, paymentInvoiceLinkStore.rows, {
    ...resolvers,
    journals: dailyJournalStore.rows,
  })
);
const workerJournalStats = computed(() => {
  let totalCents = 0;
  let unreimbCents = 0;
  for (const r of dailyJournalStore.rows) {
    if (isInflowPayment(r) || r.transferredPaymentId) continue;
    const c = Math.round((Number(r.total) || 0) * 100);
    totalCents += c;
    if (r.reimbursement !== '已报销') unreimbCents += c;
  }
  return { total: totalCents / 100, unreimb: unreimbCents / 100 };
});

const overviewSearch = shallowRef('');
const expandedSites = reactive(new Set<string>());
const filteredOverviewSites = computed(() => {
  const q = overviewSearch.value.trim().toLowerCase();
  return reconciliation.value.sites.filter(s =>
    !q || s.project.toLowerCase().includes(q) || s.suppliers.some(sup => sup.supplier.toLowerCase().includes(q))
  );
});
const maxSiteInvoiced = computed(() => Math.max(1, ...reconciliation.value.sites.map(s => s.invoiced)));
const activeSiteObj = computed(() => reconciliation.value.sites.find(s => s.project === activeSiteDetail.value) || null);

const attentionItems = computed(() => {
  const alerts: { tone: 'wn' | 'er' | 'idle'; text: string; value: string; action?: () => void }[] = [];
  for (const s of reconciliation.value.sites) {
    if (s.invoiced > 0 && s.paid <= 0) {
      alerts.push({
        tone: 'er',
        text: `${s.project} · ${s.invoiceCount} 张发票全部未付`,
        value: `¥${formatMoney(s.invoiced)}`,
        action: () => { activeSiteDetail.value = s.project; },
      });
    }
  }
  const missingBuyerSites = directory.projects.filter(p => !directory.projectMeta?.[p]?.defaultBuyer);
  if (missingBuyerSites.length) {
    alerts.push({
      tone: 'idle',
      text: `${missingBuyerSites.length} 个工地未设置默认购买方`,
      value: '去档案维护 ›',
      action: () => { tab.value = 'maintain'; maintainCat.value = 'projects'; },
    });
  }
  return alerts.slice(0, 5);
});

function toggleSiteExpand(project: string) {
  if (expandedSites.has(project)) expandedSites.delete(project);
  else expandedSites.add(project);
}

/* ==================== 档案维护 (3 栏) ==================== */
type MaintainCat = DirectoryKind | 'aliases' | 'rules' | 'trash';
const maintainCat = shallowRef<MaintainCat>('projects');
const maintainSearch = shallowRef('');
const selectedArchive = shallowRef('');
const addingItem = shallowRef(false);
const newItemName = shallowRef('');
const mergeOpen = shallowRef(false);

const navGroups = computed(() => [
  {
    title: '基础档案',
    items: [
      { id: 'projects' as MaintainCat, icon: 'map', label: '工地', count: directory.projects.length },
      { id: 'buyers' as MaintainCat, icon: 'building', label: '购买方公司', count: directory.buyers.length },
      { id: 'allocations' as MaintainCat, icon: 'tag', label: '费用归属', count: directory.allocations.length },
      { id: 'people' as MaintainCat, icon: 'user', label: '报销人 / 经办人', count: directory.people.length },
    ],
  },
  {
    title: '常用选项',
    items: [
      { id: 'paymentMethods' as MaintainCat, icon: 'wallet', label: '付款方式', count: directory.paymentMethods.length },
      { id: 'purposes' as MaintainCat, icon: 'list', label: '常用用途', count: directory.purposes.length },
      { id: 'tags' as MaintainCat, icon: 'tag', label: '自定义标签', count: directory.tags.length },
    ],
  },
  {
    title: '识别与匹配',
    items: [
      { id: 'aliases' as MaintainCat, icon: 'merge', label: '别名映射', count: directory.aliases.length },
      { id: 'rules' as MaintainCat, icon: 'supplier', label: '厂家归属规则', count: directory.rules.length },
    ],
  },
  {
    title: '其他',
    items: [
      { id: 'trash' as MaintainCat, icon: 'trash', label: '回收站', count: directory.deletedArchives.length },
    ],
  },
]);

const isDirectoryKind = (cat: MaintainCat): cat is DirectoryKind =>
  ['projects', 'buyers', 'allocations', 'people', 'paymentMethods', 'purposes', 'tags'].includes(cat);

const currentCatLabel = computed(() =>
  navGroups.value.flatMap(g => g.items).find(i => i.id === maintainCat.value)?.label || '档案'
);

const maintainList = computed(() => {
  if (!isDirectoryKind(maintainCat.value)) return [];
  const q = maintainSearch.value.trim().toLowerCase();
  const list = directory[maintainCat.value];
  return list.filter(name => {
    if (!q) return true;
    const aliases = directory.aliases.filter(a => a.kind === maintainCat.value && a.target === name).map(a => a.name);
    return [name, ...aliases].some(s => s.toLowerCase().includes(q));
  });
});

watch([maintainCat, maintainList], () => {
  if (isDirectoryKind(maintainCat.value)) {
    if (!maintainList.value.includes(selectedArchive.value)) {
      selectedArchive.value = maintainList.value[0] || '';
    }
  } else {
    selectedArchive.value = '';
  }
}, { immediate: true });

/* ---- 编辑器状态 ---- */
const editName = shallowRef('');
const editProjectMeta = reactive({ status: '在建' as '在建' | '收尾' | '已完工', startDate: '', defaultBuyer: '', leader: '', address: '' });
const editBuyerMeta = reactive({ taxNo: '', shortName: '', accountBook: 'project' as 'project' | 'personal', sheetName: '' });
const editPersonMeta = reactive({ role: '报销人' as '报销人' | '经办人', defaultMethod: '微信', defaultProject: '', account: '', active: true });
const inlineAliasInput = shallowRef('');
const addingInlineAlias = shallowRef(false);

watch([selectedArchive, maintainCat], () => {
  editName.value = selectedArchive.value;
  addingInlineAlias.value = false;
  inlineAliasInput.value = '';
  if (maintainCat.value === 'projects' && selectedArchive.value) {
    const m = directory.projectMeta?.[selectedArchive.value] || {};
    editProjectMeta.status = m.status || '在建';
    editProjectMeta.startDate = m.startDate || '';
    editProjectMeta.defaultBuyer = m.defaultBuyer || '';
    editProjectMeta.leader = m.leader || '';
    editProjectMeta.address = m.address || '';
  } else if (maintainCat.value === 'buyers' && selectedArchive.value) {
    const m = directory.buyerMeta?.[selectedArchive.value] || {};
    editBuyerMeta.taxNo = m.taxNo || '';
    editBuyerMeta.shortName = m.shortName || '';
    editBuyerMeta.accountBook = m.accountBook || 'project';
    editBuyerMeta.sheetName = m.sheetName || '';
  } else if (maintainCat.value === 'people' && selectedArchive.value) {
    const m = directory.peopleMeta?.[selectedArchive.value] || {};
    editPersonMeta.role = m.role || '报销人';
    editPersonMeta.defaultMethod = m.defaultMethod || '微信';
    editPersonMeta.defaultProject = m.defaultProject || '';
    editPersonMeta.account = m.account || '';
    editPersonMeta.active = m.active !== false;
  }
}, { immediate: true });

const selectedAliases = computed(() => {
  if (maintainCat.value !== 'projects' && maintainCat.value !== 'buyers') return [];
  return directory.aliases.filter(a => a.kind === maintainCat.value && a.target === selectedArchive.value);
});

const selectedRefCounts = computed(() => {
  const name = selectedArchive.value;
  if (!name || !isDirectoryKind(maintainCat.value)) return { invoices: 0, payments: 0, journals: 0, partitions: 0 };
  const invoices = Object.values(invoiceStore.ledger).filter(e =>
    (maintainCat.value === 'projects' && (e.project === name || e.projectAllocations?.some(p => p.project === name))) ||
    (maintainCat.value === 'buyers' && e.buyer === name) ||
    (maintainCat.value === 'people' && (e.payer === name || e.reimburser === name || e.expenseOwner === name)) ||
    (maintainCat.value === 'allocations' && e.allocation === name)
  ).length;
  const payments = paymentStore.rows.filter(r =>
    (maintainCat.value === 'projects' && r.project === name) ||
    (maintainCat.value === 'buyers' && r.buyer === name) ||
    (maintainCat.value === 'people' && r.payer === name)
  ).length;
  const journals = dailyJournalStore.rows.filter(r =>
    (maintainCat.value === 'projects' && r.project === name) ||
    (maintainCat.value === 'buyers' && r.buyer === name) ||
    (maintainCat.value === 'people' && r.payer === name)
  ).length;
  const partitions = maintainCat.value === 'projects' ? deliveryStore.partitions.filter(p => p.name === name).length : 0;
  return { invoices, payments, journals, partitions };
});

function addArchiveNow() {
  if (!isDirectoryKind(maintainCat.value)) return;
  const val = newItemName.value.trim();
  if (!val) { addingItem.value = false; return; }
  if (directory[maintainCat.value].includes(val)) { toastWarn('该档案已存在'); return; }
  try {
    saveDirectory({
      ...directory,
      [maintainCat.value]: [...directory[maintainCat.value], val],
      deletedArchives: directory.deletedArchives.filter(r => r.kind !== maintainCat.value || r.value !== val),
    });
    selectedArchive.value = val;
    newItemName.value = '';
    addingItem.value = false;
    toast(`已新增${archiveKinds[maintainCat.value]}「${val}」`);
  } catch (err) {
    toastError('保存失败：' + (err instanceof Error ? err.message : String(err)));
  }
}

async function saveSelectedArchive() {
  if (!isDirectoryKind(maintainCat.value) || !selectedArchive.value) return;
  const kind = maintainCat.value;
  let currentName = selectedArchive.value;
  const nextName = editName.value.trim();
  if (!nextName) { toastWarn('名称不能为空'); return; }

  try {
    let renamedCounts: ReturnType<typeof renameArchiveEntry> | null = null;
    if (nextName !== currentName) {
      const ok = await requestConfirmation('重命名' + archiveKinds[kind], `将“${currentName}”改为“${nextName}”？全部关联记录将同步更新。`, '确认重命名');
      if (!ok) return;
      renamedCounts = renameArchiveEntry(kind, currentName, nextName);
      currentName = nextName;
      selectedArchive.value = nextName;
    }
    if (kind === 'projects') {
      saveDirectory({ ...directory, projectMeta: { ...(directory.projectMeta || {}), [currentName]: { ...editProjectMeta } } });
    } else if (kind === 'buyers') {
      saveDirectory({ ...directory, buyerMeta: { ...(directory.buyerMeta || {}), [currentName]: { ...editBuyerMeta } } });
    } else if (kind === 'people') {
      saveDirectory({ ...directory, peopleMeta: { ...(directory.peopleMeta || {}), [currentName]: { ...editPersonMeta } } });
    }
    await flushLocalData();
    if (renamedCounts) {
      toast(`已重命名，同步更新 ${renamedCounts.updatedInvoices} 张发票、${renamedCounts.updatedPayments} 笔付款、${renamedCounts.updatedJournals} 笔速记、${renamedCounts.updatedSuppliers} 家分供方。`);
    } else {
      toast('已保存档案修改');
    }
  } catch (err) {
    toastError(err instanceof Error ? err.message : String(err));
  }
}

async function deleteSelectedArchive() {
  if (!isDirectoryKind(maintainCat.value) || !selectedArchive.value) return;
  const kind = maintainCat.value;
  const val = selectedArchive.value;
  const ok = await requestConfirmation('删除' + archiveKinds[kind], `将「${val}」移入回收站？原记录保留，可随时恢复。`, '确认删除');
  if (!ok) return;
  try {
    deleteArchive(kind, val);
    notifyArchiveRemoval(kind, val);
    await flushLocalData();
  } catch (err) {
    toastError(err instanceof Error ? err.message : String(err));
  }
}

function addInlineAlias() {
  if ((maintainCat.value !== 'projects' && maintainCat.value !== 'buyers') || !selectedArchive.value) return;
  const name = inlineAliasInput.value.trim();
  if (!name) { addingInlineAlias.value = false; return; }
  try {
    addArchiveAlias({ kind: maintainCat.value, name, target: selectedArchive.value });
    inlineAliasInput.value = '';
    addingInlineAlias.value = false;
    toast(`已添加别名「${name}」`);
  } catch (err) {
    toastError(err instanceof Error ? err.message : String(err));
  }
}

function editSiteFromDetail(project: string) {
  activeSiteDetail.value = '';
  tab.value = 'maintain';
  maintainCat.value = 'projects';
  selectedArchive.value = project;
}

/* ==================== 费用汇总与别名 ==================== */
const expenseBasis = ref<ExpenseBasis>('paid');
const groupBy = ref<'both' | 'project' | 'allocation'>('both');
const bySeller = ref(false);
const sources = computed(() => collectExpenseSummarySources(invoiceStore.ledger, paymentStore.rows, dailyJournalStore.rows, expenseBasis.value));
const variances = computed(() => {
  let count = 0, declared = 0, adjusted = 0, differingInvoices = 0;
  for (const source of sources.value) if (source.kind === 'invoice') {
    count += source.declaredCount;
    declared += source.declaredCents;
    adjusted += source.varianceCents;
    if (source.varianceCents) differingInvoices++;
  }
  return { count, declared, adjusted, differingInvoices };
});
const signedMoney = (cents: number) => (cents < 0 ? '−' : cents > 0 ? '+' : '') + '¥' + formatMoney(Math.abs(cents) / 100);
const excludedInvoiceCount = computed(() => Object.keys(invoiceStore.ledger).length - sources.value.filter(row => row.kind === 'invoice').length);
const entries = computed(() => sources.value.map(row => row.entry));
const summaryOptions = computed(() => ({ ...resolvers, groupBy: groupBy.value, projectFilter: '', allocationFilter: '' }));
const summary = computed(() => expenseSummary(entries.value, bySeller.value, summaryOptions.value));
const summaryTotals = computed(() => ({
  total: summary.value.reduce((s, r) => s + r.total, 0),
  reimbursed: summary.value.reduce((s, r) => s + r.reimbursed, 0),
}));

const detailGroup = ref<SummaryGroup | null>(null);
const groupKey = (record: SummaryGroup) => JSON.stringify([record.buyer, record.project, record.allocation, record.seller]);
const detailSources = computed<ExpenseSource[]>(() => {
  if (!detailGroup.value) return [];
  const key = groupKey(detailGroup.value);
  return sources.value.flatMap(row => {
    const group = expenseSummary([row.entry], bySeller.value, summaryOptions.value).find(g => groupKey(g) === key);
    const original = row.kind === 'invoice' ? invoiceStore.ledger[row.key]! : row.entry;
    return group ? [{ ...row, entry: original, groupedCents: group.cents, reimbursedCents: group.reimbursedCents }] : [];
  });
});

const newAliasKind = shallowRef<'projects' | 'buyers'>('projects');
const newAliasName = shallowRef('');
const newAliasTarget = shallowRef('');
function submitNewAlias() {
  try {
    addArchiveAlias({ kind: newAliasKind.value, name: newAliasName.value.trim(), target: newAliasTarget.value });
    newAliasName.value = '';
    toast('已新增别名映射');
  } catch (err) {
    toastError(err instanceof Error ? err.message : String(err));
  }
}

function siteStat(project: string) {
  return reconciliation.value.sites.find(s => s.project === project);
}
function buyerStat(buyer: string) {
  return buyerReconciliation.value.find(b => b.buyer === buyer);
}
function personStat(person: string) {
  let count = 0; let cents = 0;
  for (const r of [...dailyJournalStore.rows, ...paymentStore.rows]) {
    if (r.payer === person && !isInflowPayment(r)) { count++; cents += Math.round((Number(r.total) || 0) * 100); }
  }
  return { count, total: cents / 100 };
}
</script>

<template>
  <div class="v4-page" :class="{ fill: tab === 'maintain' && !detailGroup }">
    <ConfirmAction :request="confirmation" @answer="answerConfirmation" />
    <ExpenseSummaryDetails v-if="detailGroup" :group="detailGroup" :sources="detailSources" @close="detailGroup = null" />

    <template v-else>
      <header class="ph">
        <span class="hic"><AppIcon name="building" :size="22" /></span>
        <div>
          <h1>费用汇总与档案</h1>
          <p>{{ tabSubtitle }}</p>
        </div>
        <div class="ptabs" role="tablist" aria-label="基础档案视图">
          <button type="button" role="tab" :aria-selected="tab === 'overview'" :class="{ on: tab === 'overview' }" @click="tab = 'overview'; activeSiteDetail = ''">工地对账总览</button>
          <button type="button" role="tab" :aria-selected="tab === 'maintain'" :class="{ on: tab === 'maintain' }" @click="tab = 'maintain'">档案维护</button>
          <button type="button" role="tab" :aria-selected="tab === 'alias'" :class="{ on: tab === 'alias' }" @click="tab = 'alias'">费用汇总与别名</button>
        </div>
        <div class="sp1"></div>
        <div class="acts">
          <DirectoryTransfer compact />
        </div>
      </header>

      <!-- Tab 1: 工地对账总览 / 工地汇总详情 -->
      <template v-if="tab === 'overview'">
        <SiteSummaryDetail
          v-if="activeSiteObj"
          :site="activeSiteObj"
          @back="activeSiteDetail = ''"
          @edit-archive="editSiteFromDetail"
          @open-bookkeeping="emit('open-bookkeeping-site', $event)"
        />
        <template v-else>
          <div class="kpis">
            <div class="kpi sm hl">
              <div class="lb">累计开票（应付）</div>
              <div class="v">¥{{ formatMoney(reconciliation.totals.invoiced) }}</div>
              <div class="sub">{{ reconciliation.totals.siteCount }} 个工地 · {{ reconciliation.totals.supplierCount }} 家分供方</div>
            </div>
            <div class="kpi sm">
              <div class="lb">累计实付</div>
              <div class="v">¥{{ formatMoney(reconciliation.totals.paid) }}</div>
              <div class="prog" style="margin-top:8px"><i :style="{ width: Math.min(100, reconciliation.totals.progressPct) + '%' }"></i></div>
            </div>
            <div class="kpi sm">
              <div class="lb">待付余额</div>
              <div class="v" style="color:var(--wn)">¥{{ formatMoney(reconciliation.totals.unpaid) }}</div>
              <div class="sub">含超付 ¥{{ formatMoney(reconciliation.totals.netBalance < 0 ? -reconciliation.totals.netBalance : 0) }}</div>
            </div>
            <div class="kpi sm">
              <div class="lb">工人垫付（速记）</div>
              <div class="v">¥{{ formatMoney(workerJournalStats.total) }}</div>
              <div class="sub">待报销 ¥{{ formatMoney(workerJournalStats.unreimb) }}</div>
            </div>
          </div>

          <div class="ov2">
            <section class="card">
              <div class="ch">
                <h3>各工地开票与实付</h3>
                <span class="sp1"></span>
                <span class="fs12 muted"><span style="color:#2563eb">■</span> 开票　<span style="color:#10b981">■</span> 实付</span>
              </div>
              <div class="cb cmp">
                <div v-for="s in reconciliation.sites.slice(0, 6)" :key="s.project" class="r">
                  <span class="row truncate" style="gap:6px"><AppIcon name="map" :size="13" /><b>{{ s.project }}</b></span>
                  <div class="bars">
                    <i :style="{ width: Math.max(4, Math.round(s.invoiced / maxSiteInvoiced * 100)) + '%', background: '#2563eb' }"></i>
                    <i :style="{ width: Math.max(2, Math.round(s.paid / maxSiteInvoiced * 100)) + '%', background: '#10b981' }"></i>
                  </div>
                  <span class="mono fs12" style="text-align:right">¥{{ formatMoney(s.invoiced) }} / <span style="color:#059669">¥{{ formatMoney(s.paid) }}</span></span>
                </div>
                <div v-if="!reconciliation.sites.length" class="empty">暂无工地对账数据</div>
              </div>
            </section>

            <section class="card">
              <div class="ch"><h3>需要关注</h3></div>
              <div class="cb">
                <div v-for="(item, idx) in attentionItems" :key="idx" class="irow2" style="cursor:pointer" @click="item.action?.()">
                  <span class="st" :class="item.tone"><AppIcon :name="item.tone === 'idle' ? 'user' : 'alert'" :size="12" /></span>
                  <span>{{ item.text }}</span>
                  <b>{{ item.value }}</b>
                </div>
                <div v-if="!attentionItems.length" class="empty" style="padding:20px">暂无异常提醒</div>
              </div>
            </section>
          </div>

          <section class="card">
            <div class="ch">
              <h3>工地 → 分供方</h3>
              <small>点击工地行展开分供方；点「工地汇总」看完整明细</small>
              <span class="sp1"></span>
              <input v-model="overviewSearch" type="search" class="in sr" style="width:200px;height:34px" placeholder="搜索工地或分供方" />
            </div>
            <div style="overflow:auto">
              <table class="v4-table sitetbl">
                <thead><tr><th>工地 / 分供方</th><th class="n">开票笔数</th><th class="n">累计开票</th><th class="n">实付</th><th class="n">待付</th><th style="width:170px">进度</th><th></th></tr></thead>
                <tbody>
                  <template v-for="s in filteredOverviewSites" :key="s.project">
                    <tr :class="{ open: expandedSites.has(s.project) }" style="cursor:pointer" @click="toggleSiteExpand(s.project)">
                      <td>
                        <span class="row" style="gap:8px">
                          <AppIcon :name="expandedSites.has(s.project) ? 'down' : 'right'" :size="14" />
                          <AppIcon name="map" :size="14" />
                          <b>{{ s.project }}</b>
                          <span class="pill n">{{ s.suppliers.length }} 家</span>
                        </span>
                      </td>
                      <td class="n">{{ s.invoiceCount }}</td>
                      <td class="n">¥{{ formatMoney(s.invoiced) }}</td>
                      <td class="n">¥{{ formatMoney(s.paid) }}</td>
                      <td class="n" :style="s.unpaid > 0 ? 'color:var(--wn)' : ''">¥{{ formatMoney(s.unpaid) }}</td>
                      <td>
                        <div class="row" style="gap:8px">
                          <div class="prog" style="flex:1"><i :style="{ width: Math.min(100, s.progressPct) + '%', background: s.progressPct >= 100 ? '#10b981' : '' }"></i></div>
                          <span class="mono fs12 soft">{{ Math.round(s.progressPct) }}%</span>
                        </div>
                      </td>
                      <td @click.stop>
                        <button type="button" class="v4-btn s l" @click="activeSiteDetail = s.project">工地汇总 <AppIcon name="right" :size="14" /></button>
                      </td>
                    </tr>
                    <template v-if="expandedSites.has(s.project)">
                      <tr v-for="sup in s.suppliers" :key="s.project + ':' + sup.supplier" class="child">
                        <td>{{ sup.supplier }}</td>
                        <td class="n">{{ sup.invoiceCount }}</td>
                        <td class="n">¥{{ formatMoney(sup.invoiced) }}</td>
                        <td class="n soft">¥{{ formatMoney(sup.paid) }}</td>
                        <td class="n" :style="sup.unpaid > 0 ? 'color:var(--wn)' : ''">¥{{ formatMoney(sup.unpaid) }}</td>
                        <td>
                          <div class="row" style="gap:8px">
                            <div class="prog" style="flex:1"><i :style="{ width: Math.min(100, sup.progressPct) + '%', background: sup.progressPct >= 100 ? '#10b981' : '' }"></i></div>
                            <span class="mono fs12 soft">{{ Math.round(sup.progressPct) }}%</span>
                          </div>
                        </td>
                        <td></td>
                      </tr>
                    </template>
                  </template>
                  <tr v-if="!filteredOverviewSites.length"><td colspan="7" class="empty">暂无工地对账数据</td></tr>
                </tbody>
              </table>
            </div>
          </section>
        </template>
      </template>

      <!-- Tab 2: 档案维护（三栏） -->
      <div v-else-if="tab === 'maintain'" class="arch">
        <aside class="card catnav">
          <div class="cb" style="padding:10px;overflow:auto">
            <template v-for="g in navGroups" :key="g.title">
              <div class="catgh">{{ g.title }}</div>
              <button
                v-for="item in g.items"
                :key="item.id"
                type="button"
                class="cat"
                :class="{ on: maintainCat === item.id }"
                @click="maintainCat = item.id; addingItem = false"
              >
                <AppIcon :name="item.icon" :size="17" />
                <span>{{ item.label }}</span>
                <b>{{ item.count }}</b>
              </button>
            </template>
          </div>
        </aside>

        <!-- 中栏列表 -->
        <section class="card">
          <div class="ch">
            <h3>{{ currentCatLabel }}</h3>
            <span class="pill n">{{ isDirectoryKind(maintainCat) ? maintainList.length : maintainCat === 'aliases' ? directory.aliases.length : maintainCat === 'rules' ? directory.rules.length : directory.deletedArchives.length }} 项</span>
            <span class="sp1"></span>
            <input v-if="isDirectoryKind(maintainCat)" v-model="maintainSearch" type="search" class="in sr" style="width:190px;height:34px" placeholder="搜索名称或别名" />
            <button v-if="isDirectoryKind(maintainCat)" type="button" class="v4-btn s p" style="height:34px" @click="addingItem = !addingItem">
              <AppIcon name="plus" :size="15" />新增
            </button>
          </div>

          <div v-if="addingItem && isDirectoryKind(maintainCat)" class="row" style="padding:10px 16px;border-bottom:1px solid var(--bd2);background:var(--a-t)">
            <input v-model="newItemName" class="in" style="height:34px" :placeholder="`输入新${currentCatLabel}名称`" @keydown.enter="addArchiveNow" />
            <button type="button" class="v4-btn s p" @click="addArchiveNow">确认新增</button>
            <button type="button" class="v4-btn s g" @click="addingItem = false">取消</button>
          </div>

          <!-- 普通档案列表 -->
          <div v-if="isDirectoryKind(maintainCat)" class="alist" style="flex:1;overflow:auto">
            <div class="ar h">
              <span>名称 / 别名</span>
              <span>{{ maintainCat === 'projects' ? '默认购买方' : maintainCat === 'buyers' ? '简称' : maintainCat === 'people' ? '角色' : '类型' }}</span>
              <span>笔数</span>
              <span>金额</span>
              <span>状态</span>
            </div>
            <button
              v-for="name in maintainList"
              :key="name"
              type="button"
              class="ar"
              :class="{ on: selectedArchive === name }"
              @click="selectedArchive = name"
            >
              <span class="nm">
                <b>{{ name }}</b>
                <small v-if="maintainCat === 'projects' || maintainCat === 'buyers'">
                  {{ directory.aliases.filter(a => a.kind === maintainCat && a.target === name).map(a => a.name).join(' · ') || '—' }}
                </small>
              </span>
              <span class="truncate">
                <template v-if="maintainCat === 'projects'">{{ directory.projectMeta?.[name]?.defaultBuyer || '未设置' }}</template>
                <template v-else-if="maintainCat === 'buyers'">{{ directory.buyerMeta?.[name]?.shortName || '—' }}</template>
                <template v-else-if="maintainCat === 'people'">{{ directory.peopleMeta?.[name]?.role || '报销人' }}</template>
                <template v-else>{{ currentCatLabel }}</template>
              </span>
              <span class="mono">
                <template v-if="maintainCat === 'projects'">{{ siteStat(name)?.invoiceCount || 0 }} 张</template>
                <template v-else-if="maintainCat === 'buyers'">{{ buyerStat(name)?.invoiceCount || 0 }} 张</template>
                <template v-else-if="maintainCat === 'people'">{{ personStat(name).count }} 笔</template>
                <template v-else>—</template>
              </span>
              <span class="mono">
                <template v-if="maintainCat === 'projects'">¥{{ formatMoney(siteStat(name)?.invoiced || 0) }}</template>
                <template v-else-if="maintainCat === 'buyers'">¥{{ formatMoney(buyerStat(name)?.invoiced || 0) }}</template>
                <template v-else-if="maintainCat === 'people'">¥{{ formatMoney(personStat(name).total) }}</template>
                <template v-else>—</template>
              </span>
              <span>
                <span v-if="maintainCat === 'projects'" class="pill a">{{ directory.projectMeta?.[name]?.status || '在建' }}</span>
                <span v-else-if="maintainCat === 'buyers'" class="pill a">{{ directory.buyerMeta?.[name]?.accountBook === 'personal' ? '个人报销' : '工程公账' }}</span>
                <span v-else-if="maintainCat === 'people'" class="pill" :class="directory.peopleMeta?.[name]?.active === false ? 'n' : 'o'">{{ directory.peopleMeta?.[name]?.active === false ? '停用' : '在用' }}</span>
                <span v-else class="pill o">启用</span>
              </span>
            </button>
            <div v-if="!maintainList.length" class="empty">暂无{{ currentCatLabel }}</div>
          </div>

          <!-- 别名映射列表 -->
          <div v-else-if="maintainCat === 'aliases'" style="flex:1;overflow:auto">
            <div class="mapr h"><span>别名</span><span></span><span>标准名</span><span>类型</span><span></span></div>
            <div v-for="al in directory.aliases" :key="al.kind + ':' + al.name" class="mapr">
              <span>{{ al.name }}</span>
              <span class="muted"><AppIcon name="right" :size="14" /></span>
              <span>{{ al.target }}</span>
              <span><span class="pill a">{{ al.kind === 'projects' ? '工地' : '购买方' }}</span></span>
              <button type="button" class="v4-btn s g d" @click="removeArchiveAlias(al)">删除</button>
            </div>
            <div v-if="!directory.aliases.length" class="empty">暂无别名映射</div>
          </div>

          <!-- 厂家归属规则列表 -->
          <div v-else-if="maintainCat === 'rules'" style="flex:1;overflow:auto">
            <table class="v4-table">
              <thead><tr><th>厂家</th><th>购买方</th><th>工地</th><th>归属</th></tr></thead>
              <tbody>
                <tr v-for="(r, idx) in directory.rules" :key="idx">
                  <td><b>{{ r.seller }}</b></td><td>{{ r.buyer }}</td><td>{{ r.project }}</td><td>{{ r.allocation || '指定工地' }}</td>
                </tr>
                <tr v-if="!directory.rules.length"><td colspan="4" class="empty">暂无历史厂家归属规则</td></tr>
              </tbody>
            </table>
          </div>

          <!-- 回收站 -->
          <div v-else style="flex:1;overflow:auto">
            <table class="v4-table">
              <thead><tr><th>类型</th><th>名称</th><th>删除时间</th><th>操作</th></tr></thead>
              <tbody>
                <tr v-for="del in directory.deletedArchives" :key="del.kind + ':' + del.value">
                  <td><span class="pill n">{{ del.kind === 'aliases' ? '别名' : archiveKinds[del.kind] }}</span></td>
                  <td><b>{{ del.value }}</b></td>
                  <td class="fs12 muted">{{ del.deletedAt.slice(0, 16).replace('T', ' ') }}</td>
                  <td>
                    <div class="row" style="gap:6px">
                      <button type="button" class="v4-btn s l" @click="restoreArchive(del.kind, del.value); toast('已恢复档案')">恢复</button>
                      <button type="button" class="v4-btn s g d" @click="purgeDeletedArchives([del]); toastInfo('已永久清理')">清理</button>
                    </div>
                  </td>
                </tr>
                <tr v-if="!directory.deletedArchives.length"><td colspan="4" class="empty">回收站为空</td></tr>
              </tbody>
            </table>
          </div>

          <div class="pager2">
            <span class="fs12 muted">改名会同步更新发票、付款、速记、分供方与送货分区中的引用；删除进入回收站，可恢复。</span>
          </div>
        </section>

        <!-- 右栏编辑器 -->
        <aside class="card edit">
          <template v-if="isDirectoryKind(maintainCat) && selectedArchive">
            <div class="ch">
              <span class="avt" style="width:38px;height:38px;border-radius:11px"><AppIcon :name="maintainCat === 'projects' ? 'map' : maintainCat === 'buyers' ? 'building' : 'user'" :size="18" /></span>
              <div style="min-width:0">
                <h3 class="truncate">{{ selectedArchive }}</h3>
                <small>{{ currentCatLabel }}</small>
              </div>
            </div>

            <div class="cb col" style="gap:16px;overflow:auto;flex:1">
              <!-- 工地编辑器 -->
              <template v-if="maintainCat === 'projects'">
                <div class="fg">
                  <label class="f w">工地名称<input v-model="editName" class="in" /></label>
                  <label class="f">
                    状态
                    <div class="segline">
                      <button v-for="st in (['在建', '收尾', '已完工'] as const)" :key="st" type="button" :class="{ on: editProjectMeta.status === st }" @click="editProjectMeta.status = st">{{ st }}</button>
                    </div>
                  </label>
                  <label class="f">开工日期<V4DateInput v-model="editProjectMeta.startDate" label="开工日期" /></label>
                  <label class="f w">
                    默认购买方
                    <select v-model="editProjectMeta.defaultBuyer" class="sel">
                      <option value="">未设置</option>
                      <option v-for="b in directory.buyers" :key="b" :value="b">{{ b }}</option>
                    </select>
                  </label>
                  <label class="f">负责人<input v-model="editProjectMeta.leader" class="in" placeholder="如：赵东" /></label>
                  <label class="f">地址（选填）<input v-model="editProjectMeta.address" class="in" placeholder="例如：增城区…" /></label>
                </div>
              </template>

              <!-- 购买方编辑器 -->
              <template v-else-if="maintainCat === 'buyers'">
                <div class="fg">
                  <label class="f w">公司全称<input v-model="editName" class="in" /></label>
                  <label class="f w">统一社会信用代码<input v-model="editBuyerMeta.taxNo" class="in mono" placeholder="9144…" /></label>
                  <label class="f">简称<input v-model="editBuyerMeta.shortName" class="in" placeholder="如：瑞航" /></label>
                  <label class="f">
                    账本
                    <select v-model="editBuyerMeta.accountBook" class="sel">
                      <option value="project">工程公账</option>
                      <option value="personal">个人报销</option>
                    </select>
                  </label>
                  <label class="f w">报销表工作表名<input v-model="editBuyerMeta.sheetName" class="in" placeholder="导出报销包时的分表名" /></label>
                </div>
                <button type="button" class="v4-btn" @click="emit('inspect-buyers')"><AppIcon name="search" :size="15" />排查台账购买方</button>
              </template>

              <!-- 报销人编辑器 -->
              <template v-else-if="maintainCat === 'people'">
                <div class="fg">
                  <label class="f">姓名<input v-model="editName" class="in" /></label>
                  <label class="f">
                    角色
                    <div class="segline">
                      <button type="button" :class="{ on: editPersonMeta.role === '报销人' }" @click="editPersonMeta.role = '报销人'">报销人</button>
                      <button type="button" :class="{ on: editPersonMeta.role === '经办人' }" @click="editPersonMeta.role = '经办人'">经办人</button>
                    </div>
                  </label>
                  <label class="f">默认付款方式<select v-model="editPersonMeta.defaultMethod" class="sel"><option v-for="m in directory.paymentMethods" :key="m" :value="m">{{ m }}</option></select></label>
                  <label class="f">默认工地<V4SiteCombobox v-model="editPersonMeta.defaultProject" :allow-create="false" /></label>
                  <label class="f w">常用付款账户<input v-model="editPersonMeta.account" class="in" placeholder="例如：招行 6214 **** 1234" /></label>
                </div>
              </template>

              <!-- 其他类别 -->
              <template v-else>
                <label class="f">名称<input v-model="editName" class="in" /></label>
              </template>

              <!-- 内联别名（工地 & 购买方） -->
              <div v-if="maintainCat === 'projects' || maintainCat === 'buyers'">
                <div class="fs12 soft" style="margin-bottom:8px">别名（识别时自动归到本档案）</div>
                <span v-for="al in selectedAliases" :key="al.name" class="alias">
                  {{ al.name }}
                  <button type="button" class="alias-rm" aria-label="删除别名" @click="removeArchiveAlias(al)">×</button>
                </span>
                <button v-if="!addingInlineAlias" type="button" class="alias" style="border:1px dashed #cbd5e1;background:#fff;cursor:pointer" @click="addingInlineAlias = true">+ 添加别名</button>
                <div v-else class="row mt-1">
                  <input v-model="inlineAliasInput" class="in" style="height:30px;font-size:12px" placeholder="输入别名" @keydown.enter="addInlineAlias" />
                  <button type="button" class="v4-btn s p" @click="addInlineAlias">添加</button>
                </div>
              </div>

              <!-- 引用情况 -->
              <div class="sec">
                <h4 style="margin-bottom:8px"><span class="bar"></span>引用情况</h4>
                <div class="irow2"><AppIcon name="receipt" :size="15" />发票<b>{{ selectedRefCounts.invoices }} 张</b></div>
                <div class="irow2"><AppIcon name="wallet" :size="15" />付款记录<b>{{ selectedRefCounts.payments }} 笔</b></div>
                <div class="irow2"><AppIcon name="book" :size="15" />工人速记<b>{{ selectedRefCounts.journals }} 笔</b></div>
                <div v-if="maintainCat === 'projects'" class="irow2"><AppIcon name="delivery" :size="15" />送货单分区<b>{{ selectedRefCounts.partitions }} 份</b></div>
              </div>

              <!-- 危险操作：合并与删除 -->
              <div class="danger-box">
                <b style="font-size:13px;color:#be123c">危险操作</b>
                <div class="fs12 soft">合并到其他档案：把全部引用改到目标档案，并把本名称记为它的别名。</div>
                <div class="row">
                  <button v-if="directory[maintainCat].length > 1" type="button" class="v4-btn s" @click="mergeOpen = true">
                    <AppIcon name="merge" :size="14" />合并到…
                  </button>
                  <button type="button" class="v4-btn s d" @click="deleteSelectedArchive">
                    <AppIcon name="trash" :size="14" />删除（进回收站）
                  </button>
                </div>
              </div>
            </div>

            <div class="dock">
              <span class="sp1"></span>
              <button type="button" class="v4-btn p" @click="saveSelectedArchive">保存修改</button>
            </div>
          </template>
          <div v-else class="empty" style="flex:1">在左侧选择一项档案进行编辑</div>
        </aside>
      </div>

      <!-- Tab 3: 费用汇总与别名 -->
      <div v-else class="sd">
        <section class="card">
          <div class="ch" style="flex-wrap:wrap">
            <h3>费用汇总</h3>
            <span v-if="variances.count" class="pill w">{{ variances.count }} 笔未红冲差额 · {{ signedMoney(variances.declared) }}</span>
            <span v-if="variances.differingInvoices" class="pill n">{{ variances.differingInvoices }} 张发票实付与票面相差 {{ signedMoney(variances.adjusted) }}</span>
            <span v-if="excludedInvoiceCount" class="pill n">已剔除红冲及作废异常发票 {{ excludedInvoiceCount }} 张</span>
            <span class="sp1"></span>
            <div class="segline" style="width:170px">
              <button type="button" :class="{ on: expenseBasis === 'paid' }" @click="expenseBasis = 'paid'">实付口径</button>
              <button type="button" :class="{ on: expenseBasis === 'invoice' }" @click="expenseBasis = 'invoice'">票面口径</button>
            </div>
            <div class="segline" style="width:240px">
              <button type="button" :class="{ on: groupBy === 'both' }" @click="groupBy = 'both'">工地 + 归属</button>
              <button type="button" :class="{ on: groupBy === 'project' }" @click="groupBy = 'project'">仅工地</button>
              <button type="button" :class="{ on: groupBy === 'allocation' }" @click="groupBy = 'allocation'">仅归属</button>
            </div>
          </div>
          <div style="overflow:auto">
            <table class="v4-table">
              <thead><tr><th>工地</th><th>费用归属</th><th class="n">笔数</th><th class="n">采购 / 费用金额</th><th class="n">已报销</th><th></th></tr></thead>
              <tbody>
                <tr v-for="record in summary" :key="groupKey(record)" style="cursor:pointer" @click="detailGroup = record">
                  <td>
                    <span v-if="record.project && !['未指定工地', '待分配'].includes(record.project)" class="cap site"><AppIcon name="map" :size="12" />{{ record.project }}</span>
                    <span v-else class="cap ghost">{{ record.project || '不限工地' }}</span>
                  </td>
                  <td>{{ record.allocation || '—' }}</td>
                  <td class="n">{{ record.count }}</td>
                  <td class="n">¥{{ formatMoney(record.total) }}</td>
                  <td class="n soft">¥{{ formatMoney(record.reimbursed) }}</td>
                  <td><button type="button" class="lnk fs12" @click.stop="detailGroup = record">明细</button></td>
                </tr>
                <tr v-if="!summary.length"><td colspan="6" class="empty">暂无符合条件的费用记录</td></tr>
              </tbody>
            </table>
          </div>
          <div class="pager2">
            <span class="tot">
              <span>合计<b>¥{{ formatMoney(summaryTotals.total) }}</b></span>
              <span>已报销<b>¥{{ formatMoney(summaryTotals.reimbursed) }}</b></span>
            </span>
            <span class="pgn">
              <ExpenseAssignmentImport label="批量导入归属调整" compact />
            </span>
          </div>
        </section>

        <section class="card">
          <div class="ch">
            <h3>别名映射</h3>
            <span class="pill n">{{ directory.aliases.length }}</span>
          </div>
          <div class="row" style="padding:12px 16px;border-bottom:1px solid var(--bd2);flex-wrap:wrap">
            <select v-model="newAliasKind" class="sel" style="width:92px;height:32px">
              <option value="projects">工地</option>
              <option value="buyers">购买方</option>
            </select>
            <input v-model="newAliasName" class="in" style="flex:1;min-width:100px;height:32px" placeholder="别名" />
            <select v-model="newAliasTarget" class="sel" style="flex:1;min-width:110px;height:32px">
              <option value="">选择标准名…</option>
              <option v-for="t in directory[newAliasKind]" :key="t" :value="t">{{ t }}</option>
            </select>
            <button type="button" class="v4-btn s p" :disabled="!newAliasName.trim() || !newAliasTarget" @click="submitNewAlias">新增</button>
          </div>
          <div style="flex:1;overflow:auto">
            <div class="mapr h"><span>别名</span><span></span><span>标准名</span><span>类型</span><span></span></div>
            <div v-for="al in directory.aliases" :key="al.kind + ':' + al.name" class="mapr">
              <span>{{ al.name }}</span>
              <span class="muted"><AppIcon name="right" :size="14" /></span>
              <span class="truncate">{{ al.target }}</span>
              <span><span class="pill a">{{ al.kind === 'projects' ? '工地' : '购买方' }}</span></span>
              <button type="button" class="v4-btn s g d" @click="removeArchiveAlias(al)">删除</button>
            </div>
            <div v-if="!directory.aliases.length" class="empty">暂无别名映射</div>
          </div>
        </section>
      </div>
    </template>

    <ArchiveMergeDialog
      v-if="isDirectoryKind(maintainCat)"
      v-model:open="mergeOpen"
      :kind="maintainCat"
      :source-name="selectedArchive"
      @merged="selectedArchive = $event"
    />
  </div>
</template>

<style scoped>
.ov2 { display: grid; grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr); gap: var(--gap); }
.cmp { display: flex; flex-direction: column; gap: 14px; }
.cmp .r { display: grid; grid-template-columns: 120px 1fr 165px; gap: 12px; align-items: center; font-size: 12.5px; }
.cmp .bars { display: flex; flex-direction: column; gap: 4px; }
.cmp .bars i { display: block; height: 9px; border-radius: 99px; }
.sitetbl tr.open td { background: #f8fafc; }
.sitetbl tr.child td { background: #fcfdff; font-size: 12.5px; }
.sitetbl tr.child td:first-child { padding-left: 44px; }
.sd { display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr); gap: var(--gap); }
.arch { display: grid; grid-template-columns: 210px minmax(0, 1fr) 360px; gap: var(--gap); flex: 1; min-height: 0; }
.catnav .cat {
  display: flex; align-items: center; gap: 10px; width: 100%; padding: 9px 12px;
  border-radius: 10px; font-size: 13px; color: var(--tx2); border: 0; background: transparent;
  text-align: left; cursor: pointer;
}
.catnav .cat:hover { background: #f1f5f9; }
.catnav .cat b { margin-left: auto; font-size: 12px; color: var(--tx3); font-weight: 500; }
.catnav .cat.on { background: var(--a-s); color: var(--a-d); font-weight: 600; }
.catnav .cat.on b { color: var(--a-d); }
.catgh { padding: 10px 12px 5px; font-size: 11px; color: var(--tx3); font-weight: 600; }
.alist .ar {
  display: grid; grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr) 62px 92px 68px;
  gap: 10px; align-items: center; width: 100%; padding: 12px 16px; border: 0;
  border-bottom: 1px solid var(--bd2); font-size: 13px; background: #fff; text-align: left; cursor: pointer;
}
.alist .ar.h { font-size: 11.5px; color: var(--tx3); font-weight: 600; background: #fafbfc; padding-block: 10px; cursor: default; }
.alist .ar.on { background: var(--a-s); box-shadow: inset 3px 0 var(--a); }
.alist .ar .nm b { display: block; color: var(--tx); }
.alist .ar .nm small { font-size: 11.5px; color: var(--tx3); }
.irow2 { display: flex; align-items: center; gap: 10px; padding: 9px 0; border-bottom: 1px solid var(--bd2); font-size: 12.5px; }
.irow2:last-child { border-bottom: 0; }
.irow2 b { margin-left: auto; font-variant-numeric: tabular-nums; }
.danger-box { border: 1px solid #fecdd3; background: #fff7f8; border-radius: 12px; padding: 14px; display: flex; flex-direction: column; gap: 10px; }
.mapr { display: grid; grid-template-columns: 1fr 22px 1fr 78px 60px; gap: 8px; align-items: center; padding: 10px 16px; border-bottom: 1px solid var(--bd2); font-size: 13px; }
.mapr.h { font-size: 11.5px; color: var(--tx3); font-weight: 600; background: #fafbfc; }
.alias-rm { border: 0; background: transparent; padding: 0 2px; color: var(--tx3); cursor: pointer; font-size: 13px; }
.lnk { border: 0; background: transparent; padding: 0; color: var(--a); cursor: pointer; }
@media (max-width: 1150px) {
  .ov2, .sd, .arch { grid-template-columns: 1fr; }
}
</style>
