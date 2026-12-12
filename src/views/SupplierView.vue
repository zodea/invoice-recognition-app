<script setup lang="ts">
import { UiModal } from '../components/ui/modal';
import AppIcon from '../components/AppIcon.vue';
import { useDebouncedFilter } from '../composables/useDebouncedFilter.ts';
import { computed, ref, shallowRef, watch } from 'vue';
import { invoiceStore } from '../invoiceStore.ts';
import { store as deliveryStore } from '../store.ts';
import { paymentStore } from '../lib/payment-store.ts';
import { dailyJournalStore } from '../lib/daily-journal-store.ts';
import { paymentInvoiceLinkStore } from '../lib/payment-invoice-links.ts';
import { collectSupplierLedgerActivity } from '../lib/site-reconciliation.ts';
import {
  supplierStore,
  saveSuppliers,
  emptySupplier,
  collectFromInvoices,
  companySearchUrl,
  normalizeCompanyName,
  aggregateSupplierDelivery,
} from '../lib/supplier-directory.ts';
import { openExternal } from '../lib/open-external';
import { downloadBytes } from '../lib/file-utils.ts';
import { saveBytesToChosenDir } from '../lib/invoice-export-package';
import { formatMoney } from '../lib/format.ts';
import { toast, toastError, toastInfo, toastWarn } from '../lib/toast';
import { directory } from '../lib/expense-directory.ts';
import { useConfirmation } from '../composables/useConfirmation.ts';
import { SUPPLIER_TYPES } from '../lib/supplier-schema.ts';
import type { Supplier } from '../lib/supplier-types';

const props = withDefaults(defineProps<{ initialSupplier?: string }>(), { initialSupplier: '' });

const { confirmation, requestConfirmation, answerConfirmation } = useConfirmation();
type ImportResult = ReturnType<typeof import('../lib/supplier-db').importSuppliersWorkbookBytes>;

const db = supplierStore;
const viewMode = shallowRef<'card' | 'table'>('card');
const chipFilter = shallowRef<'all' | 'material' | 'labor' | 'major' | 'incomplete'>('all');
const typeOpen = ref(false);
const selectedType = ref(SUPPLIER_TYPES[0]);
const importResult = ref<ImportResult | null>(null);
const query = ref('');
const editingId = ref('');
const draft = ref(emptySupplier());
const selectedId = shallowRef('');
const detailOpen = ref(false);

const { applied: appliedQuery } = useDebouncedFilter(query);

function isIncomplete(s: Supplier) {
  return !s.bank?.trim() || !s.bankAccount?.trim() || !s.taxNo?.trim();
}
function isMajor(s: Supplier) {
  return /大宗|主要/.test(`${s.type || ''} ${s.category || ''}`);
}

const chipCounts = computed(() => {
  let material = 0; let labor = 0; let major = 0; let incomplete = 0;
  for (const s of db.list) {
    const t = `${s.type || ''} ${s.category || ''}`;
    if (/材料|大宗|建材|五金/.test(t)) material++;
    if (/劳务|分包|施工/.test(t)) labor++;
    if (isMajor(s)) major++;
    if (isIncomplete(s)) incomplete++;
  }
  return { all: db.list.length, material, labor, major, incomplete };
});

const filtered = computed(() => {
  const q = normalizeCompanyName(appliedQuery.value);
  return db.list.filter(s => {
    const t = `${s.type || ''} ${s.category || ''}`;
    if (chipFilter.value === 'material' && !/材料|大宗|建材|五金/.test(t)) return false;
    if (chipFilter.value === 'labor' && !/劳务|分包|施工/.test(t)) return false;
    if (chipFilter.value === 'major' && !isMajor(s)) return false;
    if (chipFilter.value === 'incomplete' && !isIncomplete(s)) return false;
    if (!q) return true;
    const hay = [s.name, s.shortName, ...(s.aliases || []), s.taxNo, s.contact, s.phone, s.note].map(normalizeCompanyName).join('|');
    return hay.includes(q);
  });
});

watch(() => props.initialSupplier, val => {
  if (!val) return;
  const found = db.list.find(s => s.id === val || s.name === val);
  if (found) selectedId.value = found.id;
}, { immediate: true });

watch(filtered, list => {
  if (list.length && !list.some(s => s.id === selectedId.value)) {
    selectedId.value = list[0]!.id;
  }
}, { immediate: true });

const activeSupplier = computed(() => db.list.find(s => s.id === selectedId.value) || filtered.value[0] || null);

const statsCache = computed(() => {
  const map = new Map<string, { invoiceCount: number; invoiced: number; paid: number; unpaid: number; deliveryCount: number }>();
  for (const s of db.list) {
    const act = collectSupplierLedgerActivity(s, invoiceStore.ledger, paymentStore.rows, paymentInvoiceLinkStore.rows, {
      suppliers: db.list,
      journals: dailyJournalStore.rows,
    });
    const deliv = aggregateSupplierDelivery(s, deliveryStore.files, deliveryStore.partitions);
    map.set(s.id, {
      invoiceCount: act.invoices.length,
      invoiced: act.totalInvoiced,
      paid: act.totalPaid,
      unpaid: act.unpaidBalance,
      deliveryCount: deliv.sites.reduce((sum, x) => sum + x.fileCount, 0),
    });
  }
  return map;
});

const activeActivity = computed(() => {
  if (!activeSupplier.value) return null;
  return collectSupplierLedgerActivity(activeSupplier.value, invoiceStore.ledger, paymentStore.rows, paymentInvoiceLinkStore.rows, {
    suppliers: db.list,
    journals: dailyJournalStore.rows,
  });
});

const activeTimeline = computed(() => {
  const act = activeActivity.value;
  if (!act) return [];
  const items: { date: string; title: string; sub: string }[] = [];
  for (const p of act.payments.slice(0, 4)) {
    items.push({
      date: p.date || '',
      title: `付款 ¥${formatMoney(act.paymentAmounts.get(p.id) ?? p.total)}`,
      sub: `${p.date || '—'} · ${p.project || '未指定工地'} · ${p.payer || '公司账户'}`,
    });
  }
  for (const inv of act.invoices.slice(0, 4)) {
    items.push({
      date: inv.entry.date || '',
      title: `发票 ${inv.entry.number || inv.key} · ¥${formatMoney(inv.invoiced)}`,
      sub: `${inv.entry.date || '—'} · ${inv.unpaid <= 0.01 ? '已付清' : '待付款'}`,
    });
  }
  return items.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6);
});

function formatCompactWan(n: number) {
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
  return n > 0 ? formatMoney(n) : '0';
}

function persist(next: Supplier) {
  saveSuppliers(db.list.map(row => (row.id === next.id ? next : row)));
}
function startAdd() { typeOpen.value = true; }
function confirmType() { draft.value = { ...emptySupplier(), type: selectedType.value ?? '大宗供应商' }; editingId.value = '__new__'; typeOpen.value = false; }
function startEdit(s: Supplier) { draft.value = { ...emptySupplier(), ...s }; editingId.value = s.id; }
function saved(again: boolean) { editingId.value = ''; if (again) startAdd(); }
async function remove(s: Supplier) {
  if (!await requestConfirmation('删除分供方', `删除「${s.name}」的档案？历史票据仍保留原名称。`)) return;
  try { saveSuppliers(db.list.filter(x => x.id !== s.id)); toastInfo('已删除：' + s.name); }
  catch (e) { toastError(e instanceof Error ? e.message : String(e)); }
}
async function downloadTemplate() {
  try {
    const response = await fetch(new URL('../assets/supplier-import.xlsx', import.meta.url));
    if (!response.ok) throw new Error('模板读取失败');
    const { withSupplierTemplateOptions } = await import('../lib/supplier-template.ts');
    const bytes = withSupplierTemplateOptions(new Uint8Array(await response.arrayBuffer()), { projects: directory.projects, suppliers: db.list });
    const name = '分供方批量导入模板（下拉选项）.xlsx';
    const r = await saveBytesToChosenDir(bytes, name);
    if (r.fallbackDownload) downloadBytes(bytes, name, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    else if (!r.canceled) toast('模板已保存');
  } catch (e) { toastError(e instanceof Error ? e.message : String(e)); }
}
async function jumpSearch(s: Supplier) {
  try { await openExternal(companySearchUrl(s.name)); }
  catch (e) { toastError('打开爱企查失败：' + (e instanceof Error ? e.message : String(e))); }
}
function collectNow() {
  const done = invoiceStore.invoices.filter(i => i.status === 'done');
  const invoices = [...done, ...Object.values(invoiceStore.ledger).map(fields => ({ fields }))];
  if (!invoices.length) { toastWarn('当前工作区和历史台账均无可收集的发票。'); return; }
  const next = JSON.parse(JSON.stringify(db.list));
  const r = collectFromInvoices(next, invoices);
  saveSuppliers(next);
  if (r.added || r.updated) toast(`从发票收集完成：新增 ${r.added} 家，补充 ${r.updated} 家。`);
  else toastInfo('没有新的销售方可收集。');
}
async function exportExcel() {
  if (!db.list.length) { toastWarn('分供方列表为空。'); return; }
  const name = '分供方资料.xlsx';
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  let bytes;
  try {
    const { exportSuppliersWorkbookBytes } = await import('../lib/supplier-db.ts');
    bytes = exportSuppliersWorkbookBytes(db.list);
    const r = await saveBytesToChosenDir(bytes, name);
    if (r.canceled) toastInfo('已取消导出。');
    else if (r.fallbackDownload) { downloadBytes(bytes, name, mime); toastInfo('已下载分供方资料 Excel。'); }
    else toast(`已保存：${r.saved}`);
  } catch (e) {
    if (!bytes) { toastError('生成工作簿失败：' + (e instanceof Error ? e.message : String(e))); return; }
    downloadBytes(bytes, name, mime);
    toastWarn('保存目录失败，已改为下载。');
  }
}
async function onImportPick([file]: File[]) {
  if (!file) { toastWarn('请选择 .xlsx / .xls 文件。'); return; }
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const next = JSON.parse(JSON.stringify(db.list));
    const { importSuppliersWorkbookBytes } = await import('../lib/supplier-db.ts');
    const r = importSuppliersWorkbookBytes(next, bytes);
    saveSuppliers(next);
    importResult.value = r;
    toast(`导入完成：读取 ${r.imported} 行，新增 ${r.added} 家，补充 ${r.updated} 家。`);
  } catch (err) { toastError('导入失败：' + (err instanceof Error ? err.message : String(err))); }
}
</script>

<template>
  <div class="v4-page fill">
    <header class="ph">
      <span class="hic"><AppIcon name="supplier" :size="22" /></span>
      <div>
        <h1>分供方库</h1>
        <p>共 {{ db.list.length }} 家 · 供日常记账、送货单简称映射与单价对比共用</p>
      </div>
      <div class="sp1"></div>
      <div class="acts">
        <input v-model="query" type="search" class="in sr" style="width:220px" placeholder="名称 / 别名 / 税号 / 联系人" />
        <button type="button" class="v4-btn" @click="collectNow">从工作区收集</button>
        <ImportFileDialog label="导入 Excel" compact @files="onImportPick" />
        <button type="button" class="v4-btn" @click="downloadTemplate">模板</button>
        <button type="button" class="v4-btn" :disabled="!db.list.length" @click="exportExcel">导出</button>
        <button type="button" class="v4-btn p" @click="startAdd"><AppIcon name="plus" :size="16" />新增分供方</button>
      </div>
    </header>

    <div class="sup">
      <!-- 左侧：卡片 / 表格视图 -->
      <section class="card" style="min-height:0">
        <div class="ch" style="flex-wrap:wrap">
          <div class="chips">
            <button type="button" class="chip" :class="{ on: chipFilter === 'all' }" @click="chipFilter = 'all'">全部<b>{{ chipCounts.all }}</b></button>
            <button type="button" class="chip" :class="{ on: chipFilter === 'material' }" @click="chipFilter = 'material'">材料<b>{{ chipCounts.material }}</b></button>
            <button type="button" class="chip" :class="{ on: chipFilter === 'labor' }" @click="chipFilter = 'labor'">劳务<b>{{ chipCounts.labor }}</b></button>
            <button type="button" class="chip" :class="{ on: chipFilter === 'major' }" @click="chipFilter = 'major'">主要分供方<b>{{ chipCounts.major }}</b></button>
            <button type="button" class="chip" :class="{ on: chipFilter === 'incomplete' }" @click="chipFilter = 'incomplete'">资料不全<b>{{ chipCounts.incomplete }}</b></button>
          </div>
          <span class="sp1"></span>
          <div class="vt" role="group" aria-label="切换视图">
            <button type="button" :class="{ on: viewMode === 'card' }" @click="viewMode = 'card'"><AppIcon name="grid" :size="15" />卡片</button>
            <button type="button" :class="{ on: viewMode === 'table' }" @click="viewMode = 'table'"><AppIcon name="ledger" :size="15" />表格</button>
          </div>
        </div>

        <!-- 卡片网格 -->
        <div v-if="viewMode === 'card'" class="sgrid">
          <button
            v-for="s in filtered"
            :key="s.id"
            type="button"
            class="sc"
            :class="{ on: activeSupplier?.id === s.id }"
            @click="selectedId = s.id"
          >
            <div class="top">
              <span class="avt">{{ s.name.slice(0, 1) || '供' }}</span>
              <div style="min-width:0;text-align:left">
                <div class="nm">{{ s.name }}</div>
                <div class="al truncate">{{ [s.shortName, ...(s.aliases || [])].filter(Boolean).join(' · ') || '无别名' }}</div>
              </div>
            </div>
            <div class="row" style="gap:6px;flex-wrap:wrap">
              <span class="pill a">{{ s.type || SUPPLIER_TYPES[0] }}</span>
              <span v-if="isMajor(s)" class="pill o">主要分供方</span>
              <span v-if="isIncomplete(s)" class="pill w">资料不全</span>
            </div>
            <div class="st">
              <div>发票<b>{{ statsCache.get(s.id)?.invoiceCount || 0 }}</b></div>
              <div>累计<b>{{ formatCompactWan(statsCache.get(s.id)?.invoiced || 0) }}</b></div>
              <div>未付<b :style="(statsCache.get(s.id)?.unpaid || 0) > 0 ? 'color:var(--wn)' : ''">{{ formatCompactWan(statsCache.get(s.id)?.unpaid || 0) }}</b></div>
            </div>
          </button>
          <div v-if="!filtered.length" class="empty" style="grid-column:1/-1">
            {{ db.list.length ? '没有匹配的分供方。' : '还没有分供方。可手动新增、从已识别发票收集，或导入现有 Excel。' }}
          </div>
        </div>

        <!-- 表格视图 -->
        <div v-else style="flex:1;overflow:auto">
          <table class="v4-table">
            <thead>
              <tr><th>公司全称 / 简称</th><th>类型</th><th>税号</th><th>开户行 / 账号</th><th class="n">发票</th><th class="n">累计</th><th class="n">未付</th></tr>
            </thead>
            <tbody>
              <tr
                v-for="s in filtered"
                :key="s.id"
                :class="{ sel: activeSupplier?.id === s.id }"
                style="cursor:pointer"
                @click="selectedId = s.id"
              >
                <td><b>{{ s.name }}</b><span class="s2">{{ [s.shortName, ...(s.aliases || [])].filter(Boolean).join(' · ') || '—' }}</span></td>
                <td><span class="pill a">{{ s.type || SUPPLIER_TYPES[0] }}</span></td>
                <td class="mono">{{ s.taxNo || '—' }}</td>
                <td>
                  <template v-if="s.bank">{{ s.bank }}<span class="s2 mono">{{ s.bankAccount || '—' }}</span></template>
                  <span v-else class="pill w">缺开户行</span>
                </td>
                <td class="n">{{ statsCache.get(s.id)?.invoiceCount || 0 }}</td>
                <td class="n">{{ formatCompactWan(statsCache.get(s.id)?.invoiced || 0) }}</td>
                <td class="n" :style="(statsCache.get(s.id)?.unpaid || 0) > 0 ? 'color:var(--wn)' : ''">{{ formatCompactWan(statsCache.get(s.id)?.unpaid || 0) }}</td>
              </tr>
              <tr v-if="!filtered.length"><td colspan="7" class="empty">没有匹配的分供方</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- 右侧：常驻详情栏 -->
      <aside class="card" style="min-height:0">
        <template v-if="activeSupplier">
          <div class="dh">
            <div class="row">
              <span class="avt lg">{{ activeSupplier.name.slice(0, 1) || '供' }}</span>
              <div style="flex:1;min-width:0">
                <div style="font-size:16px;font-weight:650;word-break:break-word">{{ activeSupplier.name }}</div>
                <div style="color:var(--tx3);font-size:12px;margin-top:2px">
                  别名：{{ [activeSupplier.shortName, ...(activeSupplier.aliases || [])].filter(Boolean).join(' · ') || '无' }}
                </div>
              </div>
              <button type="button" class="v4-btn s" @click="startEdit(activeSupplier)"><AppIcon name="edit" :size="14" />编辑</button>
            </div>
            <div class="row" style="gap:6px;margin-top:12px;flex-wrap:wrap">
              <span class="pill a">{{ activeSupplier.type || SUPPLIER_TYPES[0] }}</span>
              <span v-if="isMajor(activeSupplier)" class="pill o">主要分供方</span>
              <span v-if="activeSupplier.project" class="pill n">{{ activeSupplier.project }}</span>
            </div>
          </div>

          <div class="dbody">
            <div class="kpis" style="grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:16px">
              <div class="kpi" style="padding:12px 14px"><div class="lb">累计开票</div><div class="v" style="font-size:17px">¥{{ formatMoney(activeActivity?.totalInvoiced || 0) }}</div></div>
              <div class="kpi" style="padding:12px 14px"><div class="lb">已付</div><div class="v" style="font-size:17px">¥{{ formatMoney(activeActivity?.totalPaid || 0) }}</div></div>
              <div class="kpi" style="padding:12px 14px"><div class="lb">未付</div><div class="v" style="font-size:17px;color:var(--wn)">¥{{ formatMoney(activeActivity?.unpaidBalance || 0) }}</div></div>
            </div>

            <div class="sec">
              <h4><span class="bar"></span>开票与收款信息</h4>
              <dl class="kv">
                <div class="w"><dt>统一社会信用代码</dt><dd class="mono">{{ activeSupplier.taxNo || '—' }}</dd></div>
                <div class="w"><dt>开户行</dt><dd>{{ activeSupplier.bank || '—' }}</dd></div>
                <div class="w"><dt>银行账号</dt><dd class="mono">{{ activeSupplier.bankAccount || '—' }}</dd></div>
                <div><dt>联系人</dt><dd>{{ activeSupplier.contact || '—' }}</dd></div>
                <div><dt>电话</dt><dd class="mono">{{ activeSupplier.contactPhone || activeSupplier.phone || '—' }}</dd></div>
              </dl>
            </div>

            <div class="sec">
              <h4><span class="bar"></span>近期往来</h4>
              <div v-if="activeTimeline.length" class="timeline">
                <div v-for="(item, idx) in activeTimeline" :key="idx" class="tl">
                  <b>{{ item.title }}</b>
                  <span>{{ item.sub }}</span>
                </div>
              </div>
              <div v-else class="fs12 muted">暂无近期发票或付款往来</div>
            </div>
          </div>

          <div class="dock">
            <button type="button" class="v4-btn s" @click="detailOpen = true">完整往来与附件</button>
            <button type="button" class="v4-btn s" @click="jumpSearch(activeSupplier)">爱企查</button>
            <span class="sp1"></span>
            <button type="button" class="v4-btn s d" @click="remove(activeSupplier)">删除</button>
          </div>
        </template>
        <div v-else class="empty" style="flex:1">选择左侧分供方查看档案与往来</div>
      </aside>
    </div>

    <SupplierForm v-if="editingId" :key="draft.id" :record="draft" :is-new="editingId === '__new__'" @close="editingId = ''" @saved="saved" />
    <SupplierDetail v-model:open="detailOpen" :supplier="activeSupplier" @changed="persist" @edit="s => { detailOpen = false; startEdit(s); }" />

    <UiModal.Root :model-value="typeOpen" @update:model-value="typeOpen = $event">
      <UiModal.Content class="supplier-choice">
        <UiModal.Title>新建分供方</UiModal.Title>
        <UiModal.Description>选择分供方类型，填写对应资料。</UiModal.Description>
        <label v-for="type in SUPPLIER_TYPES" :key="type">
          <input v-model="selectedType" type="radio" :value="type" name="supplier-type" />{{ type }}
        </label>
        <footer>
          <button class="btn" @click="typeOpen = false">取消</button>
          <button class="btn-primary" @click="confirmType">确定</button>
        </footer>
      </UiModal.Content>
    </UiModal.Root>

    <UiModal.Root :model-value="!!importResult" @update:model-value="value => { if (!value) importResult = null; }">
      <UiModal.Content class="supplier-import-result">
        <UiModal.Title>批量导入结果</UiModal.Title>
        <UiModal.Description v-if="importResult">
          成功读取 {{ importResult.imported }} 行，新增 {{ importResult.added }} 家，补充 {{ importResult.updated }} 家。
        </UiModal.Description>
        <ul v-if="importResult?.errors.length">
          <li v-for="(error, index) in importResult.errors" :key="index">{{ error.sheet }} 第 {{ error.row }} 行 · {{ error.name }}：{{ error.message }}</li>
        </ul>
        <p v-else>没有发现格式错误。</p>
        <button class="btn-primary" @click="importResult = null">知道了</button>
      </UiModal.Content>
    </UiModal.Root>

    <ConfirmAction :request="confirmation" @answer="answerConfirmation" />
  </div>
</template>

<style scoped>
.sup {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 420px;
  gap: var(--gap);
  flex: 1;
  min-height: 0;
}
.sgrid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(245px, 1fr));
  gap: 16px;
  padding: 20px;
  overflow: auto;
  align-content: start;
  flex: 1;
}
.sc {
  border: 1px solid var(--bd);
  border-radius: 14px;
  padding: 18px;
  background: #fff;
  display: flex;
  flex-direction: column;
  gap: 14px;
  transition: .15s;
  cursor: pointer;
}
.sc:hover { border-color: var(--a-l); box-shadow: 0 6px 16px -8px #0f172a2e; }
.sc.on { border-color: var(--a); box-shadow: 0 0 0 3px var(--a-s); }
.sc .top { display: flex; gap: 12px; align-items: center; width: 100%; }
.sc .nm { font-weight: 650; line-height: 1.35; color: var(--tx); }
.sc .al { font-size: 12px; color: var(--tx3); }
.sc .st {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
  padding-top: 12px;
  border-top: 1px dashed var(--bd);
  width: 100%;
  text-align: left;
}
.sc .st div { font-size: 11.5px; color: var(--tx3); }
.sc .st b { display: block; font-size: 14px; color: var(--tx); font-variant-numeric: tabular-nums; }
.dh {
  padding: 20px 22px 18px;
  background: linear-gradient(135deg, var(--a-s), #fff 70%);
  border-bottom: 1px solid var(--bd2);
  flex: none;
}
.dbody { flex: 1; overflow: auto; padding: 18px 22px; }
.supplier-choice, .supplier-import-result {
  position: fixed; left: 50%; top: 50%; transform: translate(-50%, -50%);
  z-index: 61; width: min(560px, 90vw); max-height: 80vh; overflow: auto;
  background: white; border: 1px solid #e2e8f0; box-shadow: 0 20px 60px rgba(15, 23, 42, .22);
  border-radius: 12px; padding: 24px; outline: none;
}
.supplier-choice h2, .supplier-import-result h2 { font-size: 19px; margin: 0 0 12px; }
.supplier-choice p, .supplier-import-result p { color: #64748b; font-size: 13px; }
.supplier-choice label { display: flex; align-items: center; gap: 12px; padding: 10px 4px; }
.supplier-choice input { width: 18px; height: 18px; accent-color: var(--a); }
.supplier-choice footer { display: flex; justify-content: flex-end; gap: 12px; border-top: 1px solid #e5eaf0; margin-top: 18px; padding-top: 14px; }
@media (max-width: 1080px) {
  .sup { grid-template-columns: 1fr; }
}
</style>
