<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue';
import AppIcon from '../AppIcon.vue';
import { invoiceBookState, invoiceStore } from '../../invoiceStore.ts';
import { directory, resolveArchiveName } from '../../lib/expense-directory.ts';
import { computeEffectiveLedgerTotals, invoiceRedCategory } from '../../lib/invoice-red-flush.ts';
import { deductionStatus } from '../../lib/invoice-ledger-state.ts';
import { matchesBuyerCheck } from '../../lib/invoice-buyer-check.ts';
import { listLedgerAttachmentMetadata } from '../../lib/ledger-attachments.ts';
import { formatMoney } from '../../lib/format.ts';
import { useBuyerCheck } from '../../composables/useBuyerCheck.ts';
import {
  buildLedgerBookComposition,
  buildLedgerDistributions,
  buildLedgerMonthlyBars,
  buildLedgerSiteCards,
  buildLedgerYearCards,
} from '../../lib/v4-analytics.ts';
import { projectExpenseRows } from '../../lib/invoice-allocation.ts';

export type LedgerMode = 'report' | 'site' | 'supplier' | 'year' | 'list';
export interface LedgerDrillFilter {
  preset?: string;
  project?: string;
  query?: string;
  startDate?: string;
  endDate?: string;
}

defineProps<{ mode: LedgerMode }>();
const emit = defineEmits<{
  'update:mode': [mode: LedgerMode];
  drill: [filter: LedgerDrillFilter];
}>();

const entries = computed(() =>
  Object.entries(invoiceStore.ledger).map(([key, entry]) => ({
    ...entry,
    key,
    book: invoiceBookState(key, entry).book,
  }))
);

const attachmentKeys = ref<Set<string>>(new Set());
async function refreshAttachments() {
  try {
    const rows = await listLedgerAttachmentMetadata();
    attachmentKeys.value = new Set(rows.filter(r => r.hasOriginal).map(r => r.key));
  } catch { /* ignore */ }
}
onMounted(refreshAttachments);
watch(() => invoiceStore.attachmentVersion, refreshAttachments);

const { checker: buyerChecker } = useBuyerCheck(() => entries.value);

const totals = computed(() => computeEffectiveLedgerTotals(entries.value, invoiceStore.ledger).effective);
const redCount = computed(() => entries.value.filter(e => invoiceRedCategory(e) !== 'normal').length);

const availableYears = computed(() => {
  const set = new Set<number>([new Date().getFullYear()]);
  for (const e of entries.value) {
    const y = Number(String(e.date || '').slice(0, 4));
    if (Number.isFinite(y) && y >= 2000) set.add(y);
  }
  return [...set].sort((a, b) => b - a);
});

const chartYear = shallowRef(new Date().getFullYear());
const chartMetric = shallowRef<'amount' | 'count' | 'tax'>('amount');
const siteYearFilter = shallowRef(0);
const supYearFilter = shallowRef(0);
const supSearch = shallowRef('');
const supPage = shallowRef(1);
const supPageSize = 15;

watch(availableYears, ys => {
  if (ys.length && !ys.includes(chartYear.value)) chartYear.value = ys[0]!;
}, { immediate: true });

const monthly = computed(() => buildLedgerMonthlyBars(entries.value, invoiceStore.ledger, chartYear.value, chartMetric.value));
const composition = computed(() => buildLedgerBookComposition(entries.value, directory.buyers));
const dist = computed(() => buildLedgerDistributions(entries.value, invoiceStore.ledger, name => resolveArchiveName('projects', name)));
const yearCards = computed(() => buildLedgerYearCards(entries.value, invoiceStore.ledger));
const siteCards = computed(() =>
  buildLedgerSiteCards(
    entries.value,
    invoiceStore.ledger,
    directory,
    attachmentKeys.value,
    name => resolveArchiveName('projects', name),
    siteYearFilter.value,
  )
);

const pendingIssues = computed(() => {
  let missingOrig = 0;
  let pendingDeduct = 0;
  let buyerIssues = 0;
  let personalUnreimb = 0;
  for (const e of entries.value) {
    if (!attachmentKeys.value.has(e.key)) missingOrig++;
    if (deductionStatus(e) === '未勾选' && invoiceRedCategory(e) === 'normal') pendingDeduct++;
    if (matchesBuyerCheck(buyerChecker.value(e), 'issues')) buyerIssues++;
    if (e.book === 'personal' && e.reimbursement !== '已报销') personalUnreimb++;
  }
  return { missingOrig, pendingDeduct, buyerIssues, personalUnreimb };
});

const supplierSummaryRows = computed(() => {
  const map = new Map<string, { name: string; count: number; totalCents: number; taxCents: number; sites: Set<string>; latest: string }>();
  for (const e of entries.value) {
    if (supYearFilter.value && Number(String(e.date || '').slice(0, 4)) !== supYearFilter.value) continue;
    const name = (e.seller || '未知销售方').trim();
    const cur = map.get(name) || { name, count: 0, totalCents: 0, taxCents: 0, sites: new Set<string>(), latest: '' };
    cur.count++;
    cur.totalCents += Math.round((Number(e.total) || 0) * 100);
    cur.taxCents += Math.round((Number(e.tax) || 0) * 100);
    for (const part of projectExpenseRows(e)) {
      if (part.project) cur.sites.add(resolveArchiveName('projects', part.project));
    }
    if ((e.date || '') > cur.latest) cur.latest = e.date || '';
    map.set(name, cur);
  }
  const q = supSearch.value.trim().toLowerCase();
  return [...map.values()]
    .filter(r => !q || r.name.toLowerCase().includes(q))
    .map(r => ({ ...r, total: r.totalCents / 100, tax: r.taxCents / 100, sites: [...r.sites] }))
    .sort((a, b) => b.total - a.total);
});
const supPageCount = computed(() => Math.max(1, Math.ceil(supplierSummaryRows.value.length / supPageSize)));
const supPaged = computed(() => supplierSummaryRows.value.slice((supPage.value - 1) * supPageSize, supPage.value * supPageSize));

const topSiteShare = computed(() => {
  const top = dist.value.sites[0];
  if (!top || totals.value.total <= 0) return '暂无工地数据';
  return `${top.name}占 ${Math.round((top.amount / totals.value.total) * 100)}%`;
});
const top10SupShare = computed(() => {
  if (!dist.value.suppliers.length || totals.value.total <= 0) return '暂无分供方数据';
  const sum10 = dist.value.suppliers.slice(0, 10).reduce((s, x) => s + x.amount, 0);
  return `前 10 家占 ${Math.min(100, Math.round((sum10 / totals.value.total) * 100))}%`;
});
const yearSpanText = computed(() => {
  if (!yearCards.value.length) return String(new Date().getFullYear());
  const min = yearCards.value.at(-1)!.year;
  const max = yearCards.value[0]!.year;
  return min === max ? String(max) : `${min} – ${max}`;
});
const thisYearCount = computed(() => {
  const cur = yearCards.value.find(y => y.isCurrent) || yearCards.value[0];
  return cur ? `${cur.year} 年 ${cur.count} 张` : '暂无数据';
});

function drillMonth(month: number) {
  const mm = String(month).padStart(2, '0');
  const lastDay = new Date(chartYear.value, month, 0).getDate();
  emit('drill', {
    startDate: `${chartYear.value}-${mm}-01`,
    endDate: `${chartYear.value}-${mm}-${String(lastDay).padStart(2, '0')}`,
  });
}

function drillYear(year: number) {
  emit('drill', { startDate: `${year}-01-01`, endDate: `${year}-12-31` });
}

function drillSite(project: string) {
  const f: LedgerDrillFilter = { project };
  if (siteYearFilter.value) {
    f.startDate = `${siteYearFilter.value}-01-01`;
    f.endDate = `${siteYearFilter.value}-12-31`;
  }
  emit('drill', f);
}

function formatMetricVal(val: number): string {
  return chartMetric.value === 'count' ? `${val} 张` : `¥${formatMoney(val)}`;
}
</script>

<template>
  <div class="col" style="gap:var(--gap)">
    <!-- 4 模式切换卡 -->
    <div class="modes">
      <button type="button" class="mode" :class="{ on: mode === 'report' }" @click="emit('update:mode', 'report')">
        <span class="mi"><AppIcon name="pie" :size="20" /></span>
        <span>
          <span class="lb">报表总览</span>
          <div class="v">{{ entries.length }} 张</div>
          <div class="sub">有效净额 ¥{{ formatMoney(totals.total) }}</div>
        </span>
        <span class="go"><AppIcon name="right" :size="16" /></span>
      </button>
      <button type="button" class="mode" :class="{ on: mode === 'site' }" @click="emit('update:mode', 'site')">
        <span class="mi"><AppIcon name="map" :size="20" /></span>
        <span>
          <span class="lb">按工地</span>
          <div class="v">{{ dist.sites.length }} 个工地</div>
          <div class="sub">{{ topSiteShare }}</div>
        </span>
        <span class="go"><AppIcon name="right" :size="16" /></span>
      </button>
      <button type="button" class="mode" :class="{ on: mode === 'supplier' }" @click="emit('update:mode', 'supplier')">
        <span class="mi"><AppIcon name="supplier" :size="20" /></span>
        <span>
          <span class="lb">按分供方</span>
          <div class="v">{{ dist.suppliers.length }} 家</div>
          <div class="sub">{{ top10SupShare }}</div>
        </span>
        <span class="go"><AppIcon name="right" :size="16" /></span>
      </button>
      <button type="button" class="mode" :class="{ on: mode === 'year' }" @click="emit('update:mode', 'year')">
        <span class="mi"><AppIcon name="calendarRange" :size="20" /></span>
        <span>
          <span class="lb">按年份</span>
          <div class="v">{{ yearSpanText }}</div>
          <div class="sub">{{ thisYearCount }}</div>
        </span>
        <span class="go"><AppIcon name="right" :size="16" /></span>
      </button>
    </div>

    <!-- 1. 报表总览（默认） -->
    <template v-if="mode === 'report'">
      <div class="kpis">
        <div class="kpi sm hl">
          <div class="lb">价税合计 · 有效净额</div>
          <div class="v">¥{{ formatMoney(totals.total) }}</div>
          <div class="sub">{{ redCount ? `已扣除红冲/异常 ${redCount} 张` : `共 ${entries.length} 张进项发票` }}</div>
        </div>
        <div class="kpi sm">
          <div class="lb">不含税金额</div>
          <div class="v">¥{{ formatMoney(totals.amount) }}</div>
        </div>
        <div class="kpi sm">
          <div class="lb">税额</div>
          <div class="v">¥{{ formatMoney(totals.tax) }}</div>
        </div>
        <div class="kpi sm">
          <div class="lb">有效抵扣税额</div>
          <div class="v">¥{{ formatMoney(totals.validTax) }}</div>
        </div>
      </div>

      <div class="rep">
        <section class="card chartcard">
          <div class="ch">
            <h3>月度进项</h3>
            <small>{{ chartYear }} 年 · {{ chartMetric === 'amount' ? '价税合计' : chartMetric === 'count' ? '发票张数' : '税额' }}</small>
            <span class="sp1"></span>
            <div class="segline" style="width:190px">
              <button type="button" :class="{ on: chartMetric === 'amount' }" @click="chartMetric = 'amount'">金额</button>
              <button type="button" :class="{ on: chartMetric === 'count' }" @click="chartMetric = 'count'">张数</button>
              <button type="button" :class="{ on: chartMetric === 'tax' }" @click="chartMetric = 'tax'">税额</button>
            </div>
            <select v-model.number="chartYear" class="sel" style="width:105px;height:32px" aria-label="图表年份">
              <option v-for="y in availableYears" :key="y" :value="y">{{ y }} 年</option>
            </select>
          </div>
          <div class="cb" style="padding-bottom:36px">
            <div class="vbars">
              <button
                v-for="bar in monthly.bars"
                :key="bar.month"
                type="button"
                :title="`${bar.month} 月：${formatMetricVal(bar[chartMetric])}`"
                @click="drillMonth(bar.month)"
              >
                <i :style="{ height: bar.pct + '%' }" :class="{ lo: monthly.maxMonth?.month !== bar.month }"></i>
                <span>{{ bar.month }}月</span>
              </button>
            </div>
            <div class="row fs12 soft" style="margin-top:34px;gap:20px">
              <span v-if="monthly.maxMonth">最高：{{ monthly.maxMonth.month }} 月 {{ formatMetricVal(monthly.maxMonth[chartMetric]) }}</span>
              <span>月均 {{ formatMetricVal(monthly.avgValue) }}</span>
              <span class="sp1"></span>
              <span style="color:var(--a)">点击柱子查看当月清单</span>
            </div>
          </div>
        </section>

        <section class="card">
          <div class="ch"><h3>账本与票种构成</h3></div>
          <div class="cb row" style="gap:24px;flex-wrap:wrap">
            <div class="donut" :style="{ background: composition.gradient }">
              <div><b>{{ composition.totalCount }}</b>张发票</div>
            </div>
            <div class="legend">
              <div v-for="sl in composition.slices" :key="sl.label" class="r">
                <i :style="{ background: sl.color }"></i>
                <span>{{ sl.label }}</span>
                <span class="mono">{{ sl.count }}</span>
                <b class="mono">{{ sl.pct }}%</b>
              </div>
            </div>
          </div>
        </section>
      </div>

      <div class="rep3">
        <section class="card">
          <div class="ch">
            <h3>工地分布</h3>
            <span class="sp1"></span>
            <button type="button" class="lnk fs12" @click="emit('update:mode', 'site')">全部 ›</button>
          </div>
          <div class="cb">
            <div v-for="s in dist.sites.slice(0, 5)" :key="s.name" class="hbar" style="cursor:pointer" @click="drillSite(s.name)">
              <span class="row truncate" style="gap:6px"><AppIcon name="map" :size="13" />{{ s.name }}</span>
              <div class="t"><i :style="{ width: s.widthPct + '%' }"></i></div>
              <b class="mono" style="text-align:right">¥{{ formatMoney(s.amount) }}</b>
            </div>
            <div v-if="!dist.sites.length" class="empty">暂无工地数据</div>
          </div>
        </section>

        <section class="card">
          <div class="ch">
            <h3>分供方 Top 5</h3>
            <span class="sp1"></span>
            <button type="button" class="lnk fs12" @click="emit('update:mode', 'supplier')">全部 ›</button>
          </div>
          <div class="cb">
            <div v-for="s in dist.suppliers.slice(0, 5)" :key="s.name" class="hbar" style="grid-template-columns:120px 1fr 96px;cursor:pointer" @click="emit('drill', { query: s.name })">
              <span class="truncate" :title="s.name">{{ s.name }}</span>
              <div class="t"><i :style="{ width: s.widthPct + '%' }"></i></div>
              <b class="mono" style="text-align:right">¥{{ formatMoney(s.amount) }}</b>
            </div>
            <div v-if="!dist.suppliers.length" class="empty">暂无分供方数据</div>
          </div>
        </section>

        <section class="card">
          <div class="ch"><h3>待处理</h3><small>点击直接筛出清单</small></div>
          <div class="cb col" style="gap:8px">
            <button type="button" class="issue" @click="emit('drill', { preset: 'missing' })">
              <span class="ic" style="background:#fffbeb;color:#b45309"><AppIcon name="clip" :size="16" /></span>
              <span>缺原件</span><b>{{ pendingIssues.missingOrig }}</b>
            </button>
            <button type="button" class="issue" @click="emit('drill', { preset: 'deduction' })">
              <span class="ic" style="background:#eff6ff;color:#1d4ed8"><AppIcon name="receipt" :size="16" /></span>
              <span>待抵扣</span><b>{{ pendingIssues.pendingDeduct }}</b>
            </button>
            <button type="button" class="issue" @click="emit('drill', { preset: 'buyer' })">
              <span class="ic" style="background:#fff1f2;color:#be123c"><AppIcon name="alert" :size="16" /></span>
              <span>购方异常</span><b>{{ pendingIssues.buyerIssues }}</b>
            </button>
            <button type="button" class="issue" @click="emit('drill', { preset: 'unreimbursed' })">
              <span class="ic" style="background:#f1f5f9;color:#475569"><AppIcon name="wallet" :size="16" /></span>
              <span>个人报销 · 未报销</span><b>{{ pendingIssues.personalUnreimb }}</b>
            </button>
          </div>
        </section>
      </div>

      <div class="row" style="justify-content:center">
        <button type="button" class="v4-btn" @click="emit('update:mode', 'list')">
          <AppIcon name="list" :size="16" />查看全部发票清单
        </button>
      </div>
    </template>

    <!-- 2. 按工地 -->
    <template v-else-if="mode === 'site'">
      <div class="row">
        <div class="crumb"><button type="button" @click="emit('update:mode', 'report')">报表总览</button><AppIcon name="right" :size="14" /><b>按工地</b></div>
        <span class="sp1"></span>
        <span class="fs12 muted"><span style="color:#2563eb">■</span> 工程公账　<span style="color:#93c5fd">■</span> 个人报销</span>
        <select v-model.number="siteYearFilter" class="sel" style="width:120px;height:34px">
          <option :value="0">全部年份</option>
          <option v-for="y in availableYears" :key="y" :value="y">{{ y }} 年</option>
        </select>
      </div>
      <div class="sitegrid">
        <button v-for="sc in siteCards" :key="sc.project" type="button" class="scard" @click="drillSite(sc.project)">
          <div class="t">
            <span class="avt" style="width:38px;height:38px;border-radius:11px"><AppIcon name="map" :size="18" /></span>
            <div style="text-align:left">
              <b>{{ sc.project }}</b>
              <div class="fs12 muted">{{ sc.status }}{{ sc.buyerShort ? ` · 购买方 ${sc.buyerShort}` : '' }}</div>
            </div>
            <span class="sp1"></span>
            <span v-if="sc.missingOriginals" class="pill w">缺原件 {{ sc.missingOriginals }}</span>
          </div>
          <div class="mono" style="font-size:24px;font-weight:700;text-align:left">¥{{ formatMoney(sc.total) }}</div>
          <div class="stack" style="width:100%">
            <i :style="{ width: sc.projectBookPct + '%', background: '#2563eb' }"></i>
            <i :style="{ width: sc.personalBookPct + '%', background: '#93c5fd' }"></i>
          </div>
          <div class="nums" style="width:100%;text-align:left">
            <div>发票<b>{{ sc.count }} 张</b></div>
            <div>税额<b>¥{{ formatMoney(sc.tax) }}</b></div>
            <div>已抵扣<b>{{ sc.deductionPct }}%</b></div>
          </div>
        </button>
        <div v-if="!siteCards.length" class="card empty" style="grid-column:1/-1">暂无工地发票数据</div>
      </div>
    </template>

    <!-- 3. 按分供方 -->
    <section v-else-if="mode === 'supplier'" class="card">
      <div class="ch">
        <div class="crumb"><button type="button" @click="emit('update:mode', 'report')">报表总览</button><AppIcon name="right" :size="14" /><b>按分供方</b></div>
        <span class="sp1"></span>
        <input v-model="supSearch" type="search" class="in sr" style="width:220px;height:34px" placeholder="搜索销售方" @input="supPage = 1" />
        <select v-model.number="supYearFilter" class="sel" style="width:120px;height:34px" @change="supPage = 1">
          <option :value="0">全部年份</option>
          <option v-for="y in availableYears" :key="y" :value="y">{{ y }} 年</option>
        </select>
      </div>
      <div style="overflow:auto">
        <table class="v4-table">
          <thead><tr><th>销售方</th><th>涉及工地</th><th class="n">发票</th><th class="n">价税合计</th><th class="n">税额</th><th>最近开票</th><th></th></tr></thead>
          <tbody>
            <tr v-for="s in supPaged" :key="s.name" style="cursor:pointer" @click="emit('drill', { query: s.name })">
              <td><b>{{ s.name }}</b></td>
              <td>
                <div class="row" style="gap:4px;flex-wrap:wrap">
                  <span v-for="w in s.sites.slice(0, 3)" :key="w" class="cap site"><AppIcon name="map" :size="12" />{{ w }}</span>
                </div>
              </td>
              <td class="n">{{ s.count }} 张</td>
              <td class="n">¥{{ formatMoney(s.total) }}</td>
              <td class="n soft">¥{{ formatMoney(s.tax) }}</td>
              <td class="soft">{{ s.latest || '—' }}</td>
              <td><button type="button" class="v4-btn s g" @click.stop="emit('drill', { query: s.name })">查看发票 <AppIcon name="right" :size="14" /></button></td>
            </tr>
            <tr v-if="!supPaged.length"><td colspan="7" class="empty">暂无分供方发票数据</td></tr>
          </tbody>
        </table>
      </div>
      <div class="pager2">
        <span class="tot">
          <span>{{ supplierSummaryRows.length }} 家合计<b>¥{{ formatMoney(totals.total) }}</b></span>
          <span>税额<b>¥{{ formatMoney(totals.tax) }}</b></span>
        </span>
        <span class="pgn">
          <button type="button" class="v4-btn s" :disabled="supPage <= 1" @click="supPage--">上一页</button>
          <span class="mono">{{ supPage }} / {{ supPageCount }}</span>
          <button type="button" class="v4-btn s" :disabled="supPage >= supPageCount" @click="supPage++">下一页</button>
        </span>
      </div>
    </section>

    <!-- 4. 按年份 -->
    <div v-else-if="mode === 'year'" class="ycards">
      <div v-for="yc in yearCards" :key="yc.year" class="ycard" :class="{ cur: yc.isCurrent }">
        <div class="row">
          <span class="yr">{{ yc.year }}</span>
          <span v-if="yc.isCurrent" class="pill a" style="margin-left:8px">本年</span>
          <span class="sp1"></span>
          <button type="button" class="v4-btn s" @click="drillYear(yc.year)">查看清单 <AppIcon name="right" :size="14" /></button>
        </div>
        <div><div class="fs12 soft">进项价税合计</div><div class="big">¥{{ formatMoney(yc.total) }}</div></div>
        <div class="minibars">
          <i v-for="(h, idx) in yc.monthlyBars" :key="idx" :style="{ height: h + '%' }" :class="{ hi: h > 80 }"></i>
        </div>
        <div class="nums" style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;font-size:11.5px;color:var(--tx3)">
          <div>发票<b class="mono" style="display:block;font-size:15px;color:var(--tx)">{{ yc.count }} 张</b></div>
          <div>税额<b class="mono" style="display:block;font-size:15px;color:var(--tx)">¥{{ formatMoney(yc.tax) }}</b></div>
          <div>抵扣率<b class="mono" style="display:block;font-size:15px;color:var(--tx)">{{ yc.deductionPct }}%</b></div>
        </div>
      </div>
      <div v-if="!yearCards.length" class="card empty" style="grid-column:1/-1">暂无年份数据</div>
    </div>
  </div>
</template>

<style scoped>
.rep { display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr); gap: var(--gap); }
.rep3 { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--gap); }
.issue {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid var(--bd);
  border-radius: 12px;
  background: #fff;
  cursor: pointer;
  width: 100%;
  text-align: left;
  transition: .15s;
}
.issue:hover { border-color: var(--a-l); background: var(--a-t); }
.issue b { font-size: 18px; font-variant-numeric: tabular-nums; margin-left: auto; }
.issue .ic { width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center; flex: none; }
.sitegrid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--gap); }
.scard {
  background: #fff;
  border: 1px solid var(--bd);
  border-radius: var(--r-card);
  box-shadow: var(--sh);
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  cursor: pointer;
  transition: .15s;
}
.scard:hover { border-color: var(--a-l); }
.scard .t { display: flex; align-items: center; gap: 10px; width: 100%; }
.scard .t b { font-size: 15px; }
.scard .nums { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; font-size: 11.5px; color: var(--tx3); }
.scard .nums b { display: block; font-size: 14px; color: var(--tx); font-variant-numeric: tabular-nums; }
.lnk { border: 0; background: transparent; padding: 0; color: var(--a); cursor: pointer; }
.lnk:hover { text-decoration: underline; }
@media (max-width: 1100px) {
  .rep, .rep3, .sitegrid { grid-template-columns: 1fr; }
}
</style>
