<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { appSettings, saveAppSettings } from '../lib/app-settings.ts';
import { flushLocalData } from '../lib/local-data.ts';
import {
  DEFAULT_DELIVERY_ZONES,
  DEFAULT_INVOICE_ZONES,
  VIRTUAL_DELIVERY_REGIONS,
  VIRTUAL_INVOICE_REGIONS,
  detectLabelValueSplit,
  normalizeOcrRegionRules,
  resolveZoneRect,
  synthesizeBatchVirtualRegions,
  type BatchVirtualSampleRegion,
  type OcrComposeRule,
  type OcrInlineSplitRule,
  type OcrRegionZone,
  type OcrZoneDocKind,
} from '../lib/ocr-region-rules.ts';
import { groupInteractiveRegions, type InteractiveRegion } from '../lib/recognition-regions.ts';
import { toast, toastError } from '../lib/toast.ts';
import OcrBlocksPanel from './ocr-zone/OcrBlocksPanel.vue';
import OcrZoneCanvas from './ocr-zone/OcrZoneCanvas.vue';
import OcrZoneInspector from './ocr-zone/OcrZoneInspector.vue';
import type {
  CanvasSource,
  ResolvedPreviewZone,
  SidebarTab,
  ZoneEditorBatchSample,
} from './ocr-zone/zone-workbench-types.ts';

export type { ZoneEditorBatchSample };

const props = withDefaults(defineProps<{
  open: boolean;
  inline?: boolean;
  sampleImageSrc?: string | null;
  sampleRegions?: InteractiveRegion[];
  sampleTitle?: string;
  initialDocKind?: 'invoice' | 'delivery';
  initialZoneId?: string | null;
  batchSamples?: ZoneEditorBatchSample[];
}>(), {
  inline: false,
  sampleImageSrc: null,
  sampleRegions: () => [],
  sampleTitle: '',
  initialDocKind: 'invoice',
  initialZoneId: null,
  batchSamples: () => [],
});

const emit = defineEmits<{
  close: [];
  saved: [];
}>();

const zones = ref<OcrRegionZone[]>([]);
const splitLabelValue = shallowRef(false);
const inlineSplits = ref<OcrInlineSplitRule[]>([]);
const composeRules = ref<OcrComposeRule[]>([]);
const selectedBlockIndices = ref<number[]>([]);
const composeSeparator = shallowRef<'' | ' ' | '\n'>('');
const selectedId = shallowRef<string | null>(null);
const hoveredZoneId = shallowRef<string | null>(null);
const hoveredBlockIdx = shallowRef<number | null>(null);
const drawMode = shallowRef(false);
const canvasSource = shallowRef<CanvasSource>('virtual-invoice');
const activeBatchSampleId = shallowRef('');
const sidebarTab = shallowRef<SidebarTab>('zones');
const zoomPct = shallowRef(100);

const showRawLayer = shallowRef(true);
const showGroupedLayer = shallowRef(true);
const showZoneLayer = shallowRef(true);
const showAnchorLayer = shallowRef(true);

const cloneZones = (list: OcrRegionZone[]): OcrRegionZone[] =>
  list.map(z => ({ ...z, ...(z.anchorRef ? { anchorRef: { ...z.anchorRef } } : {}) }));
const cloneInlineSplits = (list: OcrInlineSplitRule[] = []): OcrInlineSplitRule[] =>
  list.map(s => ({ ...s, ...(s.anchorRef ? { anchorRef: { ...s.anchorRef } } : {}) }));
const cloneComposeRules = (list: OcrComposeRule[] = []): OcrComposeRule[] =>
  list.map(c => ({ ...c, members: c.members.map(m => ({ ...m })) }));

const validBatchSamples = computed(() =>
  (props.batchSamples || []).filter(s => Array.isArray(s.regions) && s.regions.length > 0)
);
const batchVirtualRegions = computed<BatchVirtualSampleRegion[]>(() =>
  synthesizeBatchVirtualRegions(validBatchSamples.value)
);
const currentRealSample = computed(() => {
  if (activeBatchSampleId.value) {
    const picked = validBatchSamples.value.find(s => s.id === activeBatchSampleId.value);
    if (picked) return { imageSrc: picked.imageSrc || null, regions: picked.regions, title: picked.title };
  }
  return {
    imageSrc: props.sampleImageSrc || null,
    regions: props.sampleRegions || [],
    title: props.sampleTitle || '当前票面参考',
  };
});

watch(() => props.open, open => {
  if (!open) return;
  const current = normalizeOcrRegionRules(appSettings.ocrRegionRules);
  zones.value = cloneZones(current.zones);
  splitLabelValue.value = Boolean(current.splitLabelValue);
  inlineSplits.value = cloneInlineSplits(current.inlineSplits);
  composeRules.value = cloneComposeRules(current.composeRules);
  selectedBlockIndices.value = [];
  const preferred = props.initialZoneId && zones.value.some(z => z.id === props.initialZoneId)
    ? props.initialZoneId
    : null;
  selectedId.value = preferred ?? zones.value[0]?.id ?? null;
  hoveredBlockIdx.value = null;
  drawMode.value = false;
  sidebarTab.value = 'zones';
  zoomPct.value = 100;
  activeBatchSampleId.value = '';
  if (props.sampleImageSrc) canvasSource.value = 'real';
  else if (props.initialDocKind === 'delivery') canvasSource.value = 'virtual-delivery';
  else canvasSource.value = 'virtual-invoice';
}, { immediate: true });

const activeDocKind = computed<OcrZoneDocKind>(() => {
  if (canvasSource.value === 'virtual-delivery') return 'delivery';
  if (canvasSource.value === 'virtual-invoice' || canvasSource.value === 'batch-virtual') return 'invoice';
  return props.initialDocKind === 'delivery' ? 'delivery' : 'invoice';
});

const activeSampleRegions = computed<InteractiveRegion[]>(() => {
  if (canvasSource.value === 'real' && currentRealSample.value.regions.length) return currentRealSample.value.regions;
  if (canvasSource.value === 'batch-virtual' && batchVirtualRegions.value.length) return batchVirtualRegions.value;
  return canvasSource.value === 'virtual-delivery' ? VIRTUAL_DELIVERY_REGIONS : VIRTUAL_INVOICE_REGIONS;
});

const previewRules = computed(() => ({
  ...normalizeOcrRegionRules(appSettings.ocrRegionRules),
  splitLabelValue: splitLabelValue.value,
  zones: zones.value,
  inlineSplits: inlineSplits.value,
  composeRules: composeRules.value,
}));

const liveGroupedRegions = computed(() =>
  groupInteractiveRegions(activeSampleRegions.value, 0, previewRules.value, activeDocKind.value)
);

const visibleZones = computed(() =>
  zones.value.filter(z => !z.docKind || z.docKind === 'all' || z.docKind === activeDocKind.value)
);

const resolvedPreviewZones = computed<ResolvedPreviewZone[]>(() =>
  visibleZones.value.map(zone => {
    const resolved = resolveZoneRect(zone, activeSampleRegions.value);
    const rawInside = activeSampleRegions.value.filter(r => {
      const cx = r.x + r.width / 2;
      const cy = r.y + r.height / 2;
      return cx >= resolved.x && cx <= resolved.x + resolved.width && cy >= resolved.y && cy <= resolved.y + resolved.height;
    });
    const groupedInside = liveGroupedRegions.value.filter(g => g.zoneId === zone.id);
    return {
      zone,
      resolved,
      rawInside,
      groupedInside,
      hasShift: resolved.snapped && (Math.abs(resolved.dx) > 0.002 || Math.abs(resolved.dy) > 0.002),
    };
  })
);

const selectedZone = computed(() => zones.value.find(z => z.id === selectedId.value) ?? null);
const selectedZoneEntry = computed(() =>
  resolvedPreviewZones.value.find(item => item.zone.id === selectedId.value) ?? null
);
const canvasWidthPx = computed(() =>
  Math.round(((canvasSource.value === 'virtual-delivery' ? 460 : 660) * zoomPct.value) / 100)
);

const anchorCandidates = computed(() => {
  const z = selectedZone.value;
  if (!z) return [];
  const hits: { label: string; text: string; ref: { x: number; y: number } }[] = [];
  const seen = new Set<string>();
  for (const r of activeSampleRegions.value) {
    const cx = r.x + r.width / 2;
    const cy = r.y + r.height / 2;
    if (cx >= z.x && cx <= z.x + z.width && cy >= z.y && cy <= z.y + z.height) {
      const clean = r.text.trim();
      const short = clean.length > 6 ? clean.slice(0, 4) : clean;
      if (short && !seen.has(short)) {
        seen.add(short);
        hits.push({ label: short, text: short, ref: { x: cx, y: cy } });
      }
      if (hits.length >= 6) break;
    }
  }
  return hits;
});

function selectZoneFromCanvas(id: string) {
  selectedId.value = id;
  sidebarTab.value = 'zones';
}

function updateZoneRect(payload: { id: string; x: number; y: number; width: number; height: number }) {
  const z = zones.value.find(item => item.id === payload.id);
  if (!z) return;
  z.x = payload.x;
  z.y = payload.y;
  z.width = payload.width;
  z.height = payload.height;
}

function finishDrawBox(box: { x: number; y: number; width: number; height: number }) {
  drawMode.value = false;
  if (box.width < 0.025 || box.height < 0.025) return;
  const id = 'zone-' + Date.now().toString(36);
  const firstInside = activeSampleRegions.value.find(r => {
    const cx = r.x + r.width / 2;
    const cy = r.y + r.height / 2;
    return cx >= box.x && cx <= box.x + box.width && cy >= box.y && cy <= box.y + box.height;
  });
  const suggestedAnchor = firstInside ? firstInside.text.trim().slice(0, 4) : undefined;
  const newZone: OcrRegionZone = {
    id,
    name: suggestedAnchor ? `${suggestedAnchor}区域` : `自定义区域 ${zones.value.length + 1}`,
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    mode: 'merge_paragraphs',
    docKind: activeDocKind.value,
    ...(suggestedAnchor && firstInside
      ? { anchorText: suggestedAnchor, anchorRef: { x: firstInside.x + firstInside.width / 2, y: firstInside.y + firstInside.height / 2 } }
      : {}),
    enabled: true,
  };
  zones.value = [...zones.value, newZone];
  selectedId.value = id;
  sidebarTab.value = 'zones';
}

function toggleZoneEnabled(id: string, enabled: boolean) {
  const z = zones.value.find(item => item.id === id);
  if (z) z.enabled = enabled;
}

function patchSelectedZone(patch: Partial<OcrRegionZone>) {
  if (selectedZone.value) Object.assign(selectedZone.value, patch);
}

function pickAnchorCandidate(cand: { text: string; ref: { x: number; y: number } }) {
  if (!selectedZone.value) return;
  selectedZone.value.anchorText = cand.text;
  selectedZone.value.anchorRef = { ...cand.ref };
}

function clearAnchor() {
  if (!selectedZone.value) return;
  delete selectedZone.value.anchorText;
  delete selectedZone.value.anchorRef;
}

function setZoneCoord(axis: 'x' | 'y' | 'width' | 'height', pctVal: number) {
  const z = selectedZone.value;
  if (!z || !Number.isFinite(pctVal)) return;
  const v = Math.max(0, Math.min(1, pctVal / 100));
  if (axis === 'x') z.x = Math.min(v, 1 - z.width);
  else if (axis === 'y') z.y = Math.min(v, 1 - z.height);
  else if (axis === 'width') z.width = Math.max(0.02, Math.min(1 - z.x, v));
  else z.height = Math.max(0.02, Math.min(1 - z.y, v));
}

function autoFitSelectedZone() {
  const z = selectedZone.value;
  const entry = selectedZoneEntry.value;
  if (!z || !entry || !entry.rawInside.length) {
    toast('当前区域内暂无可贴合的识别碎片');
    return;
  }
  const pad = 0.008;
  const minX = Math.max(0, Math.min(...entry.rawInside.map(r => r.x)) - pad);
  const minY = Math.max(0, Math.min(...entry.rawInside.map(r => r.y)) - pad);
  const maxX = Math.min(1, Math.max(...entry.rawInside.map(r => r.x + r.width)) + pad);
  const maxY = Math.min(1, Math.max(...entry.rawInside.map(r => r.y + r.height)) + pad);
  z.x = minX;
  z.y = minY;
  z.width = Math.max(0.025, maxX - minX);
  z.height = Math.max(0.025, maxY - minY);
  toast(`已自动贴合框内 ${entry.rawInside.length} 个碎片边界`);
}

function createZoneFromBlock(block: InteractiveRegion) {
  const pad = 0.012;
  const x = Math.max(0, block.x - pad);
  const y = Math.max(0, block.y - pad);
  const width = Math.min(1 - x, Math.max(0.04, block.width + pad * 2));
  const height = Math.min(1 - y, Math.max(0.035, block.height + pad * 2));
  const anchor = block.text.trim().slice(0, 4);
  const id = 'zone-' + Date.now().toString(36);
  const newZone: OcrRegionZone = {
    id,
    name: anchor ? `${anchor}区域` : `自定义区域 ${zones.value.length + 1}`,
    x, y, width, height,
    mode: 'merge_paragraphs',
    docKind: activeDocKind.value,
    ...(anchor ? { anchorText: anchor, anchorRef: { x: block.x + block.width / 2, y: block.y + block.height / 2 } } : {}),
    enabled: true,
  };
  zones.value = [...zones.value, newZone];
  selectedId.value = id;
  sidebarTab.value = 'zones';
  showZoneLayer.value = true;
}

function splitMergedBlock(block: InteractiveRegion) {
  const pad = 0.006;
  const x = Math.max(0, block.x - pad);
  const y = Math.max(0, block.y - pad);
  const width = Math.min(1 - x, Math.max(0.03, block.width + pad * 2));
  const height = Math.min(1 - y, Math.max(0.025, block.height + pad * 2));
  const anchor = block.text.trim().slice(0, 4);
  const id = 'zone-split-' + Date.now().toString(36);
  const newZone: OcrRegionZone = {
    id,
    name: anchor ? `独立：${anchor}` : '局部独立区',
    x, y, width, height,
    mode: 'split_cells',
    docKind: activeDocKind.value,
    ...(anchor ? { anchorText: anchor, anchorRef: { x: block.x + block.width / 2, y: block.y + block.height / 2 } } : {}),
    enabled: true,
  };
  zones.value = [newZone, ...zones.value];
  selectedId.value = id;
  hoveredBlockIdx.value = null;
  showZoneLayer.value = true;
  toast('已添加最高优先级独立拆分区（点击「保存并立即生效」写入配置）');
}

function moveZone(id: string, dir: -1 | 1) {
  const idx = zones.value.findIndex(z => z.id === id);
  const next = idx + dir;
  if (idx < 0 || next < 0 || next >= zones.value.length) return;
  const copy = zones.value.slice();
  const [item] = copy.splice(idx, 1);
  copy.splice(next, 0, item!);
  zones.value = copy;
}

function removeZone(id: string) {
  zones.value = zones.value.filter(z => z.id !== id);
  if (selectedId.value === id) selectedId.value = visibleZones.value[0]?.id ?? zones.value[0]?.id ?? null;
}

function loadInvoicePreset() {
  const deliveryZones = zones.value.filter(z => z.docKind === 'delivery');
  zones.value = [...cloneZones(DEFAULT_INVOICE_ZONES), ...cloneZones(deliveryZones)];
  selectedId.value = DEFAULT_INVOICE_ZONES[0]?.id ?? null;
  if (canvasSource.value === 'virtual-delivery') canvasSource.value = 'virtual-invoice';
  drawMode.value = false;
  toast('已载入数电发票 9 区精细模板');
}

function loadDeliveryPreset() {
  const invoiceZones = zones.value.filter(z => z.docKind !== 'delivery');
  zones.value = [...cloneZones(invoiceZones), ...cloneZones(DEFAULT_DELIVERY_ZONES)];
  selectedId.value = DEFAULT_DELIVERY_ZONES[0]?.id ?? null;
  canvasSource.value = 'virtual-delivery';
  drawMode.value = false;
  toast('已载入送货单 3 区精细模板');
}

function addInlineSplitRule(block: InteractiveRegion, matchPrefix: string, splitAt: number, left: string, right: string) {
  const rule: OcrInlineSplitRule = {
    id: 'split-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 5),
    matchPrefix,
    splitAt,
    anchorRef: { x: block.x + block.width / 2, y: block.y + block.height / 2 },
    docKind: activeDocKind.value,
    enabled: true,
  };
  inlineSplits.value = [...inlineSplits.value, rule];
  selectedBlockIndices.value = [];
  toast(`已拆开为「${left}」与「${right}」`);
}

function splitSingleBlockLabelValue(block: InteractiveRegion) {
  const detected = detectLabelValueSplit(block.text);
  if (detected) addInlineSplitRule(block, detected.left, detected.splitAt, detected.left, detected.right);
}

function splitSingleBlockAt(block: InteractiveRegion, splitAt: number) {
  const left = block.text.slice(0, splitAt).trim();
  const right = block.text.slice(splitAt).trim();
  if (left && right) addInlineSplitRule(block, block.text.slice(0, splitAt), splitAt, left, right);
}

function toggleBlockSelect(idx: number) {
  selectedBlockIndices.value = selectedBlockIndices.value.includes(idx)
    ? selectedBlockIndices.value.filter(i => i !== idx)
    : [...selectedBlockIndices.value, idx];
}

function composeSelectedBlocks() {
  const picked = selectedBlockIndices.value
    .map(i => liveGroupedRegions.value[i])
    .filter((b): b is InteractiveRegion => Boolean(b));
  if (picked.length < 2) return;
  const ordered = picked.slice().sort((a, b) => {
    const dy = Math.abs((a.y + a.height / 2) - (b.y + b.height / 2));
    return dy <= Math.min(a.height, b.height) * 0.55 ? a.x - b.x : a.y - b.y;
  });
  const firstLabel = ordered[0]!.text.trim().slice(0, 6);
  const rule: OcrComposeRule = {
    id: 'compose-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 5),
    name: firstLabel ? `组合：${firstLabel}` : `自定义组合 ${composeRules.value.length + 1}`,
    badge: '自定义组合',
    separator: composeSeparator.value,
    members: ordered.map(b => ({
      x: b.x, y: b.y, width: b.width, height: b.height,
      anchorText: b.text.trim().slice(0, 6),
      ...(b.tokenRole ? { role: b.tokenRole } : {}),
    })),
    docKind: activeDocKind.value,
    enabled: true,
  };
  composeRules.value = [...composeRules.value, rule];
  selectedBlockIndices.value = [];
  toast(`已将 ${ordered.length} 个块组合为 1 个自定义组合块`);
}

function removeComposeRule(id: string) {
  composeRules.value = composeRules.value.filter(c => c.id !== id);
  selectedBlockIndices.value = [];
}

function removeInlineSplit(id: string) {
  inlineSplits.value = inlineSplits.value.filter(s => s.id !== id);
  selectedBlockIndices.value = [];
}

function resetDefaults() {
  zones.value = cloneZones(DEFAULT_INVOICE_ZONES);
  splitLabelValue.value = false;
  inlineSplits.value = [];
  composeRules.value = [];
  selectedBlockIndices.value = [];
  selectedId.value = zones.value[0]?.id ?? null;
  drawMode.value = false;
}

function changeZoom(delta: number) {
  zoomPct.value = Math.max(80, Math.min(240, zoomPct.value + delta));
}

async function handleSave() {
  try {
    appSettings.ocrRegionRules = normalizeOcrRegionRules({
      ...appSettings.ocrRegionRules,
      splitLabelValue: splitLabelValue.value,
      zones: cloneZones(zones.value),
      inlineSplits: cloneInlineSplits(inlineSplits.value),
      composeRules: cloneComposeRules(composeRules.value),
    });
    saveAppSettings();
    await flushLocalData();
    const ruleSummary = [
      `${zones.value.filter(z => z.enabled).length} 个区域`,
      inlineSplits.value.length ? `${inlineSplits.value.length} 条块内拆解` : '',
      composeRules.value.length ? `${composeRules.value.length} 条自由组合` : '',
    ].filter(Boolean).join('、');
    toast(`已保存 ${ruleSummary}并立即生效`);
    emit('saved');
    if (!props.inline) emit('close');
  } catch (error) {
    toastError(error instanceof Error ? error.message : String(error));
  }
}

function onKeyDown(event: KeyboardEvent) {
  if (!props.open || !selectedZone.value) return;
  const tag = (event.target as HTMLElement | null)?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  const step = event.shiftKey ? 0.002 : 0.005;
  const z = selectedZone.value;
  if (event.key === 'ArrowLeft') { event.preventDefault(); z.x = Math.max(0, z.x - step); }
  else if (event.key === 'ArrowRight') { event.preventDefault(); z.x = Math.min(1 - z.width, z.x + step); }
  else if (event.key === 'ArrowUp') { event.preventDefault(); z.y = Math.max(0, z.y - step); }
  else if (event.key === 'ArrowDown') { event.preventDefault(); z.y = Math.min(1 - z.height, z.y + step); }
}

onMounted(() => window.addEventListener('keydown', onKeyDown));
onBeforeUnmount(() => window.removeEventListener('keydown', onKeyDown));
</script>

<template>
  <div class="zone-workbench" :class="{ 'is-inline': inline }">
    <!-- Header -->
    <div class="flex flex-wrap items-center gap-2 pb-2.5 border-b border-line shrink-0">
      <div class="min-w-0">
        <slot name="title">
          <h3 class="m-0 text-sm font-700">可视化版式框选工作台</h3>
        </slot>
        <p class="m-0 mt-0.5 text-xs text-ink-soft">
          在虚拟参考图、本批汇总图或真实票面上精细划分区域、拆解标签/数值或自由组合；实际识别按锚点自动偏移吸附。
        </p>
      </div>
      <slot name="close" />
    </div>

    <!-- Toolbar Row -->
    <div class="flex flex-wrap items-center gap-2 py-2 shrink-0">
      <div class="inline-flex flex-wrap rounded-lg bg-surface p-0.5 border border-line text-xs">
        <button
          v-if="currentRealSample.imageSrc"
          type="button"
          class="src-tab"
          :class="{ on: canvasSource === 'real' }"
          @click="canvasSource = 'real'"
        >
          当前真实票面
        </button>
        <button
          v-if="batchVirtualRegions.length"
          type="button"
          class="src-tab"
          :class="{ on: canvasSource === 'batch-virtual' }"
          @click="canvasSource = 'batch-virtual'"
        >
          本批汇总参考（{{ validBatchSamples.length }}张）
        </button>
        <button
          type="button"
          class="src-tab"
          :class="{ on: canvasSource === 'virtual-invoice' }"
          @click="canvasSource = 'virtual-invoice'"
        >
          虚拟标准发票
        </button>
        <button
          type="button"
          class="src-tab"
          :class="{ on: canvasSource === 'virtual-delivery' }"
          @click="canvasSource = 'virtual-delivery'"
        >
          虚拟送货单
        </button>
      </div>

      <select
        v-if="canvasSource === 'real' && validBatchSamples.length > 1"
        v-model="activeBatchSampleId"
        class="field-input text-xs py-1 px-2 max-w-52"
        aria-label="切换本批真实票据验证"
      >
        <option value="">{{ sampleTitle || '当前打开票据' }}</option>
        <option v-for="s in validBatchSamples" :key="s.id" :value="s.id">{{ s.title }}</option>
      </select>

      <button
        type="button"
        class="px-2.5 py-1 text-xs rounded-md"
        :class="drawMode ? 'btn-primary' : 'btn'"
        @click="drawMode = !drawMode"
      >
        {{ drawMode ? '取消画框（拖拽画布绘制）' : '＋ 拖拽画新框' }}
      </button>

      <div class="ml-auto flex flex-wrap items-center gap-1.5 text-xs">
        <span class="text-ink-soft">图层:</span>
        <button type="button" class="layer-chip" :class="{ on: showRawLayer }" @click="showRawLayer = !showRawLayer">原始碎片</button>
        <button type="button" class="layer-chip" :class="{ on: showGroupedLayer }" @click="showGroupedLayer = !showGroupedLayer">聚合结果</button>
        <button type="button" class="layer-chip" :class="{ on: showZoneLayer }" @click="showZoneLayer = !showZoneLayer">版式区域</button>
        <button type="button" class="layer-chip" :class="{ on: showAnchorLayer }" @click="showAnchorLayer = !showAnchorLayer">锚点吸附</button>

        <div class="inline-flex items-center rounded-md border border-line bg-panel overflow-hidden ml-1">
          <button type="button" class="zoom-btn" aria-label="缩小画布" @click="changeZoom(-20)">−</button>
          <button type="button" class="zoom-btn font-mono px-1.5" title="重置为 100%" @click="zoomPct = 100">{{ zoomPct }}%</button>
          <button type="button" class="zoom-btn" aria-label="放大画布" @click="changeZoom(20)">＋</button>
        </div>
      </div>
    </div>

    <!-- Main Split -->
    <div class="zone-editor-body">
      <OcrZoneCanvas
        :canvas-source="canvasSource"
        :draw-mode="drawMode"
        :canvas-width-px="canvasWidthPx"
        :show-raw-layer="showRawLayer"
        :show-grouped-layer="showGroupedLayer"
        :show-zone-layer="showZoneLayer"
        :show-anchor-layer="showAnchorLayer"
        :current-real-sample="currentRealSample"
        :batch-virtual-regions="batchVirtualRegions"
        :valid-batch-samples-count="validBatchSamples.length"
        :active-sample-regions="activeSampleRegions"
        :live-grouped-regions="liveGroupedRegions"
        :resolved-preview-zones="resolvedPreviewZones"
        :selected-id="selectedId"
        :hovered-zone-id="hoveredZoneId"
        :hovered-block-idx="hoveredBlockIdx"
        :selected-block-indices="selectedBlockIndices"
        @select-zone="selectZoneFromCanvas"
        @hover-zone="hoveredZoneId = $event"
        @hover-block="hoveredBlockIdx = $event"
        @toggle-block-select="toggleBlockSelect"
        @update-zone-rect="updateZoneRect"
        @finish-draw-box="finishDrawBox"
      />

      <!-- Right Dual-Tab Inspector -->
      <aside class="zone-sidebar">
        <div class="sidebar-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            class="sidebar-tab"
            :class="{ on: sidebarTab === 'zones' }"
            :aria-selected="sidebarTab === 'zones'"
            @click="sidebarTab = 'zones'"
          >
            区域设置（{{ visibleZones.length }}）
          </button>
          <button
            type="button"
            role="tab"
            class="sidebar-tab"
            :class="{ on: sidebarTab === 'blocks' }"
            :aria-selected="sidebarTab === 'blocks'"
            @click="sidebarTab = 'blocks'"
          >
            识别块明细（{{ liveGroupedRegions.length }}）
          </button>
        </div>

        <OcrZoneInspector
          v-if="sidebarTab === 'zones'"
          :visible-zones="visibleZones"
          :resolved-preview-zones="resolvedPreviewZones"
          :selected-id="selectedId"
          :selected-zone="selectedZone"
          :selected-zone-entry="selectedZoneEntry"
          :anchor-candidates="anchorCandidates"
          :inline-splits="inlineSplits"
          :compose-rules="composeRules"
          @select-zone="selectedId = $event"
          @toggle-zone-enabled="toggleZoneEnabled"
          @move-zone="moveZone"
          @remove-zone="removeZone"
          @load-invoice-preset="loadInvoicePreset"
          @load-delivery-preset="loadDeliveryPreset"
          @patch-selected-zone="patchSelectedZone"
          @pick-anchor="pickAnchorCandidate"
          @clear-anchor="clearAnchor"
          @set-zone-coord="setZoneCoord"
          @auto-fit="autoFitSelectedZone"
          @remove-inline-split="removeInlineSplit"
          @remove-compose-rule="removeComposeRule"
        />

        <OcrBlocksPanel
          v-else
          v-model:split-label-value="splitLabelValue"
          v-model:compose-separator="composeSeparator"
          :live-grouped-regions="liveGroupedRegions"
          :hovered-block-idx="hoveredBlockIdx"
          :selected-block-indices="selectedBlockIndices"
          @hover-block="hoveredBlockIdx = $event"
          @toggle-block-select="toggleBlockSelect"
          @clear-block-selection="selectedBlockIndices = []"
          @compose-selected="composeSelectedBlocks"
          @remove-compose-rule="removeComposeRule"
          @split-merged-block="splitMergedBlock"
          @split-label-value="splitSingleBlockLabelValue"
          @split-at="splitSingleBlockAt"
          @create-zone-from-block="createZoneFromBlock"
        />
      </aside>
    </div>

    <!-- Footer -->
    <div class="flex items-center gap-2 pt-3 mt-2.5 border-t border-line shrink-0">
      <button type="button" class="btn px-3 py-1.5 text-xs" @click="resetDefaults">恢复默认模板</button>
      <span class="flex-1" />
      <button v-if="!inline" type="button" class="btn px-3 py-1.5 text-xs" @click="emit('close')">取消</button>
      <button type="button" class="btn-primary px-3.5 py-1.5 text-xs" @click="handleSave">保存并立即生效</button>
    </div>
  </div>
</template>

<style scoped>
.zone-workbench { display: flex; flex-direction: column; min-height: 0; flex: 1; }
.zone-workbench.is-inline {
  background: var(--panel, #fff); border: 1px solid var(--bd, #e2e8f0);
  border-radius: 12px; padding: 14px 16px; min-height: 620px; height: calc(100dvh - 250px);
}
.src-tab { padding: 4px 9px; border-radius: 6px; border: 0; cursor: pointer; background: transparent; color: var(--ink-soft, #64748b); font-size: 12px; }
.src-tab.on { background: var(--panel, #fff); color: var(--ink, #0f172a); font-weight: 600; box-shadow: 0 1px 2px #0f172a14; }
.layer-chip { padding: 2px 7px; border-radius: 999px; border: 1px solid #cbd5e1; background: #fff; color: #64748b; font-size: 11px; cursor: pointer; }
.layer-chip.on { border-color: #3b82f6; background: #eff6ff; color: #1d4ed8; font-weight: 500; }
.zoom-btn { border: 0; background: transparent; padding: 3px 7px; font-size: 11.5px; color: #334155; cursor: pointer; }
.zoom-btn:hover { background: #f1f5f9; }
.zone-editor-body { display: grid; grid-template-columns: minmax(0, 1fr) 340px; gap: 12px; min-height: 0; flex: 1; overflow: hidden; }
.zone-sidebar { display: flex; flex-direction: column; gap: 8px; min-height: 0; overflow: hidden; }
.sidebar-tabs {
  display: grid; grid-template-columns: 1fr 1fr; gap: 4px; padding: 3px;
  border-radius: 8px; border: 1px solid var(--bd, #e2e8f0); background: var(--surface, #f8fafc);
}
.sidebar-tab { padding: 5px 6px; border-radius: 6px; border: 0; background: transparent; color: #64748b; font-size: 12px; font-weight: 500; cursor: pointer; }
.sidebar-tab.on { background: var(--panel, #fff); color: var(--ink, #0f172a); font-weight: 600; box-shadow: 0 1px 2px #0f172a12; }
@media (max-width: 900px) {
  .zone-editor-body { grid-template-columns: 1fr; overflow: auto; }
}
</style>
