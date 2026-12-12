<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue';
import AppIcon from './AppIcon.vue';
import { directory, resolveArchiveName } from '../lib/expense-directory.ts';
import { formatMoney } from '../lib/format.ts';
import { downloadBytes } from '../lib/file-utils.ts';
import { dailyJournalStore } from '../lib/daily-journal-store.ts';
import { isInflowPayment, recordDisplayProject } from '../lib/bookkeeping.ts';
import { listLedgerAttachmentMetadata } from '../lib/ledger-attachments.ts';
import { toast } from '../lib/toast.ts';
import type { SiteReconciliationRow } from '../lib/site-reconciliation.ts';

const props = defineProps<{
  site: SiteReconciliationRow;
}>();

const emit = defineEmits<{
  back: [];
  editArchive: [project: string];
  openBookkeeping: [project: string];
}>();

const costMode = shallowRef<'category' | 'source'>('category');
const supSort = shallowRef<'unpaid' | 'invoiced' | 'name'>('unpaid');
const attachmentKeys = ref<Set<string>>(new Set());

onMounted(async () => {
  try {
    const rows = await listLedgerAttachmentMetadata();
    attachmentKeys.value = new Set(rows.filter(r => r.hasOriginal).map(r => r.key));
  } catch { /* ignore */ }
});

const meta = computed(() => directory.projectMeta?.[props.site.project] || {});

const workerJournals = computed(() =>
  dailyJournalStore.rows.filter(
    r => !isInflowPayment(r) && !r.transferredPaymentId && resolveArchiveName('projects', recordDisplayProject(r)) === props.site.project
  )
);

const workerTotal = computed(() =>
  workerJournals.value.reduce((s, r) => s + Math.round((Number(r.total) || 0) * 100), 0) / 100
);

const workerByPayer = computed(() => {
  const map = new Map<string, { payer: string; count: number; cents: number }>();
  for (const r of workerJournals.value) {
    const p = r.payer || '未填付款人';
    const cur = map.get(p) || { payer: p, count: 0, cents: 0 };
    cur.count++;
    cur.cents += Math.round((Number(r.total) || 0) * 100);
    map.set(p, cur);
  }
  return [...map.values()].map(v => ({ ...v, total: v.cents / 100 })).sort((a, b) => b.total - a.total);
});

const totalCost = computed(() => props.site.invoiced + workerTotal.value);

const monthlyDual = computed(() => {
  const year = String(new Date().getFullYear());
  const inv = Array.from({ length: 12 }, () => 0);
  const pay = Array.from({ length: 12 }, () => 0);
  for (const sup of props.site.suppliers) {
    for (const row of sup.invoices) {
      if ((row.entry.date || '').startsWith(year)) {
        const m = Number(String(row.entry.date).slice(5, 7));
        if (m >= 1 && m <= 12) inv[m - 1]! += row.invoiced;
      }
    }
    for (const share of sup.payments) {
      if ((share.payment.date || '').startsWith(year)) {
        const m = Number(String(share.payment.date).slice(5, 7));
        if (m >= 1 && m <= 12) pay[m - 1]! += share.paid;
      }
    }
  }
  const maxVal = Math.max(1, ...inv, ...pay);
  return inv.map((a, idx) => ({
    month: idx + 1,
    invoiced: a,
    paid: pay[idx]!,
    invPct: a > 0 ? Math.max(6, Math.round((a / maxVal) * 100)) : 0,
    payPct: pay[idx]! > 0 ? Math.max(6, Math.round((pay[idx]! / maxVal) * 100)) : 0,
  }));
});

const costSlices = computed(() => {
  const colors = ['#2563eb', '#60a5fa', '#93c5fd', '#dbeafe'];
  if (costMode.value === 'source') {
    const raw = [
      { label: '工程公账开票', amount: props.site.invoiced },
      { label: '工人垫付（速记）', amount: workerTotal.value },
    ].filter(x => x.amount > 0);
    const sum = raw.reduce((s, x) => s + x.amount, 0) || 1;
    let acc = 0;
    const stops: string[] = [];
    const slices = raw.map((item, i) => {
      const pct = Math.round((item.amount / sum) * 100);
      const start = acc;
      acc += (item.amount / sum) * 100;
      stops.push(`${colors[i % colors.length]} ${start.toFixed(1)}% ${acc.toFixed(1)}%`);
      return { ...item, pct, color: colors[i % colors.length]! };
    });
    return { slices, gradient: slices.length ? `conic-gradient(${stops.join(', ')})` : 'conic-gradient(#e2e8f0 0% 100%)' };
  }

  const buckets = new Map<string, number>([['材料', 0], ['劳务 / 分包', 0], ['机械运输', 0], ['其他费用', 0]]);
  for (const sup of props.site.suppliers) {
    for (const inv of sup.invoices) {
      const tag = inv.entry.expenseTag || '';
      const key = /材料|商品|五金/.test(tag) ? '材料' : /劳务|分包/.test(tag) ? '劳务 / 分包' : /物流|交通|机械|租赁/.test(tag) ? '机械运输' : '其他费用';
      buckets.set(key, (buckets.get(key) || 0) + inv.invoiced);
    }
  }
  buckets.set('其他费用', (buckets.get('其他费用') || 0) + workerTotal.value);
  const arr = [...buckets.entries()].map(([label, amount]) => ({ label, amount }));
  const sum = arr.reduce((s, x) => s + x.amount, 0) || 1;
  let acc = 0;
  const stops: string[] = [];
  const slices = arr.map((item, i) => {
    const pct = Math.round((item.amount / sum) * 100);
    const start = acc;
    acc += (item.amount / sum) * 100;
    stops.push(`${colors[i % colors.length]} ${start.toFixed(1)}% ${acc.toFixed(1)}%`);
    return { ...item, pct, color: colors[i % colors.length]! };
  });
  return { slices, gradient: sum > 1 ? `conic-gradient(${stops.join(', ')})` : 'conic-gradient(#e2e8f0 0% 100%)' };
});

const sortedSuppliers = computed(() => {
  const list = [...props.site.suppliers];
  if (supSort.value === 'unpaid') return list.sort((a, b) => b.unpaid - a.unpaid);
  if (supSort.value === 'name') return list.sort((a, b) => a.supplier.localeCompare(b.supplier, 'zh-CN'));
  return list.sort((a, b) => b.invoiced - a.invoiced);
});

const completeness = computed(() => {
  const allInvs = props.site.suppliers.flatMap(s => s.invoices);
  const origOk = allInvs.filter(i => attachmentKeys.value.has(i.key)).length;
  const allPays = props.site.suppliers.flatMap(s => s.payments.map(p => p.payment));
  const uniquePays = [...new Map(allPays.map(p => [p.id, p])).values()];
  const payOk = uniquePays.filter(p => p.evidenceConfirmed || p.evidenceHash || p.evidenceName || p.cashWithoutEvidence).length;
  return { origOk, origTotal: allInvs.length, payOk, payTotal: uniquePays.length };
});

function exportSiteSummary() {
  const head = ['分供方', '发票数', '累计开票', '累计实付', '待付余额', '付款进度'].join(',');
  const body = sortedSuppliers.value.map(s => [
    s.supplier, s.invoiceCount, s.invoiced, s.paid, s.unpaid, `${Math.round(s.progressPct)}%`,
  ].map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
  downloadBytes(new TextEncoder().encode('\uFEFF' + head + '\n' + body), `${props.site.project}_工地对账汇总.csv`, 'text/csv;charset=utf-8');
  toast(`已导出「${props.site.project}」工地汇总`);
}
</script>

<template>
  <div class="col" style="gap:var(--gap)">
    <div class="row">
      <div class="crumb"><button type="button" @click="emit('back')">工地对账总览</button><AppIcon name="right" :size="14" /><b>{{ site.project }}</b></div>
      <span class="sp1"></span>
      <button type="button" class="v4-btn s" @click="exportSiteSummary"><AppIcon name="download" :size="15" />导出工地汇总</button>
      <button type="button" class="v4-btn s" @click="emit('editArchive', site.project)"><AppIcon name="edit" :size="15" />编辑工地档案</button>
    </div>

    <div class="dhead">
      <span class="avt"><AppIcon name="map" :size="26" /></span>
      <div>
        <h2>{{ site.project }}</h2>
        <div class="row fs12 soft" style="margin-top:6px">
          <span class="pill a">{{ meta.status || '在建' }}</span>
          <span v-if="meta.startDate">{{ meta.startDate }} 起 ·</span>
          <span v-if="meta.defaultBuyer">购买方：{{ meta.defaultBuyer }}</span>
          <span v-if="meta.leader">· 负责人 {{ meta.leader }}</span>
        </div>
      </div>
      <div class="facts">
        <div>累计开票<b>¥{{ formatMoney(site.invoiced) }}</b></div>
        <div>实付<b>¥{{ formatMoney(site.paid) }}</b></div>
        <div>待付<b style="color:var(--wn)">¥{{ formatMoney(site.unpaid) }}</b></div>
        <div>工人垫付<b>¥{{ formatMoney(workerTotal) }}</b></div>
        <div>总成本<b>¥{{ formatMoney(totalCost) }}</b></div>
      </div>
    </div>

    <div class="sd">
      <section class="card">
        <div class="ch">
          <h3>月度开票与实付</h3>
          <small>{{ new Date().getFullYear() }} 年</small>
          <span class="sp1"></span>
          <span class="fs12 muted"><span style="color:#60a5fa">■</span> 开票　<span style="color:#34d399">■</span> 实付</span>
        </div>
        <div class="cb" style="padding-bottom:34px">
          <div class="dual">
            <div v-for="m in monthlyDual" :key="m.month" :title="`${m.month}月：开票 ¥${formatMoney(m.invoiced)} / 实付 ¥${formatMoney(m.paid)}`">
              <div class="pair">
                <i :style="{ height: m.invPct + '%', background: '#60a5fa' }"></i>
                <i :style="{ height: m.payPct + '%', background: '#34d399' }"></i>
              </div>
              <span>{{ m.month }}月</span>
            </div>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="ch">
          <h3>成本构成</h3>
          <div class="segline" style="width:170px;margin-left:auto">
            <button type="button" :class="{ on: costMode === 'category' }" @click="costMode = 'category'">按类别</button>
            <button type="button" :class="{ on: costMode === 'source' }" @click="costMode = 'source'">按来源</button>
          </div>
        </div>
        <div class="cb row" style="gap:20px;flex-wrap:wrap">
          <div class="donut" :style="{ background: costSlices.gradient }">
            <div><b>¥{{ totalCost >= 10000 ? (totalCost / 10000).toFixed(1) + '万' : formatMoney(totalCost) }}</b>总成本</div>
          </div>
          <div class="legend">
            <div v-for="sl in costSlices.slices" :key="sl.label" class="r">
              <i :style="{ background: sl.color }"></i>
              <span>{{ sl.label }}</span>
              <span class="mono">¥{{ formatMoney(sl.amount) }}</span>
              <b class="mono">{{ sl.pct }}%</b>
            </div>
          </div>
        </div>
      </section>
    </div>

    <div class="sd">
      <section class="card">
        <div class="ch">
          <h3>分供方往来</h3>
          <small>{{ site.suppliers.length }} 家</small>
          <span class="sp1"></span>
          <div class="segline" style="width:200px">
            <button type="button" :class="{ on: supSort === 'unpaid' }" @click="supSort = 'unpaid'">待付 ↓</button>
            <button type="button" :class="{ on: supSort === 'invoiced' }" @click="supSort = 'invoiced'">开票</button>
            <button type="button" :class="{ on: supSort === 'name' }" @click="supSort = 'name'">名称</button>
          </div>
        </div>
        <div style="overflow:auto">
          <table class="v4-table">
            <thead><tr><th>分供方</th><th class="n">发票</th><th class="n">开票</th><th class="n">实付</th><th class="n">待付</th><th style="width:150px">进度</th></tr></thead>
            <tbody>
              <tr v-for="sup in sortedSuppliers" :key="sup.supplier">
                <td><b>{{ sup.supplier }}</b></td>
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
              </tr>
              <tr v-if="!sortedSuppliers.length"><td colspan="6" class="empty">暂无分供方往来</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <div class="col" style="gap:var(--gap)">
        <section class="card">
          <div class="ch">
            <h3>工人垫付（速记）</h3>
            <span class="sp1"></span>
            <button type="button" class="lnk fs12" @click="emit('openBookkeeping', site.project)">去工人费用报销 ›</button>
          </div>
          <div class="cb">
            <div v-for="w in workerByPayer" :key="w.payer" class="irow2">
              <AppIcon name="user" :size="15" />{{ w.payer }}<span class="muted">{{ w.count }} 笔</span><b>¥{{ formatMoney(w.total) }}</b>
            </div>
            <div v-if="!workerByPayer.length" class="empty" style="padding:18px">暂无工人速记记录</div>
          </div>
        </section>

        <section class="card">
          <div class="ch"><h3>资料完整度</h3></div>
          <div class="cb">
            <div class="irow2">
              <span class="st" :class="completeness.origOk === completeness.origTotal ? 'ok' : 'wn'"><AppIcon :name="completeness.origOk === completeness.origTotal ? 'check' : 'alert'" :size="12" /></span>
              发票原件<b>{{ completeness.origOk }} / {{ completeness.origTotal }}</b>
            </div>
            <div class="irow2">
              <span class="st" :class="completeness.payOk === completeness.payTotal ? 'ok' : 'wn'"><AppIcon :name="completeness.payOk === completeness.payTotal ? 'check' : 'alert'" :size="12" /></span>
              付款回单<b>{{ completeness.payOk }} / {{ completeness.payTotal }}</b>
            </div>
            <div class="irow2">
              <span class="st ok"><AppIcon name="check" :size="12" /></span>
              工地分摊已确认<b>{{ completeness.origTotal }} / {{ completeness.origTotal }}</b>
            </div>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sd { display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr); gap: var(--gap); }
.dual { display: flex; align-items: flex-end; gap: 10px; height: 185px; padding: 0 4px; border-bottom: 1px solid var(--bd); }
.dual > div { flex: 1; display: flex; flex-direction: column; align-items: center; height: 100%; justify-content: flex-end; gap: 6px; }
.dual .pair { display: flex; gap: 3px; align-items: flex-end; height: 100%; width: 100%; justify-content: center; }
.dual .pair i { width: 38%; border-radius: 4px 4px 0 0; min-height: 2px; }
.dual span { font-size: 11px; color: var(--tx3); position: relative; top: 20px; }
.irow2 { display: flex; align-items: center; gap: 10px; padding: 10px 0; border-bottom: 1px solid var(--bd2); font-size: 12.5px; }
.irow2:last-child { border-bottom: 0; }
.irow2 b { margin-left: auto; font-variant-numeric: tabular-nums; }
.lnk { border: 0; background: transparent; padding: 0; color: var(--a); cursor: pointer; }
@media (max-width: 1080px) { .sd { grid-template-columns: 1fr; } }
</style>
