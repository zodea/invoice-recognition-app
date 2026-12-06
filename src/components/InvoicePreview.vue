<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onDeactivated, ref, shallowReactive, useTemplateRef, watch } from "vue";
import { Menu as UiMenu } from '@vuetify/v0';
import { useEventListener } from '@vueuse/core';
import { invoiceStore, invoiceActions, printUnits, selectInvoice } from "../invoiceStore.ts";
import { A4_RATIO, perPageCount, planSlots } from "../lib/print-layout";
import { rotateImageUrl } from '../lib/image-utils.ts';
import DocumentImage from './DocumentImage.vue';

const units = computed(() => printUnits());
const slots = computed(() => planSlots(invoiceStore.perPage));
const pages = computed(() => {
  const per = perPageCount(invoiceStore.perPage);
  const out = [];
  for (let i = 0; i < units.value.length; i += per) out.push(units.value.slice(i, i + per));
  return out;
});

const sheetGroup = ref(1);
const sheetsPerGroup = 20;
const groupCount = computed(() => Math.max(1, Math.ceil(pages.value.length / sheetsPerGroup)));
watch(groupCount, count => { sheetGroup.value = Math.min(count, sheetGroup.value); });
const firstSheet = computed(() => (sheetGroup.value - 1) * sheetsPerGroup);
const visibleSheets = computed(() => pages.value.slice(firstSheet.value, firstSheet.value + sheetsPerGroup));
watch(visibleSheets, sheets => {
  for (const inv of new Set(sheets.flat().map(unit => unit.inv))) {
    if (!inv.renderedPages.length) invoiceActions.ensurePreview(inv);
  }
}, { immediate: true });

const sheetGrid=computed(()=>{
 const slotsOnPage=slots.value, first=slotsOnPage[0]!;
 function tracks(axis:'xPct'|'yPct',size:'wPct'|'hPct'){
  const starts=[...new Set(slotsOnPage.map(s=>s[axis]))].sort((a,b)=>a-b);
  let cursor=0;const result=[];
  for(const start of starts){result.push((start-cursor)+'%',first[size]+'%');cursor=start+first[size];}
  return result.join(' ');
 }
 return {aspectRatio:'1 / '+A4_RATIO,gridTemplateColumns:tracks('xPct','wPct'),gridTemplateRows:tracks('yPct','hPct')};
});
function slotStyle(slot:ReturnType<typeof planSlots>[number]){
 return {gridColumn:slot.xPct===slots.value[0]!.xPct?2:4,gridRow:slot.yPct===slots.value[0]!.yPct?2:4};
}

/* ---------- 左栏内放大：复用已渲染图秒开 + 指针拖动平移 + 后台缓存高清 + 左右旋 ---------- */
type PrintUnit = ReturnType<typeof printUnits>[number];
const zoomTarget = ref<{ invId: string; page: number } | null>(null);
const zoomUnit = computed(() => zoomTarget.value && units.value.find(u =>
  u.invId === zoomTarget.value!.invId && u.page === zoomTarget.value!.page));
const zoomPct = ref(100);
const pane = useTemplateRef<HTMLElement>('pane');
const exitButton = useTemplateRef<HTMLButtonElement>('exitButton');

// 只为当前显示的槽位生成旋转位图；方向变化时立即作废旧请求并回收对象 URL。
const rotated = shallowReactive(new Map<string, { url?: string }>());
function rotationKey(u: PrintUnit) { return JSON.stringify([u.image, u.rotation, u.inv.rotation]); }
function releaseBitmap(key: string) {
  const url = rotated.get(key)?.url;
  if (url) URL.revokeObjectURL(url);
  rotated.delete(key);
}
watch(() => zoomUnit.value ? [zoomUnit.value] : visibleSheets.value.flat(), shown => {
  const needed = new Set<string>();
  for (const u of shown) {
    if (!u.image || u.rotation === u.inv.rotation) continue;
    const key = rotationKey(u);
    needed.add(key);
    if (rotated.has(key)) continue;
    const request = {};
    rotated.set(key, request);
    const original = u.image;
    void rotateImageUrl(original, u.rotation - u.inv.rotation).then(url => {
      if (url === original) return;
      if (rotated.get(key) === request) rotated.set(key, { url });
      else URL.revokeObjectURL(url);
    }).catch(() => { /* PDF 仍可按页生成高清预览 */ });
  }
  for (const key of rotated.keys()) if (!needed.has(key)) releaseBitmap(key);
}, { immediate: true });
onBeforeUnmount(() => { for (const key of rotated.keys()) releaseBitmap(key); });
const pageImage = (u: PrintUnit) => u.rotation === u.inv.rotation ? u.image : rotated.get(rotationKey(u))?.url;
const zoomSrc = computed(() => zoomUnit.value && pageImage(zoomUnit.value));

async function enterZoom(unit:ReturnType<typeof printUnits>[number]) {
  selectInvoice(unit.invId);
  zoomTarget.value = { invId: unit.invId, page: unit.page };
  zoomPct.value = 100;
  await nextTick();
  exitButton.value?.focus();
}
async function rotateZoom(dir:number) {
  const u = zoomUnit.value;
  if (!u) return;
  await invoiceActions.rotateInvoicePage(u.inv, u.page, dir);
}
function rotateSlot(unit:ReturnType<typeof printUnits>[number], dir:number) {
  selectInvoice(unit.invId);
  void invoiceActions.rotateInvoicePage(unit.inv, unit.page, dir);
}
async function exitZoom() {
  const unit = zoomUnit.value;
  zoomTarget.value = null;
  if (!unit) return;
  await nextTick();
  pane.value?.querySelector<HTMLButtonElement>(`[data-print-slot="${unit.seq}-${unit.page}"]`)?.focus();
}
// 放大模式键盘快捷键：Esc 退出，+/- 缩放，←/→ 左右旋
function onKey(e:KeyboardEvent) {
  if (!zoomUnit.value || e.defaultPrevented) return;
  if (e.target instanceof Element && (e.target.closest('input, textarea, select, [contenteditable]') ||
    e.target.closest('dialog') !== pane.value?.closest('dialog'))) return;
  if (e.key === "Escape") { e.preventDefault(); exitZoom(); }
  else if (e.key === "+" || e.key === "=") { e.preventDefault(); zoomPct.value = Math.min(400, zoomPct.value + 25); }
  else if (e.key === "-" || e.key === "_") { e.preventDefault(); zoomPct.value = Math.max(100, zoomPct.value - 25); }
  else if (e.key === "ArrowLeft") { e.preventDefault(); rotateZoom(-1); }
  else if (e.key === "ArrowRight") { e.preventDefault(); rotateZoom(1); }
}
useEventListener<KeyboardEvent>(() => zoomUnit.value ? window : null, 'keydown', onKey);
onDeactivated(() => { zoomTarget.value = null; });

// v0 的菜单按键会关闭菜单，但不会触发业务项的 click。让鼠标与键盘走同一入口。
function chooseMenuItem(event: KeyboardEvent) {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const item = event.target instanceof Element ? event.target.closest<HTMLElement>('[role="menuitem"]') : null;
  if (item) { event.preventDefault(); event.stopPropagation(); item.click(); }
}
const menuItemCls = "flex items-center gap-2 px-2.5 py-1.5 text-sm rounded-md cursor-pointer outline-none text-ink data-[highlighted]:bg-brand-soft data-[highlighted]:text-brand";
</script>

<template>
  <section ref="pane" class="flex flex-col min-h-0">
    <div class="pane-head sticky -top-3 z-5 flex items-center justify-between gap-2.5 -mx-3 -mt-3 mb-2.5 px-3 py-3 bg-[#f8fafc]/96 border-b border-line backdrop-blur">
      <div class="min-w-0">
        <h2 class="m-0 text-base font-700">打印排版</h2>
        <p class="mt-0.25 text-ink-soft text-xs">{{ zoomUnit ? "放大查看 · 拖动平移 · Esc退出 +/-缩放 ←→旋转" : `${units.length} 个打印位 · 右键/双击放大 · 滚轮Ctrl缩放` }}</p>
      </div>
      <span class="chip bg-brand-soft text-brand">{{ invoiceStore.perPage }} 张/页</span>
    </div>

    <!-- 放大模式：固定头部工具栏(缩放滑块/左旋/右旋/退出) + 可拖动大图 -->
    <UiDocumentViewport v-if="zoomUnit" v-model:zoom="zoomPct" :ready="!!zoomSrc || zoomUnit.inv.kind === 'pdf'" :minimap-src="zoomSrc"
      :reset-key="zoomUnit.rotation" class="min-h-[64vh]" label="放大发票预览，拖动平移，Ctrl 加滚轮缩放"
      canvas-class="h-[64vh] rounded-card border border-line bg-surface">
      <template #toolbar>
      <div class="sticky top-9 z-4 flex items-center flex-wrap gap-2 mb-2 py-1.5 bg-[#f8fafc]">
        <button ref="exitButton" class="btn px-2.5 py-1.5" title="退出放大" @click="exitZoom">← 退出</button>
        <button class="btn px-2.5 py-1.5" title="左旋 90°" @click="rotateZoom(-1)">⟲ 左旋</button>
        <button class="btn px-2.5 py-1.5" title="右旋 90°" @click="rotateZoom(1)">⟳ 右旋</button>
        <div class="flex items-center gap-2 ml-1">
          <span class="text-xs text-ink-soft">缩放</span>
          <input v-model.number="zoomPct" type="range" min="100" max="400" step="1" class="w-36" aria-label="打印预览缩放比例" />
          <span class="min-w-10 text-xs font-700 text-ink-soft tabular-nums">{{ zoomPct }}%</span>
        </div>
        <span class="ml-auto text-xs text-ink-soft truncate max-w-44">
          序号 {{ zoomUnit.seq }}<template v-if="zoomUnit.pageCount > 1">-{{ zoomUnit.page + 1 }}</template>
          · {{ zoomUnit.inv.fields.seller || "未识别销售方" }}
        </span>
      </div>
      </template>
      <template #default>
        <DocumentImage
          :file="zoomUnit.inv.blob"
          :name="zoomUnit.inv.name"
          :page-number="zoomUnit.page + 1"
          :rotation="zoomUnit.rotation"
          :src="zoomSrc"
          class="block w-full max-w-none select-none bg-white"
          draggable="false"
          alt=""
        />
      </template>
      <template #empty><div class="m-auto max-w-100 flex flex-col gap-2 p-12 bg-white rounded-card">
          <strong class="text-lg">{{ zoomUnit.inv.fields.seller || "电子发票 PDF" }}</strong>
          <span class="text-ink-soft">{{ zoomUnit.inv.fields.date || "日期待复核" }}</span>
          <span class="text-ink-soft">{{ zoomUnit.inv.fields.total ? `¥${zoomUnit.inv.fields.total}` : "金额待复核" }}</span>
          <small class="text-ink-soft text-xs break-all">{{ zoomUnit.inv.name }}</small>
        </div>
      </template>
    </UiDocumentViewport>

    <!-- 网格模式：A4 排版；右键槽位弹菜单(放大/左旋/右旋) -->
    <template v-else>
      <div v-if="!pages.length" class="border border-dashed border-line-strong rounded-card text-ink-soft px-3 py-7.5 text-center bg-white">
        勾选发票后显示打印排版
      </div>

      <nav v-if="groupCount > 1" aria-label="打印排版分页" class="flex items-center justify-center gap-3 mb-3">
        <button class="btn" :disabled="sheetGroup === 1" @click="sheetGroup--">上一组</button>
        <span>A4 第 {{ firstSheet + 1 }}–{{ firstSheet + visibleSheets.length }} 页 / 共 {{ pages.length }} 页</span>
        <button class="btn" :disabled="sheetGroup >= groupCount" @click="sheetGroup++">下一组</button>
      </nav>
      <div v-for="(page, pageIndex) in visibleSheets" :key="firstSheet + pageIndex" class="mb-3.5">
        <div class="print-sheet w-full bg-white border border-line shadow-card" :style="sheetGrid">
          <UiMenu.Root v-for="(unit, unitIndex) in page" :key="`${unit.invId}-${unit.page}`">
            <UiMenu.Context class="contents">
              <button
                class="print-slot p-0 overflow-hidden bg-white cursor-pointer border"
                :class="[
                  invoiceStore.selectedId === unit.invId ? 'border-brand z-2 shadow-[0_0_0_2px_rgba(37,99,235,0.22)]' : 'border-line-strong',
                  unit.needsReview ? '!border-warn' : '',
                ]"
                :style="slotStyle(slots[unitIndex]!)"
                :data-inv="unit.invId" :data-print-slot="`${unit.seq}-${unit.page}`"
                @click="selectInvoice(unit.invId)"
                @dblclick="enterZoom(unit)"
                title="右键：放大 / 左旋 / 右旋；双击放大"
              >
                <span class="slot-index z-3 chip bg-ink text-white px-1.5 py-1">
                  {{ unit.seq }}<template v-if="unit.pageCount > 1">-{{ unit.page + 1 }}</template>
                </span>
                <span v-if="unit.needsReview" class="slot-warning z-3 chip bg-[#fff7ed] text-[#b45309] border border-[#fed7aa] px-1.5 py-0.75">待复核</span>
                <span v-if="unit.autoRotated" class="ui-badge-neutral self-end justify-self-start m-1 z-3">自动旋转</span>
                <img v-if="pageImage(unit)" loading="lazy" decoding="async" :src="pageImage(unit) || undefined" class="w-full h-full object-contain block" alt="" />
                <DocumentImage v-else-if="unit.inv.kind === 'pdf' && unit.inv.pageDims?.[unit.page]" :file="unit.inv.blob" :name="unit.inv.name"
                  :page-number="unit.page + 1" :rotation="unit.rotation" class="w-full h-full object-contain block" alt="" />
                <div v-else class="h-full flex flex-col items-start justify-center gap-1.5 px-3.5 pt-5.5 pb-3.5 text-left text-ink">
                  <strong class="text-[13px] leading-snug">{{ unit.inv.fields.seller || "电子发票 PDF" }}</strong>
                  <span class="text-xs text-ink-soft">{{ unit.inv.fields.date || "日期待复核" }}</span>
                  <span class="text-xs text-ink-soft">{{ unit.inv.fields.total ? `¥${unit.inv.fields.total}` : "金额待复核" }}</span>
                  <small class="w-full text-ink-soft text-[10px] truncate">{{ unit.inv.name }}</small>
                </div>
              </button>
            </UiMenu.Context>
              <UiMenu.Content v-bind="{onKeydownCapture: chooseMenuItem}" class="z-50 min-w-32 bg-white border border-line-strong rounded-lg shadow-pop p-1 flex flex-col gap-0.5">
                <UiMenu.Item :class="menuItemCls" v-bind="{ onClick: () => enterZoom(unit) }">🔍 放大</UiMenu.Item>
                <UiMenu.Item :class="menuItemCls" v-bind="{ onClick: () => rotateSlot(unit, -1) }">⟲ 左旋 90°</UiMenu.Item>
                <UiMenu.Item :class="menuItemCls" v-bind="{ onClick: () => rotateSlot(unit, 1) }">⟳ 右旋 90°</UiMenu.Item>
              </UiMenu.Content>
          </UiMenu.Root>
        </div>
        <div class="mt-1 text-center text-ink-soft text-xs">A4 第 {{ firstSheet + pageIndex + 1 }} 页</div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.print-sheet,.print-slot{display:grid;min-width:0;min-height:0}.print-slot>*{grid-area:1/1;min-width:0;min-height:0}.slot-index,.slot-warning{align-self:start;margin:5px}.slot-index{justify-self:start}.slot-warning{justify-self:end}
</style>
