<script setup lang="ts">
import UiDataTable from '../components/ui/UiDataTable.vue';
import { priceColumns } from '../components/supplier-table-columns';
// 单价对比（issue #7）：行=材料（归一化+手动并组），列=供应商，单元格=最近价(+区间)，高亮最低价。
// 数据源：store 当前已识别明细 + 导入的历史「送货单整理汇总.xlsx」。
import { computed, ref } from "vue";
import { store } from "../store";
import {
  aggregateItems,
  buildPriceCompare,
  mergeGroups,
  splitGroup,
  loadManualGroups,
  saveManualGroups,
} from "../lib/material-prices.ts";
import { flushLocalData } from "../lib/local-data";
import type { ManualGroups } from "../lib/material-prices";
import { downloadBytes } from "../lib/file-utils.ts";
import { saveBytesToChosenDir } from "../lib/invoice-export-package";
import { toast, toastError, toastInfo, toastWarn } from "../lib/toast";

import { directory } from '../lib/expense-directory.ts';
import { supplierStore, matchSupplierExact } from '../lib/supplier-directory.ts';
type ComparisonRow = ReturnType<typeof buildPriceCompare>['rows'][number];
const importedObs = ref<import('../lib/material-prices').Observation[]>([]); // 历史 Excel 导入的观测点
const manualGroups = ref(loadManualGroups());
const siteFilter = ref(""); // "" = 全部工地汇总
const selectedKeys = ref<(string|number)[]>([]);
const supplierSlot = (name:string) => 'cell-supplier:' + name;
const columns = computed(() => priceColumns(compare.value.suppliers));


const siteOptions = computed(() => [{ value: "", label: "全部工地（汇总）" }, ...[...new Set([...directory.projects,...store.partitions.map(p=>p.name),...importedObs.value.map(o=>o.site)].filter(Boolean))].map(name=>({value:name,label:name}))]);
const obs = computed(() => [...aggregateItems(store.files, store.partitions), ...importedObs.value].map(o=>({...o,supplier:matchSupplierExact(supplierStore.list,o.supplier)?.supplier.name||o.supplier})));
const compare = computed(() => buildPriceCompare(obs.value, { manualGroups: manualGroups.value, site: siteFilter.value }));

function fmtCell(v:ComparisonRow['bySupplier'][string]|undefined) {
  if (!v) return "";
  return v.min === v.max ? String(v.recent) : `${v.recent}（${v.min}~${v.max}）`;
}

async function persistGroups(next:ManualGroups) {
  try {
    saveManualGroups(next);
    manualGroups.value=next;
    await flushLocalData();
    return true;
  } catch (error) {
    toastError('材料分组保存失败：'+(error instanceof Error ? error.message : String(error)));
    return false;
  }
}
async function mergeSelected() {
  const keys = new Set(selectedKeys.value);
  const recs = compare.value.rows.filter(row => keys.has(row.key));
  if (recs.length < 2) {
    toastWarn("勾选至少 2 行同类材料再并组。");
    return;
  }
  if (!await persistGroups(mergeGroups(manualGroups.value, recs[0]!.key, recs.map(r => r.key)))) return;
  toast(`已并组 ${recs.length} 项 → 「${recs[0]!.name}」。`);
}
async function splitRow(row:ComparisonRow) {
  if (!await persistGroups(splitGroup(manualGroups.value, row.key))) return;
  toastInfo(`已拆分「${row.name}」。`);
}

async function onImportPick([file]:File[]) {
  if (!file) {
    toastWarn("请选择 .xlsx / .xls（送货单整理汇总）。");
    return;
  }
  try {
    const { importHistoryWorkbookItems } = await import('../lib/price-compare.ts');
    const items = importHistoryWorkbookItems(new Uint8Array(await file.arrayBuffer()));
    if (!items.length) {
      toastWarn("没读到可对比的明细（确认是「送货单整理汇总.xlsx」）。");
      return;
    }
    importedObs.value = [...importedObs.value, ...items];
    toast(`已导入历史明细 ${items.length} 条。`);
  } catch (err) {
    toastError("导入失败：" + (err instanceof Error ? err.message : String(err)));
  }
}

async function exportExcel() {
  if (!compare.value.rows.length) {
    toastWarn("没有可导出的对比数据。");
    return;
  }
  const name = "材料单价对比.xlsx";
  const mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  let bytes;
  try {
    const { exportPriceCompareWorkbookBytes } = await import('../lib/price-compare.ts');
    bytes = exportPriceCompareWorkbookBytes(compare.value);
    const r = await saveBytesToChosenDir(bytes, name);
    if (r.canceled) toastInfo("已取消导出。");
    else if (r.fallbackDownload) { downloadBytes(bytes, name, mime); toastInfo("已下载单价对比 Excel。"); }
    else toast(`已保存：${r.saved}`);
  } catch (e) {
    if (!bytes) { toastError("生成工作簿失败：" + (e instanceof Error ? e.message : String(e))); return; }
    downloadBytes(bytes, name, mime);
    toastWarn("保存目录失败，已改为下载。");
  }
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-2.5">
    <header class="ui-toolbar min-h-11.5 flex-wrap gap-2 py-1.5">
      <h1 class="m-0 whitespace-nowrap text-sm font-semibold">材料单价对比</h1>
      <span class="text-ink-soft text-xs">跨分供方对比同一材料单价 · 支持勾选手动并组</span>
      <div class="ml-auto flex items-center gap-1.5 flex-wrap">
        <select v-model="siteFilter" class="ui-input w-42">
          <option v-for="o in siteOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
        </select>
        <button class="ui-btn" :disabled="!compare.rows.length" @click="mergeSelected">并组所选</button>
        <ImportFileDialog label="导入历史 Excel" compact @files="onImportPick" />
        <button class="ui-btn" :disabled="!compare.rows.length" @click="exportExcel">导出 Excel</button>
      </div>
    </header>

    <div class="ui-panel min-h-[380px] flex-1 overflow-hidden p-2">
      <UiDataTable label="材料单价对比" :columns="columns" :rows="compare.rows" :row-key="row => row.key" v-model:selected="selectedKeys" selectable resizable :empty-text="'还没有可对比的明细。先在「送货单整理」识别送货单，或点「导入历史 Excel」。'">
        <template #cell-seq="{ index }">{{ index + 1 }}</template>
        <template #cell-name="{ row }">
            <div class="font-600">{{ row.name }}</div>
            <div v-if="row.names.length > 1" class="text-ink-soft text-[11px]" :title="row.names.join(' / ')">含 {{ row.names.length }} 种写法</div>
          </template>
        <template v-for="supplier in compare.suppliers" :key="supplier" #[supplierSlot(supplier)]="{ row, column }">
            <span v-if="row.bySupplier[column.label]" :class="row.lowest === column.label ? 'text-success font-700' : ''" :title="row.lowest === column.label ? '最低价' : ''">
              {{ fmtCell(row.bySupplier[column.label]) }}<span v-if="row.lowest === column.label"> ✓</span>
            </span>
            <span v-else class="text-ink-soft">—</span>
          </template>
        <template #cell-lowest="{ row }"><span class="text-success font-600">{{ row.lowest || "—" }}</span></template>
        <template #cell-actions="{ row }">
            <button v-if="row.names.length > 1" class="btn px-2 py-1 text-xs" title="解除该组的手动并组" @click="splitRow(row)">拆分</button>
          </template>
      </UiDataTable>
    </div>
  </div>
</template>
