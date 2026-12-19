<script setup lang="ts">
import { computed, reactive } from 'vue';
import PaymentLedgerEmpty from './PaymentLedgerEmpty.vue';
import AppIcon from '../AppIcon.vue';
import { formatMoney } from '../../lib/format.ts';
import {
  effectivePaymentMethod,
  formatLinesSummary,
  isCashExemptRecord,
  isInflowPayment,
  recordDisplayProject,
  recordStatusCapsule,
} from '../../lib/bookkeeping.ts';
import type { PaymentRow } from '../../lib/payment-types.ts';

const props = withDefaults(defineProps<{
  records?: PaymentRow[];
  activeId?: string;
  today?: string;
  hasAnyRecords?: boolean;
  statusFilter?: string;
  searchQuery?: string;
  counts?: { pendingInvoice: number; missingEvidence: number };
}>(), {
  records: () => [],
  activeId: '',
  today: '',
  hasAnyRecords: false,
  statusFilter: 'all',
  searchQuery: '',
  counts: () => ({ pendingInvoice: 0, missingEvidence: 0 }),
});

const emit = defineEmits<{
  select: [record: PaymentRow];
  resetFilter: [];
  'update:statusFilter': [value: string];
  'update:searchQuery': [value: string];
}>();

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

interface StreamRowView {
  raw: PaymentRow;
  id: string;
  dateShort: string;
  method: string;
  seller: string;
  summary: string;
  project: string;
  payer: string;
  voucher: { cls: string; icon: string; label: string };
  inflow: boolean;
  totalText: string;
  status: { cls: string; label: string };
}
interface DayNode {
  date: string;
  label: string;
  weekday: string;
  isToday: boolean;
  items: StreamRowView[];
  total: number;
  sites: string[];
}
interface MonthNode {
  key: string; // YYYY-MM
  month: number;
  count: number;
  siteCount: number;
  pendingInvoice: number;
  missingEvidence: number;
  total: number;
  days: DayNode[];
}
interface YearNode {
  year: number;
  isCurrent: boolean;
  count: number;
  siteExpense: number;
  personalExpense: number;
  inflow: number;
  unreimbursed: number;
  months: MonthNode[];
}

const currentYear = new Date().getFullYear();

function compareDesc(a: string, b: string) {
  return a === b ? 0 : b > a ? 1 : -1;
}

const tree = computed<YearNode[]>(() => {
  const sorted = [...props.records].sort((a, b) => compareDesc(a.date || '', b.date || '') || compareDesc(a.id || '', b.id || ''));
  const years = new Map<number, Map<string, Map<string, PaymentRow[]>>>();

  for (const row of sorted) {
    const d = (row.date || '').slice(0, 10) || '未填日期';
    const y = /^\d{4}/.test(d) ? Number(d.slice(0, 4)) : currentYear;
    const mKey = /^\d{4}-\d{2}/.test(d) ? d.slice(0, 7) : `${y}-00`;
    let yMap = years.get(y);
    if (!yMap) { yMap = new Map(); years.set(y, yMap); }
    let mMap = yMap.get(mKey);
    if (!mMap) { mMap = new Map(); yMap.set(mKey, mMap); }
    const list = mMap.get(d) || [];
    list.push(row);
    mMap.set(d, list);
  }

  return [...years.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([year, mMap]) => {
      let yCount = 0;
      let siteCents = 0;
      let personalCents = 0;
      let inflowCents = 0;
      let unReimbCents = 0;

      const months: MonthNode[] = [...mMap.entries()]
        .sort((a, b) => compareDesc(a[0], b[0]))
        .map(([mKey, dMap]) => {
          const monthNum = Number(mKey.slice(5, 7)) || 0;
          let mCount = 0;
          let mTotalCents = 0;
          let mPendingInv = 0;
          let mMissingEv = 0;
          const mSites = new Set<string>();

          const days: DayNode[] = [...dMap.entries()]
            .sort((a, b) => compareDesc(a[0], b[0]))
            .map(([date, items]) => {
              let dayCents = 0;
              const dSites = new Set<string>();
              const viewItems: StreamRowView[] = [];
              for (const item of items) {
                const cents = Math.round((Number(item.total) || 0) * 100);
                const inflow = isInflowPayment(item);
                const proj = recordDisplayProject(item);
                mCount++;
                yCount++;
                if (inflow) {
                  inflowCents += cents;
                } else {
                  dayCents += cents;
                  mTotalCents += cents;
                  if (proj === '个人') personalCents += cents;
                  else siteCents += cents;
                  if (item.reimbursement !== '已报销') unReimbCents += cents;
                  if (proj && proj !== '未指定工地') { mSites.add(proj); dSites.add(proj); }
                  if (item.invoiceState === 'pending') mPendingInv++;
                  if (!isCashExemptRecord(item) && !item.evidenceConfirmed && !item.evidenceHash && !item.evidenceName) {
                    mMissingEv++;
                  }
                }
                viewItems.push({
                  raw: item,
                  id: item.id,
                  dateShort: (item.date || '').slice(5, 10) || '—',
                  method: effectivePaymentMethod(item) || '其他',
                  seller: item.seller || '未填收款方',
                  summary: formatLinesSummary(item.lines, item.purpose) || item.note || '—',
                  project: proj,
                  payer: item.payer || '未填',
                  voucher: voucherInfo(item),
                  inflow,
                  totalText: formatMoney(item.total),
                  status: statusPill(item),
                });
              }
              const parsed = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(date + 'T00:00:00') : null;
              return {
                date,
                label: parsed ? `${parsed.getMonth() + 1} 月 ${parsed.getDate()} 日` : date,
                weekday: parsed ? WEEKDAYS[parsed.getDay()]! : '',
                isToday: date === props.today,
                items: viewItems,
                total: dayCents / 100,
                sites: [...dSites].slice(0, 3),
              };
            });

          return {
            key: mKey,
            month: monthNum,
            count: mCount,
            siteCount: mSites.size,
            pendingInvoice: mPendingInv,
            missingEvidence: mMissingEv,
            total: mTotalCents / 100,
            days,
          };
        });

      return {
        year,
        isCurrent: year === currentYear,
        count: yCount,
        siteExpense: siteCents / 100,
        personalExpense: personalCents / 100,
        inflow: inflowCents / 100,
        unreimbursed: unReimbCents / 100,
        months,
      };
    });
});

const collapsedYears = reactive(new Set<number>());
const userToggledMonths = reactive(new Map<string, boolean>());
const collapsedDays = reactive(new Set<string>());

const defaultExpandedMonths = computed(() => {
  if (props.records.length <= 60 || props.searchQuery.trim() || props.statusFilter !== 'all') return null;
  const keys = new Set<string>();
  for (const y of tree.value) {
    for (const m of y.months) {
      keys.add(m.key);
      if (keys.size >= 2) return keys;
    }
  }
  return keys;
});

function isMonthCollapsed(key: string) {
  if (userToggledMonths.has(key)) return userToggledMonths.get(key)!;
  const defaults = defaultExpandedMonths.value;
  return defaults !== null && !defaults.has(key);
}

function toggleMonth(key: string) {
  userToggledMonths.set(key, !isMonthCollapsed(key));
}

const allExpanded = computed(() =>
  tree.value.every(y => !collapsedYears.has(y.year) && y.months.every(m => !isMonthCollapsed(m.key)))
);

function toggleAll() {
  const expand = !allExpanded.value;
  collapsedYears.clear();
  userToggledMonths.clear();
  collapsedDays.clear();
  for (const y of tree.value) {
    for (const m of y.months) {
      userToggledMonths.set(m.key, !expand);
      if (!expand) {
        for (const d of m.days) collapsedDays.add(d.date);
      }
    }
  }
}

function toggleSet<T>(set: Set<T>, key: T) {
  if (set.has(key)) set.delete(key);
  else set.add(key);
}

function voucherInfo(item: PaymentRow): { cls: string; icon: string; label: string } {
  if (isCashExemptRecord(item)) return { cls: 'none', icon: 'close', label: '现金免凭' };
  if (item.voucherType === 'invoice' || item.linkedLedgerKey) {
    return { cls: 'inv', icon: 'receipt', label: item.voucherSubType || '发票' };
  }
  if (item.voucherSubType === '医疗票据') return { cls: 'med', icon: 'medical', label: '医疗票据' };
  const count = (item.evidenceSelection?.length || (item.evidenceHash || item.evidenceName ? 1 : 0));
  const sub = item.voucherSubType || '转账截图';
  return { cls: 'pay', icon: 'wallet', label: count ? `${sub} · ${count}` : sub };
}

function statusPill(item: PaymentRow): { cls: string; label: string } {
  const cap = recordStatusCapsule(item);
  if (!cap) return { cls: 'o', label: '已记录' };
  if (cap.tone === 'ok') return { cls: 'o', label: cap.label };
  if (cap.tone === 'warn') return { cls: 'w', label: cap.label };
  if (cap.tone === 'danger') return { cls: 'e', label: cap.label };
  return { cls: 'a', label: cap.label };
}

const filterChips = computed(() => [
  { id: 'all', label: '全部', count: 0 },
  { id: 'pending_invoice', label: '待收票', count: props.counts.pendingInvoice },
  { id: 'missing_evidence', label: '待补图', count: props.counts.missingEvidence },
  { id: 'personal', label: '个人', count: 0 },
  { id: 'inflow', label: '流入', count: 0 },
]);
</script>

<template>
  <section class="card tlcard" aria-label="按日流水">
    <div class="ch" style="flex-wrap:wrap">
      <h3>流水</h3>
      <div class="chips" style="flex-wrap:nowrap">
        <button
          v-for="chip in filterChips"
          :key="chip.id"
          type="button"
          class="chip"
          :class="{ on: statusFilter === chip.id }"
          style="height:30px;padding:0 12px;font-size:12.5px"
          @click="emit('update:statusFilter', chip.id)"
        >
          {{ chip.label }}<b v-if="chip.count > 0">{{ chip.count }}</b>
        </button>
      </div>
      <span class="sp1"></span>
      <input
        :value="searchQuery"
        type="search"
        class="in sr"
        style="width:170px;height:32px"
        placeholder="搜索流水"
        aria-label="搜索每日记账"
        @input="emit('update:searchQuery', ($event.target as HTMLInputElement).value)"
      />
      <button type="button" class="v4-btn s" @click="toggleAll">
        {{ allExpanded ? '全部收起' : '全部展开' }}
      </button>
    </div>

    <div class="cb tl-scroll">
      <div v-if="tree.length" class="acc">
        <template v-for="y in tree" :key="y.year">
          <button
            type="button"
            class="acc-y"
            :style="!y.isCurrent ? 'background:#334155' : ''"
            @click="toggleSet(collapsedYears, y.year)"
          >
            <span class="tw"><AppIcon :name="collapsedYears.has(y.year) ? 'right' : 'down'" :size="15" /></span>
            <b style="font-size:15px">{{ y.year }} 年</b>
            <span class="fs12" style="color:#94a3b8">{{ y.count }} 笔</span>
            <span class="sum">
              <small>
                工地支出 ¥{{ formatMoney(y.siteExpense) }}
                <template v-if="y.personalExpense > 0"> · 个人 ¥{{ formatMoney(y.personalExpense) }}</template>
                <template v-if="y.inflow > 0"> · 流入 +¥{{ formatMoney(y.inflow) }}</template>
              </small>
              <template v-if="y.unreimbursed > 0">待报销 ¥{{ formatMoney(y.unreimbursed) }}</template>
              <template v-else>已全部报销</template>
            </span>
          </button>

          <template v-if="!collapsedYears.has(y.year)">
            <template v-for="m in y.months" :key="m.key">
              <button
                type="button"
                class="acc-m"
                :class="{ closed: isMonthCollapsed(m.key) }"
                @click="toggleMonth(m.key)"
              >
                <span class="tw"><AppIcon :name="isMonthCollapsed(m.key) ? 'right' : 'down'" :size="15" /></span>
                <b>{{ m.month ? `${m.month} 月` : '未填日期' }}</b>
                <span class="fs12 muted">{{ m.count }} 笔 · 涉及 {{ m.siteCount }} 个工地</span>
                <span class="bars">
                  <span v-if="m.pendingInvoice > 0" class="pill w" style="height:22px">待收票 {{ m.pendingInvoice }}</span>
                  <span v-if="m.missingEvidence > 0" class="pill e" style="height:22px">待补图 {{ m.missingEvidence }}</span>
                  <span v-if="!m.pendingInvoice && !m.missingEvidence" class="pill o" style="height:22px">凭证齐全</span>
                  <b class="mono" style="color:var(--tx);font-size:13.5px;margin-left:6px">¥{{ formatMoney(m.total) }}</b>
                </span>
              </button>

              <div v-if="!isMonthCollapsed(m.key)" class="acc-body">
                <div class="thead">
                  <span>时间 / 方式</span>
                  <span>收款方 / 明细</span>
                  <span>工地</span>
                  <span>付款人</span>
                  <span>凭证</span>
                  <span style="text-align:right">金额 / 状态</span>
                </div>

                <template v-for="d in m.days" :key="d.date">
                  <button
                    type="button"
                    class="acc-d"
                    :class="{ closed: collapsedDays.has(d.date) }"
                    @click="toggleSet(collapsedDays, d.date)"
                  >
                    <span class="tw"><AppIcon :name="collapsedDays.has(d.date) ? 'right' : 'down'" :size="14" /></span>
                    <strong>{{ d.label }}</strong>
                    <span>{{ d.weekday }}{{ d.isToday ? ' · 今天' : '' }}</span>
                    <span class="ln"></span>
                    <span class="daysum">
                      <template v-if="collapsedDays.has(d.date)">
                        <span v-for="s in d.sites" :key="s" class="cap site" style="height:22px">
                          <AppIcon name="map" :size="12" />{{ s }}
                        </span>
                      </template>
                      <span class="mono">{{ d.items.length }} 笔 · ¥{{ formatMoney(d.total) }}</span>
                    </span>
                  </button>

                  <template v-if="!collapsedDays.has(d.date)">
                    <button
                      v-for="item in d.items"
                      :key="item.id"
                      type="button"
                      class="trow"
                      :class="{ on: activeId === item.id }"
                      @click="emit('select', item.raw)"
                    >
                      <div class="tm">
                        <b>{{ item.dateShort }}</b>
                        {{ item.method }}
                      </div>
                      <div class="who">
                        <b :title="item.raw.seller">{{ item.seller }}</b>
                        <small :title="item.summary">{{ item.summary }}</small>
                      </div>
                      <div>
                        <span class="cap site" :title="item.project">
                          <AppIcon name="map" :size="12" />{{ item.project }}
                        </span>
                      </div>
                      <div>
                        <span class="cap payer" :title="item.payer">
                          <AppIcon name="user" :size="12" />{{ item.payer }}
                        </span>
                      </div>
                      <div>
                        <span class="vk" :class="item.voucher.cls">
                          <AppIcon :name="item.voucher.icon" :size="13" />
                          {{ item.voucher.label }}
                        </span>
                      </div>
                      <div class="am" :style="item.inflow ? 'color:var(--ok)' : ''">
                        {{ item.inflow ? '+' : '' }}¥{{ item.totalText }}
                        <small>
                          <span class="pill" :class="item.status.cls" style="height:20px">{{ item.status.label }}</span>
                        </small>
                      </div>
                    </button>
                  </template>
                </template>
              </div>
            </template>
          </template>
        </template>
      </div>

      <PaymentLedgerEmpty
        v-else
        icon="book"
        :title="hasAnyRecords ? '当前筛选下没有匹配的流水' : '还没有记账记录'"
        :description="hasAnyRecords ? '可切换上方筛选胶囊或清空搜索词' : '在左侧填写明细或直接 Ctrl+V 粘贴付款截图即可记第一笔'"
      >
        <button v-if="hasAnyRecords" type="button" class="v4-btn s" @click="emit('resetFilter')">查看全部流水</button>
      </PaymentLedgerEmpty>
    </div>
  </section>
</template>

<style scoped>
.tlcard {
  min-height: 0;
  height: 100%;
}
.tl-scroll {
  flex: 1;
  overflow: auto;
  padding: 14px 16px;
  background: #fafbfc;
}
.acc { display: flex; flex-direction: column; }
.acc-y {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 12px 16px;
  border-radius: 12px;
  background: #0f172a;
  color: #fff;
  margin-bottom: 10px;
  border: 0;
  cursor: pointer;
  text-align: left;
}
.acc-y .sum { margin-left: auto; font-variant-numeric: tabular-nums; font-weight: 650; }
.acc-y .sum small { color: #94a3b8; font-weight: 400; margin-right: 10px; }
.acc-m {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 10px 14px;
  border: 1px solid var(--bd);
  border-radius: 12px;
  background: #fff;
  margin-bottom: 8px;
  cursor: pointer;
  text-align: left;
}
.acc-m.closed { background: #fafbfc; }
.acc-m .tw {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  display: grid;
  place-items: center;
  background: #f1f5f9;
  color: var(--tx2);
}
.acc-m .bars {
  display: flex;
  gap: 6px;
  margin-left: auto;
  align-items: center;
  font-size: 12px;
  color: var(--tx2);
}
.acc-body {
  margin: 0 0 12px 14px;
  padding-left: 14px;
  border-left: 2px solid var(--bd);
}
.acc-d {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px 4px;
  font-size: 12.5px;
  color: var(--tx2);
  border: 0;
  background: transparent;
  cursor: pointer;
  text-align: left;
}
.acc-d strong { color: var(--tx); font-size: 13px; }
.acc-d .tw { width: 20px; height: 20px; border-radius: 5px; display: grid; place-items: center; color: var(--tx3); }
.acc-d .ln { flex: 1; height: 1px; background: var(--bd2); }
.acc-d.closed { opacity: 0.85; }
.daysum { display: flex; gap: 6px; margin-left: auto; align-items: center; }
.thead {
  display: grid;
  grid-template-columns: 54px minmax(0, 1fr) 118px 86px 104px 100px;
  gap: 10px;
  padding: 0 12px 8px;
  font-size: 11.5px;
  color: var(--tx3);
  font-weight: 600;
}
.trow {
  display: grid;
  grid-template-columns: 54px minmax(0, 1fr) 118px 86px 104px 100px;
  gap: 10px;
  align-items: center;
  width: 100%;
  padding: 11px 12px;
  border: 1px solid var(--bd);
  border-radius: 12px;
  background: #fff;
  margin-bottom: 8px;
  transition: .15s;
  text-align: left;
  cursor: pointer;
  content-visibility: auto;
  contain-intrinsic-size: auto 64px;
}
.trow:hover { border-color: var(--a-l); }
.trow.on { border-color: var(--a); box-shadow: 0 0 0 3px var(--a-s); }
.trow .tm { font-size: 11.5px; color: var(--tx3); text-align: center; line-height: 1.3; }
.trow .tm b { display: block; color: var(--tx); font-size: 12.5px; font-variant-numeric: tabular-nums; }
.trow .who { min-width: 0; }
.trow .who b { display: block; font-size: 13.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--tx); }
.trow .who small { display: block; font-size: 12px; color: var(--tx3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-top: 2px; }
.trow .am { text-align: right; font-weight: 700; font-size: 15px; font-variant-numeric: tabular-nums; color: var(--tx); }
.trow .am small { display: block; font-weight: 400; font-size: 11.5px; color: var(--tx3); margin-top: 2px; }
</style>
