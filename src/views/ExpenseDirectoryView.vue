<script setup lang="ts">
import UiTabs from '../components/ui/UiTabs.vue'
import SiteReconciliationOverview from '../components/SiteReconciliationOverview.vue'
import { summarizeBuyerReconciliation, summarizeSiteReconciliation } from '../lib/site-reconciliation'
import { paymentInvoiceLinkStore } from '../lib/payment-invoice-links'
import { supplierStore } from '../lib/supplier-directory'
import { renameArchiveEntry } from '../lib/archive-cascade.ts';
import { collectExpenseSummarySources } from '../lib/ledger-metrics.ts';
import type { ExpenseBasis } from '../lib/payment-invoice-links.ts';
import { notifyArchiveRemoval } from '../lib/archive-feedback.ts';
import { computed, ref } from 'vue';
import { useConfirmation } from '../composables/useConfirmation.ts';
import { directory, saveDirectory, deleteArchive, resolveArchiveName } from '../lib/expense-directory.ts';
import { invoiceStore } from '../invoiceStore.ts';
import { dailyJournalStore } from '../lib/daily-journal-store.ts';
import { paymentStore } from '../lib/payment-store.ts';
import { expenseSummary } from '../lib/expense-summary.ts';
import { formatMoney } from '../lib/format.ts';
import { toast, toastError, toastWarn } from '../lib/toast.ts';
import { archiveKinds } from '../lib/directory-merge.ts';

import type {DirectoryKind} from '../lib/expense-types';
import type {ArchiveGroup,ArchiveStats,ExpenseSource,RecordsMode,SummaryGroup} from '../components/expense-presentation';
const emit=defineEmits<{'inspect-buyers':[]}>();
const tab = ref('overview'), bySeller = ref(false), groupBy = ref('both'), projectFilter = ref(''), allocationFilter = ref('');
const tabs = [
  { value: 'overview', label: '工地对账总览' }, { value: 'projects', label: '工地档案' },
  { value: 'buyers', label: '购买方公司' }, { value: 'aliases', label: '费用汇总与别名' },
];
const recordsOpen = ref(false), recordsMode=ref<RecordsMode>('archives');
const { confirmation, requestConfirmation, answerConfirmation } = useConfirmation();
const archiveCount = computed(() => (Object.keys(archiveKinds) as DirectoryKind[]).reduce((count, key) => count + directory[key].length, 0));
const displayKinds = { ...archiveKinds, aliases: '别名' };
const buyerGroup = computed<ArchiveGroup[]>(() => [{ kind: 'buyers', label: '购买方', names: directory.buyers }]);
const projectGroup = computed<ArchiveGroup[]>(() => [{ kind: 'projects', label: '工地', names: directory.projects }]);
const allocationGroup = computed<ArchiveGroup[]>(() => [{ kind: 'allocations', label: '费用归属', names: directory.allocations }]);
function showRecords(mode:RecordsMode) { recordsMode.value = mode; recordsOpen.value = true; }

function add(kind:DirectoryKind, value:string) {
  if (directory[kind].includes(value)) { toastWarn('该档案已存在'); return; }
  try {
    saveDirectory({ ...directory, [kind]: [...directory[kind], value], deletedArchives: directory.deletedArchives.filter(r => r.kind !== kind || r.value !== value) });
    toast('已新增' + archiveKinds[kind]);
  } catch (error) { toastError('保存失败：' + (error instanceof Error ? error.message : String(error))); }
}
async function remove(kind:DirectoryKind, value:string) {
  const count = stats.value[kind]?.get(value)?.count || 0;
  if (!await requestConfirmation('删除' + archiveKinds[kind], '将“' + value + '”移入档案回收站？关联 ' + count + ' 条记录，原记录保留。')) return;
  try { deleteArchive(kind, value); notifyArchiveRemoval(kind, value); }
  catch (error) { toastError('删除失败：' + (error instanceof Error ? error.message : String(error))); }
}
async function rename(kind: DirectoryKind, oldValue: string, newValue: string) {
  const impact = kind === 'projects' ? '相关发票、付款、速记、分供方记录和送货分区将同步更新。' : '相关发票、付款、速记和档案规则将同步更新。';
  if (!await requestConfirmation('重命名' + archiveKinds[kind], `将“${oldValue}”改为“${newValue}”？${impact}`, '确认重命名')) return;
  try {
    const counts = renameArchiveEntry(kind, oldValue, newValue);
    if (kind === 'projects' && projectFilter.value === oldValue) projectFilter.value = newValue;
    if (kind === 'allocations' && allocationFilter.value === oldValue) allocationFilter.value = newValue;
    toast(`已重命名，同步更新 ${counts.updatedInvoices} 张发票、${counts.updatedPayments} 笔付款、${counts.updatedJournals} 笔速记、${counts.updatedSuppliers} 家分供方。`);
  } catch (error) { toastError('重命名失败：' + (error instanceof Error ? error.message : String(error))); }
}
const expenseBasis = ref<ExpenseBasis>('paid');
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
const resolvers = {
  resolveBuyer: (name: string) => resolveArchiveName('buyers', name),
  resolveProject: (name: string) => resolveArchiveName('projects', name),
};
const reconciliation = computed(() => summarizeSiteReconciliation(invoiceStore.ledger, paymentStore.rows, paymentInvoiceLinkStore.rows, {
  ...resolvers, suppliers: supplierStore.list, journals: dailyJournalStore.rows,
}));
const siteFigures = computed(() => {
  const rows = reconciliation.value.sites;
  const active = new Set(rows.map(row => row.project));
  return [...rows, ...directory.projects.filter(project => !active.has(project)).map(project => ({
    project, invoiced: 0, paid: 0, unpaid: 0, netBalance: 0, progressPct: 0,
  }))];
});
const buyerFigures = computed(() => {
  const rows = summarizeBuyerReconciliation(invoiceStore.ledger, paymentStore.rows, paymentInvoiceLinkStore.rows, {
    ...resolvers, journals: dailyJournalStore.rows,
  });
  const active = new Set(rows.map(row => row.buyer));
  return [...rows, ...directory.buyers.filter(buyer => !active.has(buyer)).map(buyer => ({
    buyer, invoiceCount: 0, invoiced: 0, validTax: 0, paid: 0, unpaid: 0, netBalance: 0, progressPct: 0,
  }))];
});
const entries = computed(() => sources.value.map(row => row.entry));
const groups = computed(() => expenseSummary(entries.value, false, { ...resolvers, groupBy: 'both' }));
function optionsFor(key:'project'|'allocation', configured:string[]) {
  return [...new Set([...configured, ...groups.value.map(row => row[key])])].sort((a, b) => a.localeCompare(b, 'zh-CN'));
}
const projectOptions = computed(() => optionsFor('project', directory.projects));
const allocationOptions = computed(() => optionsFor('allocation', directory.allocations));
const summaryOptions = computed(() => ({ ...resolvers, groupBy: groupBy.value, projectFilter: projectFilter.value, allocationFilter: allocationFilter.value }));
const summary = computed(() => expenseSummary(entries.value, bySeller.value, summaryOptions.value));
function outsideArchive(key:string, value:string) {
  if (key === 'buyer' && value !== '未归属公司') return !directory.buyers.includes(resolveArchiveName('buyers', value));
  if (key === 'project' && !['未指定工地', '待分配'].includes(value)) return !directory.projects.includes(resolveArchiveName('projects', value));
  return false;
}
const columns = computed(() => {
  const list: [keyof Pick<SummaryGroup,'buyer'|'project'|'allocation'|'seller'>,string][] = [['buyer','购买方']];
  if (groupBy.value !== 'allocation') list.push(['project','工地']);
  if (groupBy.value !== 'project') list.push(['allocation','费用归属']);
  if (bySeller.value) list.push(['seller','厂家']);
  return list;
});
const detailGroup=ref<SummaryGroup|null>(null);
const groupKey = (record:SummaryGroup) => JSON.stringify([record.buyer, record.project, record.allocation, record.seller]);
const detailSources=computed<ExpenseSource[]>(() => {
  if (!detailGroup.value) return [];
  const key = groupKey(detailGroup.value);
  return sources.value.flatMap(row => {
    const group = expenseSummary([row.entry], bySeller.value, summaryOptions.value).find(group => groupKey(group) === key);
    // 归属编辑和分摊对话框需要原始票面及指纹，明细金额则跟随选中的汇总口径。
    const original = row.kind === 'invoice' ? invoiceStore.ledger[row.key]! : row.entry;
    return group ? [{ ...row, entry: original, groupedCents: group.cents, reimbursedCents: group.reimbursedCents }] : [];
  });
});
const stats=computed<ArchiveStats>(() => {
  const buyers = new Map(), projects = new Map(), allocations = new Map();
  const addStats = (map:NonNullable<ArchiveStats[DirectoryKind]>, key:string, count:number, cents = 0) => {
    const previous = map.get(key) || { count: 0, cents: 0 };
    const total = previous.cents + cents;
    map.set(key, { count: previous.count + count, cents: total, total: formatMoney(total / 100) });
  };
  for (const entry of entries.value) {
    const rows = expenseSummary([entry], false, { ...resolvers, groupBy: 'both' });
    if (rows.length) addStats(buyers, rows[0]!.buyer, 1);
    const totalsByProject = new Map();
    for (const row of rows) {
      const name = row.project;
      totalsByProject.set(name, (totalsByProject.get(name) || 0) + row.cents);
    }
    for (const [name, cents] of totalsByProject) addStats(projects, name, 1, cents);
    for (const name of new Set(rows.map(row => row.allocation))) addStats(allocations, name, 1);
  }
  return { buyers, projects, allocations };
});
</script>

<template>
  <section class="flex min-w-0 flex-col gap-3">
    <ConfirmAction :request="confirmation" @answer="answerConfirmation" />
    <DirectoryRecordsDialog v-model:open="recordsOpen" v-model:mode="recordsMode" :kinds="displayKinds" :stats="stats" @add="add" />
    <ExpenseSummaryDetails v-if="detailGroup" :group="detailGroup" :sources="detailSources" @close="detailGroup = null" />
    <template v-else>
      <header class="ui-toolbar min-h-11 flex-wrap justify-between gap-2 py-1">
        <h1 class="text-sm font-semibold">基础档案</h1>
        <div class="flex flex-wrap gap-1.5">
          <DirectoryTransfer compact />
          <button type="button" class="ui-btn" @click="showRecords('rules')">历史厂家归属（{{ directory.rules.length }}）</button>
          <button type="button" class="ui-btn" @click="showRecords('archives')">档案清单（{{ archiveCount }}）</button>
          <button type="button" class="ui-btn" @click="showRecords('trash')">回收站（{{ directory.deletedArchives.length }}）</button>
        </div>
      </header>
      <UiTabs v-model="tab" label="基础档案视图" :items="tabs">
        <template #default="{item}">
        <!-- UiTabs 保留所有面板，只挂载当前业务表。旧档案和汇总视图键仍可定位到对应内容。 -->
        <template v-if="item.value === tab || item.value === 'archives' || item.value === 'summary'">
        <SiteReconciliationOverview v-if="item.value === 'overview'" :summary="reconciliation" />
        <div v-else-if="item.value === 'projects' || item.value === 'archives'" class="grid min-w-0 gap-4 py-4">
          <ExpenseArchiveCard title="工地档案" :groups="projectGroup" :stats="stats" @add="add" @remove="remove" @rename="rename" />
          <section aria-label="各工地收付情况">
            <h2 class="mb-2 text-sm font-semibold">各工地收付情况</h2>
            <ul class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              <li v-for="row in siteFigures" :key="row.project" class="ui-section p-4">
                <h3 class="mb-3 break-words text-sm font-semibold">{{ row.project }}</h3>
                <dl class="grid grid-cols-3 gap-2 text-xs">
                  <div><dt>累计开票</dt><dd class="figure text-brand">{{ formatMoney(row.invoiced) }}</dd></div>
                  <div><dt>累计实付</dt><dd class="figure text-ok">{{ formatMoney(row.paid) }}</dd></div>
                  <div><dt>待付余额</dt><dd class="figure text-warn">{{ formatMoney(row.unpaid) }}</dd></div>
                </dl>
                <div class="mt-4 flex items-center gap-2">
                  <div class="progress-track" aria-hidden="true"><i :style="{ width: Math.max(0, Math.min(100, row.progressPct)) + '%' }" /></div>
                  <small class="text-ink-soft">已付 {{ row.invoiced > 0 ? row.progressPct + '%' : '--' }}</small>
                </div>
                <small v-if="row.netBalance < 0" class="text-ok">超付 ¥ {{ formatMoney(-row.netBalance) }}</small>
              </li>
            </ul>
            <p v-if="!siteFigures.length" class="ui-section py-5 text-sm text-ink-soft">暂无工地档案或收付记录。</p>
          </section>
        </div>
        <div v-else-if="item.value === 'buyers'" class="grid min-w-0 gap-4 py-4">
          <ExpenseArchiveCard title="购买方公司" :groups="buyerGroup" :stats="stats" @add="add" @remove="remove" @rename="rename">
            <template #actions><button type="button" class="ui-btn-sm" :disabled="!directory.buyers.length" @click="emit('inspect-buyers')">排查台账购买方</button></template>
          </ExpenseArchiveCard>
          <section class="ui-panel overflow-hidden" aria-label="购买方收票与付款汇总">
            <header class="ui-section-header px-4 py-3"><h2 class="text-sm font-semibold">购买方收票与付款汇总</h2><small class="text-ink-soft">金额单位：元</small></header>
            <div class="overflow-x-auto">
              <table class="directory-table">
                <thead><tr><th>购买方公司</th><th class="numeric">发票数</th><th class="numeric">累计开票</th><th class="numeric">有效税额</th><th class="numeric">累计实付</th><th class="numeric">待付余额</th><th>付款进度</th></tr></thead>
                <tbody><tr v-for="row in buyerFigures" :key="row.buyer">
                  <td>{{ row.buyer }}</td><td class="numeric">{{ row.invoiceCount }}</td><td class="numeric">{{ formatMoney(row.invoiced) }}</td>
                  <td class="numeric">{{ formatMoney(row.validTax) }}</td><td class="numeric text-ok">{{ formatMoney(row.paid) }}</td>
                  <td class="numeric">{{ formatMoney(row.unpaid) }}<small v-if="row.netBalance < 0" class="block text-ok">超付 {{ formatMoney(-row.netBalance) }}</small></td>
                  <td><div class="flex items-center gap-2">
                    <div class="progress-track min-w-12" aria-hidden="true"><i :style="{ width: Math.max(0, Math.min(100, row.progressPct)) + '%' }" /></div>
                    <span class="ui-money text-xs">{{ row.invoiced > 0 ? row.progressPct + '%' : '--' }}</span>
                  </div></td>
                </tr><tr v-if="!buyerFigures.length"><td colspan="7" class="py-6 text-center text-ink-soft">暂无购买方档案或收付记录。</td></tr></tbody>
              </table>
            </div>
          </section>
        </div>
        <div v-else class="grid min-w-0 gap-4 py-4">
          <div v-if="item.value === 'aliases'" class="grid gap-4 lg:grid-cols-2">
            <ExpenseArchiveCard title="费用归属" :groups="allocationGroup" :stats="stats" @add="add" @remove="remove" @rename="rename" />
            <ExpenseAliasCard :stats="stats" />
          </div>
          <section class="ui-panel overflow-hidden" aria-label="费用汇总">
            <header class="ui-section-header flex-wrap">
              <h2 class="text-sm font-semibold">费用汇总清单</h2>
              <label class="flex items-center gap-1.5 text-xs">汇总口径
                <select v-model="expenseBasis" class="ui-input" aria-label="汇总口径">
                  <option value="paid">实付口径（默认）</option><option value="invoice">票面口径</option>
                </select>
              </label>
              <span v-if="variances.count" class="ui-badge-warn">{{ variances.count }} 笔未红冲差额 · {{ signedMoney(variances.declared) }}</span>
              <span v-if="variances.differingInvoices" class="ui-badge-neutral">{{ variances.differingInvoices }} 张发票实付与票面相差 {{ signedMoney(variances.adjusted) }}</span>
              <span v-if="excludedInvoiceCount" class="ui-badge-neutral">已剔除红冲及作废异常发票 {{ excludedInvoiceCount }} 张</span>
              <ExpenseAssignmentImport label="批量导入归属调整" compact />
            </header>
            <div class="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
              <select v-model="groupBy" class="ui-input w-40" aria-label="汇总方式">
                <option value="both">工地 + 归属</option><option value="project">仅按工地</option><option value="allocation">仅按归属</option>
              </select>
              <select v-model="projectFilter" class="ui-input w-38" aria-label="筛选工地">
                <option value="">全部工地</option><option v-for="p in projectOptions" :key="p">{{ p }}</option>
              </select>
              <select v-model="allocationFilter" class="ui-input w-38" aria-label="筛选费用归属">
                <option value="">全部归属</option><option v-for="a in allocationOptions" :key="a">{{ a }}</option>
              </select>
              <label class="flex items-center gap-1.5 text-xs"><input v-model="bySeller" type="checkbox" />按厂家细分展开</label>
              <button v-if="projectFilter || allocationFilter" type="button" class="ui-btn-ghost" @click="projectFilter=''; allocationFilter=''">清除筛选</button>
            </div>
            <div class="directory-table-wrap" tabindex="0" aria-label="费用汇总表，可滚动">
              <table class="directory-table">
                <thead><tr><th v-for="[key, label] in columns" :key="key" scope="col">{{ label }}</th><th scope="col" class="numeric">笔数</th><th scope="col" class="numeric">采购 / 费用金额</th><th scope="col" class="numeric">已报销金额</th><th scope="col" class="action-col">明细</th></tr></thead>
                <tbody>
                  <tr v-for="record in summary" :key="groupKey(record)" class="cursor-pointer" @click="detailGroup = record">
                    <td v-for="[key] in columns" :key="key">
                      <span class="inline-flex max-w-full items-center gap-1.5">
                        <MiddleEllipsis :text="record[key]" :class="key === 'project' ? 'max-w-72' : 'max-w-56'" />
                        <UiTag v-if="outsideArchive(key, record[key])" tone="amber">档案外</UiTag>
                      </span>
                    </td>
                    <td class="ui-money numeric">{{ record.count }}</td><td class="ui-money numeric font-medium">¥ {{ formatMoney(record.total) }}</td><td class="ui-money numeric text-ink-secondary">¥ {{ formatMoney(record.reimbursed) }}</td>
                    <td class="action-col"><button type="button" class="detail-link ui-focus" @click.stop="detailGroup = record">查看明细</button></td>
                  </tr>
                  <tr v-if="!summary.length"><td :colspan="columns.length + 4" class="py-10 text-center text-ink-soft">暂无符合条件的费用记录</td></tr>
                </tbody>
              </table>
            </div>
          </section>
        </div>
        </template>
        </template>
      </UiTabs>
    </template>
  </section>
</template>

<style scoped>
.figure { margin-top: 4px; font-size: 14px; font-weight: 600; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.progress-track { flex: 1; height: 6px; overflow: hidden; border-radius: 4px; background: #e2e8f0; }
.progress-track i { display: block; height: 100%; background: #047857; }
:deep([role="tablist"]) { overflow-x: auto; white-space: nowrap; }
.directory-table-wrap { overflow: auto; max-height: calc(100dvh - 215px); min-height: 260px; outline: none; }
.directory-table { width: 100%; min-width: 820px; border-collapse: separate; border-spacing: 0; text-align: left; white-space: nowrap; font-size: 13px; }
.directory-table th, .directory-table td { padding: 8px 14px; height: 38px; border-bottom: 1px solid #eef0f3; vertical-align: middle; }
.directory-table th { position: sticky; top: 0; z-index: 1; background: #f9fafb; color: #4b5563; font-size: 12px; font-weight: 600; border-bottom: 1px solid #e2e8f0; }
.directory-table tbody tr:hover td { background: #f0f6ff; }
.directory-table .numeric { text-align: right; font-variant-numeric: tabular-nums; }
.directory-table .action-col { width: 88px; text-align: center; }
.detail-link { border: 0; background: transparent; padding: 3px 6px; color: #1867c0; font-size: 13px; cursor: pointer; }
.detail-link:hover { text-decoration: underline; }
</style>
