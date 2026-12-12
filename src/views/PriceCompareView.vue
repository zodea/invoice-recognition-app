<script setup lang="ts">
import UiDataTable from '../components/ui/UiDataTable.vue';
import AppIcon from '../components/AppIcon.vue';
import { priceColumns } from '../components/supplier-table-columns';
import { computed, ref, shallowRef, watch } from 'vue';
import { store } from '../store';
import {
  aggregateItems,
  buildPriceCompare,
  mergeGroups,
  splitGroup,
  loadManualGroups,
  saveManualGroups,
  type ManualGroups,
  type Observation,
} from '../lib/material-prices.ts';
import { flushLocalData } from '../lib/local-data';
import { downloadBytes } from '../lib/file-utils.ts';
import { saveBytesToChosenDir } from '../lib/invoice-export-package';
import { toast, toastError, toastInfo, toastWarn } from '../lib/toast';
import { directory } from '../lib/expense-directory.ts';
import { supplierStore, matchSupplierExact } from '../lib/supplier-directory.ts';
import { formatMoney } from '../lib/format.ts';

type ComparisonRow = ReturnType<typeof buildPriceCompare>['rows'][number];

const importedObs = ref<Observation[]>([]);
const manualGroups = ref(loadManualGroups());
const siteFilter = ref('');
const searchQuery = ref('');
const selectedKeys = ref<(string | number)[]>([]);
const viewMode = shallowRef<'trend' | 'matrix'>('trend');
const activeMaterialKey = shallowRef('');

const supplierSlot = (name: string) => 'cell-supplier:' + name;
const columns = computed(() => priceColumns(compare.value.suppliers));

const siteOptions = computed(() => [
  { value: '', label: '全部工地' },
  ...[...new Set([...directory.projects, ...store.partitions.map(p => p.name), ...importedObs.value.map(o => o.site)].filter(Boolean))].map(name => ({ value: name, label: name })),
]);

const obs = computed(() =>
  [...aggregateItems(store.files, store.partitions), ...importedObs.value].map(o => ({
    ...o,
    supplier: matchSupplierExact(supplierStore.list, o.supplier)?.supplier.name || o.supplier,
  }))
);

const compare = computed(() => buildPriceCompare(obs.value, { manualGroups: manualGroups.value, site: siteFilter.value }));

const filteredRows = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  if (!q) return compare.value.rows;
  return compare.value.rows.filter(r => r.name.toLowerCase().includes(q) || r.names.some(n => n.toLowerCase().includes(q)));
});

watch(filteredRows, rows => {
  if (rows.length && !rows.some(r => r.key === activeMaterialKey.value)) {
    activeMaterialKey.value = rows[0]!.key;
  }
}, { immediate: true });

const activeRow = computed(() => filteredRows.value.find(r => r.key === activeMaterialKey.value) || filteredRows.value[0] || null);

/* ---- 走势图与分供方偏差统计 ---- */
function rowStats(row: ComparisonRow) {
  const supEntries = Object.entries(row.bySupplier);
  const prices = supEntries.map(([, v]) => v.recent).filter(n => Number.isFinite(n));
  const avg = prices.length ? prices.reduce((s, p) => s + p, 0) / prices.length : 0;
  const maxPrice = prices.length ? Math.max(...prices) : 0;
  const maxDevPct = avg > 0 ? Math.round(((maxPrice - avg) / avg) * 100) : 0;
  const count = supEntries.reduce((s, [, v]) => s + (v.count || 1), 0);
  const latest = prices[0] ?? 0;
  return { avg, maxDevPct, supplierCount: supEntries.length, count, latest };
}

const activeTrend = computed(() => {
  const row = activeRow.value;
  if (!row) return { points: [], avg: 0, polyline: '', avgY: 110, supplierTable: [] };
  const nameSet = new Set(row.names);
  const matching = obs.value
    .filter(o => (!siteFilter.value || o.site === siteFilter.value) && (nameSet.has(o.name) || o.name === row.name))
    .filter(o => Number.isFinite(o.price) && o.price > 0)
    .sort((a, b) => (a.date || '').localeCompare(b.date || ''));

  const prices = matching.map(m => m.price);
  const avg = prices.length ? prices.reduce((s, p) => s + p, 0) / prices.length : rowStats(row).avg;
  const minP = prices.length ? Math.min(...prices) * 0.92 : 0;
  const maxP = prices.length ? Math.max(...prices) * 1.08 : 100;
  const span = Math.max(0.01, maxP - minP);

  const points = matching.map((m, i) => {
    const x = matching.length === 1 ? 400 : 40 + (i / (matching.length - 1)) * 720;
    const y = 180 - ((m.price - minP) / span) * 150;
    return { x: Math.round(x), y: Math.round(y), date: m.date || '—', supplier: m.supplier, price: m.price };
  });
  const avgY = Math.round(180 - ((avg - minP) / span) * 150);

  const supplierTable = Object.entries(row.bySupplier).map(([supplier, v]) => {
    const supObs = matching.filter(m => m.supplier === supplier);
    const supAvg = supObs.length ? supObs.reduce((s, x) => s + x.price, 0) / supObs.length : (v.min + v.max) / 2;
    const devPct = avg > 0 ? Math.round(((v.recent - avg) / avg) * 1000) / 10 : 0;
    const lastDate = supObs.at(-1)?.date || '—';
    return { supplier, recent: v.recent, avg: supAvg, devPct, lastDate };
  }).sort((a, b) => a.recent - b.recent);

  return {
    points,
    avg,
    polyline: points.map(p => `${p.x},${p.y}`).join(' '),
    avgY: Math.max(20, Math.min(180, avgY)),
    supplierTable,
  };
});

function fmtCell(v: ComparisonRow['bySupplier'][string] | undefined) {
  if (!v) return '';
  return v.min === v.max ? String(v.recent) : `${v.recent}（${v.min}~${v.max}）`;
}

async function persistGroups(next: ManualGroups) {
  try {
    saveManualGroups(next);
    manualGroups.value = next;
    await flushLocalData();
    return true;
  } catch (error) {
    toastError('材料分组保存失败：' + (error instanceof Error ? error.message : String(error)));
    return false;
  }
}

async function mergeSelected() {
  const keys = new Set(selectedKeys.value);
  const recs = compare.value.rows.filter(row => keys.has(row.key));
  if (recs.length < 2) { toastWarn('勾选至少 2 行同类材料再并组。'); return; }
  if (!await persistGroups(mergeGroups(manualGroups.value, recs[0]!.key, recs.map(r => r.key)))) return;
  selectedKeys.value = [];
  toast(`已并组 ${recs.length} 项 → 「${recs[0]!.name}」。`);
}

async function splitRow(row: ComparisonRow) {
  if (!await persistGroups(splitGroup(manualGroups.value, row.key))) return;
  toastInfo(`已拆分「${row.name}」。`);
}

async function onImportPick([file]: File[]) {
  if (!file) { toastWarn('请选择 .xlsx / .xls（送货单整理汇总）。'); return; }
  try {
    const { importHistoryWorkbookItems } = await import('../lib/price-compare.ts');
    const items = importHistoryWorkbookItems(new Uint8Array(await file.arrayBuffer()));
    if (!items.length) { toastWarn('没读到可对比的明细（确认是「送货单整理汇总.xlsx」）。'); return; }
    importedObs.value = [...importedObs.value, ...items];
    toast(`已导入历史明细 ${items.length} 条。`);
  } catch (err) {
    toastError('导入失败：' + (err instanceof Error ? err.message : String(err)));
  }
}

async function exportExcel() {
  if (!compare.value.rows.length) { toastWarn('没有可导出的对比数据。'); return; }
  const name = '材料单价对比.xlsx';
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  let bytes;
  try {
    const { exportPriceCompareWorkbookBytes } = await import('../lib/price-compare.ts');
    bytes = exportPriceCompareWorkbookBytes(compare.value);
    const r = await saveBytesToChosenDir(bytes, name);
    if (r.canceled) toastInfo('已取消导出。');
    else if (r.fallbackDownload) { downloadBytes(bytes, name, mime); toastInfo('已下载单价对比 Excel。'); }
    else toast(`已保存：${r.saved}`);
  } catch (e) {
    if (!bytes) { toastError('生成工作簿失败：' + (e instanceof Error ? e.message : String(e))); return; }
    downloadBytes(bytes, name, mime);
    toastWarn('保存目录失败，已改为下载。');
  }
}
</script>

<template>
  <section class="v4-page fill" aria-label="材料单价对比">
    <header class="ph">
      <span class="hic"><AppIcon name="chart" :size="22" /></span>
      <div>
        <h1>单价对比</h1>
        <p>同一材料在不同供应商、不同时间的单价走势与偏差</p>
      </div>
      <div class="sp1"></div>
      <div class="acts">
        <input v-model="searchQuery" type="search" class="in sr" style="width:210px" placeholder="搜索材料名称" />
        <select v-model="siteFilter" class="sel" style="width:145px" aria-label="筛选工地">
          <option v-for="o in siteOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
        </select>
        <div class="vt" role="group" aria-label="切换视图">
          <button type="button" :class="{ on: viewMode === 'trend' }" @click="viewMode = 'trend'">走势</button>
          <button type="button" :class="{ on: viewMode === 'matrix' }" @click="viewMode = 'matrix'">矩阵表</button>
        </div>
        <button type="button" class="v4-btn" :disabled="selectedKeys.length < 2" @click="mergeSelected">并组所选</button>
        <ImportFileDialog label="导入历史 Excel" compact @files="onImportPick" />
        <button type="button" class="v4-btn" :disabled="!compare.rows.length" @click="exportExcel">导出 Excel</button>
      </div>
    </header>

    <!-- v4 走势对比视图（默认） -->
    <div v-if="viewMode === 'trend'" class="price-grid">
      <aside class="card" style="min-height:0">
        <div class="ch">
          <h3>材料</h3>
          <small>{{ filteredRows.length }} 种</small>
        </div>
        <div class="qlist">
          <div
            v-for="row in filteredRows"
            :key="row.key"
            class="qi"
            :class="{ on: activeRow?.key === row.key }"
            @click="activeMaterialKey = row.key"
          >
            <input v-model="selectedKeys" type="checkbox" :value="row.key" style="margin-top:3px" @click.stop />
            <div class="bd">
              <div class="t">
                <strong>{{ row.name }}</strong>
                <b class="mono">¥{{ formatMoney(rowStats(row).latest) }}</b>
              </div>
              <div class="m">
                <span>{{ rowStats(row).supplierCount }} 家供应商 · {{ rowStats(row).count }} 次</span>
                <span :style="rowStats(row).maxDevPct > 5 ? 'color:var(--er)' : ''">
                  {{ rowStats(row).maxDevPct > 0 ? `最高 +${rowStats(row).maxDevPct}%` : '±0%' }}
                </span>
              </div>
              <div v-if="row.names.length > 1" class="row mt-1">
                <span class="pill n" style="height:20px">含 {{ row.names.length }} 种写法</span>
                <button type="button" class="v4-btn s g ml-auto" @click.stop="splitRow(row)">拆分</button>
              </div>
            </div>
          </div>
          <div v-if="!filteredRows.length" class="empty">
            还没有可对比的材料明细。先在「送货单整理」识别送货单，或点「导入历史 Excel」。
          </div>
        </div>
      </aside>

      <section class="card" style="min-height:0;overflow:auto">
        <template v-if="activeRow">
          <div class="ch">
            <h3>{{ activeRow.name }} · 单价走势</h3>
            <span class="sp1"></span>
            <span class="pill a">均价 ¥{{ formatMoney(activeTrend.avg) }}</span>
          </div>
          <div class="cb">
            <svg viewBox="0 0 800 210" style="width:100%;height:210px;display:block">
              <g stroke="#eef1f5">
                <path d="M40 25H760M40 75H760M40 125H760M40 175H760" />
              </g>
              <line x1="40" :y1="activeTrend.avgY" x2="760" :y2="activeTrend.avgY" stroke="#94a3b8" stroke-width="1.5" stroke-dasharray="5 5" />
              <polyline v-if="activeTrend.points.length > 1" fill="none" stroke="var(--a)" stroke-width="3" stroke-linejoin="round" :points="activeTrend.polyline" />
              <g fill="var(--a)">
                <circle v-for="(pt, idx) in activeTrend.points" :key="idx" :cx="pt.x" :cy="pt.y" r="5">
                  <title>{{ pt.date }} · {{ pt.supplier }} · ¥{{ formatMoney(pt.price) }}</title>
                </circle>
              </g>
            </svg>

            <table class="v4-table" style="margin-top:14px">
              <thead>
                <tr><th>供应商</th><th class="n">最近单价</th><th class="n">均价</th><th class="n">偏差</th><th>最近日期</th></tr>
              </thead>
              <tbody>
                <tr v-for="s in activeTrend.supplierTable" :key="s.supplier">
                  <td><b>{{ s.supplier }}</b></td>
                  <td class="n">¥{{ formatMoney(s.recent) }}</td>
                  <td class="n soft">¥{{ formatMoney(s.avg) }}</td>
                  <td class="n" :style="s.devPct > 0 ? 'color:var(--er)' : s.devPct < 0 ? 'color:var(--ok)' : ''">
                    {{ s.devPct > 0 ? `+${s.devPct}%` : `${s.devPct}%` }}
                  </td>
                  <td class="soft">{{ s.lastDate }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
        <div v-else class="empty" style="flex:1">选择左侧材料查看单价走势与供应商对比</div>
      </section>
    </div>

    <!-- 矩阵表视图 -->
    <div v-else class="card p-2" style="flex:1;min-height:360px">
      <UiDataTable
        label="材料单价对比"
        :columns="columns"
        :rows="filteredRows"
        :row-key="row => row.key"
        v-model:selected="selectedKeys"
        selectable
        resizable
        empty-text="还没有可对比的明细。先在「送货单整理」识别送货单，或点「导入历史 Excel」。"
      >
        <template #cell-seq="{ index }">{{ index + 1 }}</template>
        <template #cell-name="{ row }">
          <div class="font-600">{{ row.name }}</div>
          <div v-if="row.names.length > 1" class="text-ink-soft text-[11px]" :title="row.names.join(' / ')">含 {{ row.names.length }} 种写法</div>
        </template>
        <template v-for="supplier in compare.suppliers" :key="supplier" #[supplierSlot(supplier)]="{ row, column }">
          <span v-if="row.bySupplier[column.label]" :class="row.lowest === column.label ? 'text-ok font-700' : ''">
            {{ fmtCell(row.bySupplier[column.label]) }}<span v-if="row.lowest === column.label"> ✓</span>
          </span>
          <span v-else class="text-ink-soft">—</span>
        </template>
        <template #cell-lowest="{ row }"><span class="text-ok font-600">{{ row.lowest || '—' }}</span></template>
        <template #cell-actions="{ row }">
          <button v-if="row.names.length > 1" class="ui-btn-sm" @click="splitRow(row)">拆分</button>
        </template>
      </UiDataTable>
    </div>
  </section>
</template>

<style scoped>
.price-grid {
  display: grid;
  grid-template-columns: 340px minmax(0, 1fr);
  gap: var(--gap);
  flex: 1;
  min-height: 0;
}
.qlist { flex: 1; overflow: auto; padding: 10px; }
.qi {
  display: flex;
  gap: 10px;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid transparent;
  margin-bottom: 6px;
  position: relative;
  cursor: pointer;
}
.qi:hover { background: #f7f8fa; }
.qi.on { background: var(--a-s); border-color: var(--a-l); }
.qi.on::before {
  content: "";
  position: absolute;
  left: -1px;
  top: 12px;
  bottom: 12px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--a);
}
.qi .bd { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.qi .t { display: flex; justify-content: space-between; gap: 8px; }
.qi .t strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13.5px; }
.qi .m { display: flex; justify-content: space-between; font-size: 12px; color: var(--tx3); }
@media (max-width: 960px) {
  .price-grid { grid-template-columns: 1fr; }
}
</style>
