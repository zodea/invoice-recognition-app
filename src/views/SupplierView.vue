<script setup lang="ts">
import { UiModal } from "../components/ui/modal";
import UiDataTable from '../components/ui/UiDataTable.vue';
import { supplierColumns } from '../components/supplier-table-columns';
import { useDebouncedFilter } from '../composables/useDebouncedFilter.ts';
import { computed, ref } from "vue";
import { invoiceStore } from "../invoiceStore.ts";
import {
  supplierStore,
  saveSuppliers,
  emptySupplier,
  collectFromInvoices,
  companySearchUrl,
  normalizeCompanyName,
} from "../lib/supplier-directory.ts";
import { openExternal } from "../lib/open-external";
import { downloadBytes } from "../lib/file-utils.ts";
import { saveBytesToChosenDir } from "../lib/invoice-export-package";
import { toast, toastError, toastInfo, toastWarn } from "../lib/toast";

import { directory } from '../lib/expense-directory.ts';
import { useConfirmation } from '../composables/useConfirmation.ts';
import { SUPPLIER_TYPES } from '../lib/supplier-schema.ts';
const {confirmation,requestConfirmation,answerConfirmation}=useConfirmation();
type Supplier = import('../lib/supplier-types').Supplier;
type ImportResult = ReturnType<typeof import('../lib/supplier-db').importSuppliersWorkbookBytes>;
const db=supplierStore;
const typeOpen=ref(false),selectedType=ref(SUPPLIER_TYPES[0]),typeFilter=ref(''),importResult=ref<ImportResult|null>(null);
const query = ref("");


// 编辑状态：editingId = 行 id；新增时先 push 草稿再编辑
const editingId = ref("");
const draft = ref(emptySupplier());

function persist(next:Supplier) {
  saveSuppliers(db.list.map(row => row.id === next.id ? next : row));
}

const { applied: appliedQuery } = useDebouncedFilter(query);
const filtered = computed(() => {
  const q = normalizeCompanyName(appliedQuery.value);
  return db.list.filter((s) => {
    if(typeFilter.value && (s.type||SUPPLIER_TYPES[0])!==typeFilter.value)return false;
    if(!q)return true;
    const hay = [s.name, ...(s.aliases || []), s.taxNo, s.contact, s.phone, s.note].map(normalizeCompanyName).join("|");
    return hay.includes(q);
  });
});

function startAdd(){typeOpen.value=true;}
function confirmType(){draft.value={...emptySupplier(),type:selectedType.value ?? '大宗供应商'};editingId.value='__new__';typeOpen.value=false;}
function startEdit(s:Supplier){draft.value={...emptySupplier(),...s};editingId.value=s.id;}
function saved(again:boolean){editingId.value='';if(again)startAdd();}
async function remove(s:Supplier){if(!await requestConfirmation('删除分供方','删除「'+s.name+'」的档案？历史票据仍保留原名称。'))return;try{saveSuppliers(db.list.filter(x=>x.id!==s.id));toastInfo('已删除：'+s.name);}catch(e){toastError((e instanceof Error ? e.message : String(e)));}}
async function downloadTemplate(){try{const response=await fetch(new URL('../assets/supplier-import.xlsx',import.meta.url));if(!response.ok)throw new Error('模板读取失败');const { withSupplierTemplateOptions } = await import('../lib/supplier-template.ts');const bytes=withSupplierTemplateOptions(new Uint8Array(await response.arrayBuffer()),{projects:directory.projects,suppliers:db.list});const name='分供方批量导入模板（下拉选项）.xlsx';const r=await saveBytesToChosenDir(bytes,name);if(r.fallbackDownload)downloadBytes(bytes,name,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');else if(!r.canceled)toast('模板已保存');}catch(e){toastError((e instanceof Error ? e.message : String(e)));}}

async function jumpSearch(s:Supplier) {
  try {
    await openExternal(companySearchUrl(s.name));
  } catch (e) {
    toastError("打开爱企查失败：" + (e instanceof Error ? e.message : String(e)));
  }
}

// 公司详情（合作工地/材料单价/采购支付记录）
const detailOpen = ref(false);
const detailSupplierId = ref('');
const detailSupplier = computed(() => db.list.find(row => row.id === detailSupplierId.value) ?? null);
function openDetail(s:Supplier) {
  detailSupplierId.value = s.id;
  detailOpen.value = true;
}
function editFromDetail(s:Supplier) {
  detailOpen.value = false;
  startEdit(s);
}

function collectNow() {
  const done = invoiceStore.invoices.filter((i) => i.status === "done");
  const invoices = [...done, ...Object.values(invoiceStore.ledger).map(fields => ({ fields }))];
  if (!invoices.length) {
    toastWarn("当前工作区和历史台账均无可收集的发票。");
    return;
  }
  const next=JSON.parse(JSON.stringify(db.list));
  const r = collectFromInvoices(next, invoices);
  saveSuppliers(next);
  if (r.added || r.updated) toast(`从发票收集完成：新增 ${r.added} 家，补充 ${r.updated} 家。`);
  else toastInfo("没有新的销售方可收集。");
}

async function exportExcel() {
  if (!db.list.length) {
    toastWarn("分供方列表为空。");
    return;
  }
  const name = "分供方资料.xlsx";
  const mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  let bytes;
  try {
    const { exportSuppliersWorkbookBytes } = await import('../lib/supplier-db.ts');
    bytes = exportSuppliersWorkbookBytes(db.list);
    const r = await saveBytesToChosenDir(bytes, name);
    if (r.canceled) toastInfo("已取消导出。");
    else if (r.fallbackDownload) { downloadBytes(bytes, name, mime); toastInfo("已下载分供方资料 Excel。"); }
    else toast(`已保存：${r.saved}`);
  } catch (e) {
    if (!bytes) { toastError("生成工作簿失败：" + (e instanceof Error ? e.message : String(e))); return; }
    downloadBytes(bytes, name, mime);
    toastWarn("保存目录失败，已改为下载。");
  }
}

async function onImportPick([file]:File[]) {
  if (!file) {
    toastWarn("请选择 .xlsx / .xls 文件。");
    return;
  }
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const next=JSON.parse(JSON.stringify(db.list));
    const { importSuppliersWorkbookBytes } = await import('../lib/supplier-db.ts');
    const r = importSuppliersWorkbookBytes(next, bytes);
    saveSuppliers(next);
    importResult.value=r;
    toast(`导入完成：读取 ${r.imported} 行，新增 ${r.added} 家，补充 ${r.updated} 家。`);
  } catch (err) {
    toastError("导入失败：" + (err instanceof Error ? err.message : String(err)));
  }
}

</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-2.5">
    <header class="ui-toolbar min-h-11.5 flex-wrap gap-2 py-1.5">
      <h1 class="m-0 whitespace-nowrap text-sm font-semibold">分供方库</h1>
      <span class="text-ink-soft text-xs">共 {{ db.list.length }} 家 · 供日常记账、送货单简称映射与单价对比共用</span>
      <div class="ml-auto flex items-center gap-1.5 flex-wrap">
        <select v-model="typeFilter" class="ui-input supplier-type-filter" aria-label="分供方类型筛选"><option value="">全部类型</option><option v-for="type in SUPPLIER_TYPES" :key="type">{{ type }}</option></select>
        <input v-model="query" class="ui-input w-52" placeholder="搜索 名称/别名/税号/联系人" />
        <button class="ui-btn-primary" @click="startAdd">+ 新增分供方</button>
        <button class="ui-btn" @click="collectNow">从工作区和台账收集</button>
        <button class="ui-btn" @click="downloadTemplate">下载模板</button>
        <ImportFileDialog label="导入 Excel" compact @files="onImportPick" />
        <button class="ui-btn" :disabled="!db.list.length" @click="exportExcel">导出 Excel</button>
      </div>
    </header>

    <SupplierForm v-if="editingId" :key="draft.id" :record="draft" :is-new="editingId==='__new__'" @close="editingId=''" @saved="saved" />
    <UiModal.Root :model-value="typeOpen" @update:model-value="typeOpen=$event"><UiModal.Content class="supplier-choice"><UiModal.Title>新建分供方</UiModal.Title><UiModal.Description>选择分供方类型，填写对应资料。</UiModal.Description><label v-for="type in SUPPLIER_TYPES" :key="type"><input v-model="selectedType" type="radio" :value="type" name="supplier-type" />{{ type }}</label><footer><button class="btn" @click="typeOpen=false">取消</button><button class="btn-primary" @click="confirmType">确定</button></footer></UiModal.Content></UiModal.Root>
    <UiModal.Root :model-value="!!importResult" @update:model-value="value=>{if(!value)importResult=null}"><UiModal.Content class="supplier-import-result"><UiModal.Title>批量导入结果</UiModal.Title><UiModal.Description v-if="importResult">成功读取 {{ importResult.imported }} 行，新增 {{ importResult.added }} 家，补充 {{ importResult.updated }} 家。资料和附件可稍后在编辑界面补全。</UiModal.Description><ul v-if="importResult?.errors.length"><li v-for="(error,index) in importResult.errors" :key="index">{{ error.sheet }} 第 {{ error.row }} 行 · {{ error.name }}：{{ error.message }}</li></ul><p v-else>没有发现格式错误。</p><button class="btn-primary" @click="importResult=null">知道了</button></UiModal.Content></UiModal.Root>
    <ConfirmAction :request="confirmation" @answer="answerConfirmation" />

    <!-- 列表：固定表头 + 固定首列(公司全称)/尾列(操作)，超宽超高滚动 -->
    <div class="ui-panel min-h-[380px] flex-1 overflow-hidden p-2">
      <UiDataTable label="分供方列表" :columns="supplierColumns" :rows="filtered" :row-key="row => row.id" resizable :empty-text="db.list.length ? '没有匹配的分供方。' : '还没有分供方。可手动新增、从已识别发票收集，或导入现有 Excel。'">
        <template #cell-seq="{ index }">{{ index + 1 }}</template>
        <template #cell-name="{ row }">
            <button class="border-none bg-transparent p-0 text-brand font-600 cursor-pointer hover:underline text-left" style="max-width: 100%" @click="openDetail(row)">
              <MiddleEllipsis :text="row.name" />
            </button>
          </template>
        <template #cell-aliases="{ row }">{{ [row.shortName,...(row.aliases || [])].filter(Boolean).join("、") }}</template>
        <template #cell-type="{ row }">{{ row.type || SUPPLIER_TYPES[0] }}<br /><small class="text-ink-soft">{{ row.status || '待补全' }} · {{ (row.attachments || []).length }} 个附件</small></template>
        <template #cell-contact="{ row }">{{ [row.contact, row.contactPhone || row.phone].filter(Boolean).join(" / ") }}</template>
        <template #cell-actions="{ row }">
            <div class="flex items-center gap-2">
              <button class="supplier-action" @click="openDetail(row)">详情</button>
              <button class="supplier-action" title="在爱企查搜索该公司（免登录）" @click="jumpSearch(row)">爱企查</button>
              <button class="supplier-action" @click="startEdit(row)">编辑</button>
              <button class="supplier-action danger" @click="remove(row)">删除</button>
            </div>
          </template>
      </UiDataTable>
    </div>

    <SupplierDetail v-model:open="detailOpen" :supplier="detailSupplier" @changed="persist" @edit="editFromDetail" />
  </div>
</template>

<style scoped>
.supplier-type-filter{width:150px!important;min-width:150px}
.supplier-action{border:0;background:transparent;padding:2px 3px;color:#1867c0;font-size:12px;cursor:pointer;white-space:nowrap}
.supplier-action:hover{text-decoration:underline}
.supplier-action.danger{color:#b91c1c}
.supplier-choice-overlay{position:fixed;inset:0;background:#15263c66;z-index:60}.supplier-choice,.supplier-import-result{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:61;width:min(560px,90vw);max-height:80vh;overflow:auto;background:white;border:1px solid #e2e8f0;box-shadow:0 20px 60px rgba(15,23,42,.22);border-radius:10px;padding:24px;outline:none}.supplier-choice h2,.supplier-import-result h2{font-size:21px;margin:0 0 15px}.supplier-choice p,.supplier-import-result p{color:#7c8998;font-size:13px}.supplier-choice label{display:flex;align-items:center;gap:12px;padding:12px 4px}.supplier-choice input{width:18px;height:18px;accent-color:#1769cb}.supplier-choice footer{display:flex;justify-content:flex-end;gap:12px;border-top:1px solid #e5eaf0;margin-top:20px;padding-top:16px}.supplier-import-result li{margin:10px 0;color:#a34e11;line-height:1.7}
</style>
