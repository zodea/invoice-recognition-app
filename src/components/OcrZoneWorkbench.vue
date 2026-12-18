<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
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
  type OcrTokenRole,
  type OcrZoneDocKind,
  type OcrZoneMode,
} from '../lib/ocr-region-rules.ts';
import { groupInteractiveRegions, type InteractiveRegion } from '../lib/recognition-regions.ts';
import { toast, toastError } from '../lib/toast.ts';

export interface ZoneEditorBatchSample {
  id: string;
  title: string;
  imageSrc?: string | null;
  regions: InteractiveRegion[];
}

type CanvasSource = 'real' | 'batch-virtual' | 'virtual-invoice' | 'virtual-delivery';
type DragKind = 'move' | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'draw';
type SidebarTab = 'zones' | 'blocks';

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

const MODE_META: Record<OcrZoneMode, { label: string; short: string; desc: string; color: string; bg: string }> = {
  merge_block: {
    label: '整块合并',
    short: '整块',
    desc: '框内所有碎片合为 1 整段（适合竖排栏头、多行抬头）',
    color: '#2563eb',
    bg: 'rgba(37, 99, 235, 0.13)',
  },
  merge_paragraphs: {
    label: '字段折行',
    short: '折行',
    desc: '按字段关键词拆分，同字段换行自动衔接（适合公司名、开户行、长备注）',
    color: '#7c3aed',
    bg: 'rgba(124, 58, 237, 0.13)',
  },
  merge_lines: {
    label: '同行合并',
    short: '同行',
    desc: '仅合并同行碎片，不同行保持独立（适合票号、开票日期等单行键值）',
    color: '#059669',
    bg: 'rgba(5, 150, 105, 0.13)',
  },
  split_cells: {
    label: '逐格独立',
    short: '独立',
    desc: '框内每个单元格/数字严格独立不连号（适合明细表、价税合计行）',
    color: '#d97706',
    bg: 'rgba(217, 119, 6, 0.13)',
  },
};

const DOC_KIND_OPTIONS: { value: OcrZoneDocKind; label: string }[] = [
  { value: 'all', label: '全部单据' },
  { value: 'invoice', label: '仅发票' },
  { value: 'delivery', label: '仅送货单' },
];

const ROLE_META: Record<OcrTokenRole, { label: string; badgeClass: string }> = {
  label: { label: '标签', badgeClass: 'bg-slate-200 text-slate-700' },
  value: { label: '数值', badgeClass: 'bg-emerald-100 text-emerald-800' },
  composed: { label: '🔗 组合', badgeClass: 'bg-violet-100 text-violet-800' },
  text: { label: '普通', badgeClass: 'bg-sky-100 text-sky-800' },
};

const canvasEl = ref<HTMLDivElement | null>(null);
const zones = ref<OcrRegionZone[]>([]);
const splitLabelValue = ref(false);
const inlineSplits = ref<OcrInlineSplitRule[]>([]);
const composeRules = ref<OcrComposeRule[]>([]);
const selectedBlockIndices = ref<number[]>([]);
const composeSeparator = ref<'' | ' ' | '\n'>('');
const customSplitIdx = ref<number | null>(null);
const selectedId = ref<string | null>(null);
const hoveredZoneId = ref<string | null>(null);
const hoveredBlockIdx = ref<number | null>(null);
const drawMode = ref(false);
const canvasSource = ref<CanvasSource>('virtual-invoice');
const activeBatchSampleId = ref<string>('');
const sidebarTab = ref<SidebarTab>('zones');
const zoomPct = ref(100);

const showRawLayer = ref(true);
const showGroupedLayer = ref(true);
const showZoneLayer = ref(true);
const showAnchorLayer = ref(true);

function cloneZones(list: OcrRegionZone[]): OcrRegionZone[] {
  return list.map(z => ({ ...z, ...(z.anchorRef ? { anchorRef: { ...z.anchorRef } } : {}) }));
}

function cloneInlineSplits(list: OcrInlineSplitRule[] = []): OcrInlineSplitRule[] {
  return list.map(s => ({ ...s, ...(s.anchorRef ? { anchorRef: { ...s.anchorRef } } : {}) }));
}

function cloneComposeRules(list: OcrComposeRule[] = []): OcrComposeRule[] {
  return list.map(c => ({ ...c, members: c.members.map(m => ({ ...m })) }));
}

const validBatchSamples = computed(() =>
  (props.batchSamples || []).filter(s => Array.isArray(s.regions) && s.regions.length > 0)
);

const batchVirtualRegions = computed<BatchVirtualSampleRegion[]>(() =>
  synthesizeBatchVirtualRegions(validBatchSamples.value)
);

const currentRealSample = computed<{ imageSrc: string | null; regions: InteractiveRegion[]; title: string }>(() => {
  if (activeBatchSampleId.value) {
    const picked = validBatchSamples.value.find(s => s.id === activeBatchSampleId.value);
    if (picked) {
      return {
        imageSrc: picked.imageSrc || null,
        regions: picked.regions,
        title: picked.title,
      };
    }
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
  customSplitIdx.value = null;
  const preferred = props.initialZoneId && zones.value.some(z => z.id === props.initialZoneId)
    ? props.initialZoneId
    : null;
  selectedId.value = preferred ?? zones.value[0]?.id ?? null;
  hoveredBlockIdx.value = null;
  drawMode.value = false;
  sidebarTab.value = 'zones';
  zoomPct.value = 100;
  activeBatchSampleId.value = '';
  if (props.sampleImageSrc) {
    canvasSource.value = 'real';
  } else if (props.initialDocKind === 'delivery') {
    canvasSource.value = 'virtual-delivery';
  } else {
    canvasSource.value = 'virtual-invoice';
  }
}, { immediate: true });

const activeDocKind = computed<OcrZoneDocKind>(() => {
  if (canvasSource.value === 'virtual-delivery') return 'delivery';
  if (canvasSource.value === 'virtual-invoice' || canvasSource.value === 'batch-virtual') return 'invoice';
  return props.initialDocKind === 'delivery' ? 'delivery' : 'invoice';
});

const activeSampleRegions = computed<InteractiveRegion[]>(() => {
  if (canvasSource.value === 'real' && currentRealSample.value.regions.length) {
    return currentRealSample.value.regions;
  }
  if (canvasSource.value === 'batch-virtual' && batchVirtualRegions.value.length) {
    return batchVirtualRegions.value;
  }
  if (canvasSource.value === 'virtual-delivery') return VIRTUAL_DELIVERY_REGIONS;
  return VIRTUAL_INVOICE_REGIONS;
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

const resolvedPreviewZones = computed(() =>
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

const hoveredBlock = computed(() =>
  hoveredBlockIdx.value != null ? liveGroupedRegions.value[hoveredBlockIdx.value] ?? null : null
);

const canvasWidthPx = computed(() => {
  const base = canvasSource.value === 'virtual-delivery' ? 460 : 660;
  return Math.round((base * zoomPct.value) / 100);
});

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

function pickAnchorCandidate(cand: { text: string; ref: { x: number; y: number } }) {
  const z = selectedZone.value;
  if (!z) return;
  z.anchorText = cand.text;
  z.anchorRef = { ...cand.ref };
}

function clearAnchor() {
  const z = selectedZone.value;
  if (!z) return;
  delete z.anchorText;
  delete z.anchorRef;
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
    x,
    y,
    width,
    height,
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
    x,
    y,
    width,
    height,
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
  if (idx < 0) return;
  const next = idx + dir;
  if (next < 0 || next >= zones.value.length) return;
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

function splitSingleBlockLabelValue(block: InteractiveRegion) {
  const detected = detectLabelValueSplit(block.text);
  if (!detected) return;
  const rule: OcrInlineSplitRule = {
    id: 'split-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 5),
    matchPrefix: detected.left,
    splitAt: detected.splitAt,
    anchorRef: { x: block.x + block.width / 2, y: block.y + block.height / 2 },
    docKind: activeDocKind.value,
    enabled: true,
  };
  inlineSplits.value = [...inlineSplits.value, rule];
  selectedBlockIndices.value = [];
  customSplitIdx.value = null;
  toast(`已拆开为「${detected.left}」与「${detected.right}」`);
}

function splitSingleBlockAt(block: InteractiveRegion, splitAt: number) {
  const left = block.text.slice(0, splitAt).trim();
  const right = block.text.slice(splitAt).trim();
  if (!left || !right) return;
  const rule: OcrInlineSplitRule = {
    id: 'split-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 5),
    matchPrefix: block.text.slice(0, splitAt),
    splitAt,
    anchorRef: { x: block.x + block.width / 2, y: block.y + block.height / 2 },
    docKind: activeDocKind.value,
    enabled: true,
  };
  inlineSplits.value = [...inlineSplits.value, rule];
  selectedBlockIndices.value = [];
  customSplitIdx.value = null;
  toast(`已拆开为「${left}」与「${right}」`);
}

function toggleBlockSelect(idx: number) {
  if (selectedBlockIndices.value.includes(idx)) {
    selectedBlockIndices.value = selectedBlockIndices.value.filter(i => i !== idx);
  } else {
    selectedBlockIndices.value = [...selectedBlockIndices.value, idx];
  }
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
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      anchorText: b.text.trim().slice(0, 6),
      ...(b.tokenRole ? { role: b.tokenRole } : {}),
    })),
    docKind: activeDocKind.value,
    enabled: true,
  };
  composeRules.value = [...composeRules.value, rule];
  selectedBlockIndices.value = [];
  customSplitIdx.value = null;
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
  customSplitIdx.value = null;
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

const dragState = ref<{
  kind: DragKind;
  zoneId?: string;
  pointerId: number;
  startX: number;
  startY: number;
  orig: { x: number; y: number; width: number; height: number };
} | null>(null);

const draftDrawBox = ref<{ x: number; y: number; width: number; height: number } | null>(null);

function canvasPoint(event: PointerEvent) {
  const rect = canvasEl.value?.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
  return {
    x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
    y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
  };
}

function startZoneDrag(event: PointerEvent, zone: OcrRegionZone, kind: Exclude<DragKind, 'draw'>) {
  if (event.button !== 0 || drawMode.value) return;
  event.stopPropagation();
  event.preventDefault();
  selectedId.value = zone.id;
  sidebarTab.value = 'zones';
  const pt = canvasPoint(event);
  dragState.value = {
    kind,
    zoneId: zone.id,
    pointerId: event.pointerId,
    startX: pt.x,
    startY: pt.y,
    orig: { x: zone.x, y: zone.y, width: zone.width, height: zone.height },
  };
  try { canvasEl.value?.setPointerCapture?.(event.pointerId); } catch { /* jsdom */ }
}

function onCanvasPointerDown(event: PointerEvent) {
  if (!drawMode.value || event.button !== 0) return;
  event.preventDefault();
  const pt = canvasPoint(event);
  dragState.value = {
    kind: 'draw',
    pointerId: event.pointerId,
    startX: pt.x,
    startY: pt.y,
    orig: { x: pt.x, y: pt.y, width: 0, height: 0 },
  };
  draftDrawBox.value = { x: pt.x, y: pt.y, width: 0, height: 0 };
  try { canvasEl.value?.setPointerCapture?.(event.pointerId); } catch { /* jsdom */ }
}

function onCanvasPointerMove(event: PointerEvent) {
  const st = dragState.value;
  if (!st || st.pointerId !== event.pointerId) return;
  const pt = canvasPoint(event);
  if (st.kind === 'draw') {
    draftDrawBox.value = {
      x: Math.min(st.startX, pt.x),
      y: Math.min(st.startY, pt.y),
      width: Math.abs(pt.x - st.startX),
      height: Math.abs(pt.y - st.startY),
    };
    return;
  }
  const zone = zones.value.find(z => z.id === st.zoneId);
  if (!zone) return;
  const dx = pt.x - st.startX;
  const dy = pt.y - st.startY;
  const minSize = 0.025;
  if (st.kind === 'move') {
    zone.x = Math.max(0, Math.min(1 - st.orig.width, st.orig.x + dx));
    zone.y = Math.max(0, Math.min(1 - st.orig.height, st.orig.y + dy));
    return;
  }
  if (st.kind.includes('e')) {
    zone.width = Math.max(minSize, Math.min(1 - st.orig.x, st.orig.width + dx));
  } else if (st.kind.includes('w')) {
    const newX = Math.max(0, Math.min(st.orig.x + st.orig.width - minSize, st.orig.x + dx));
    zone.width = st.orig.x + st.orig.width - newX;
    zone.x = newX;
  }
  if (st.kind.includes('s')) {
    zone.height = Math.max(minSize, Math.min(1 - st.orig.y, st.orig.height + dy));
  } else if (st.kind.includes('n')) {
    const newY = Math.max(0, Math.min(st.orig.y + st.orig.height - minSize, st.orig.y + dy));
    zone.height = st.orig.y + st.orig.height - newY;
    zone.y = newY;
  }
}

function onCanvasPointerUp(event: PointerEvent) {
  const st = dragState.value;
  if (!st || st.pointerId !== event.pointerId) return;
  try { canvasEl.value?.releasePointerCapture?.(event.pointerId); } catch { /* jsdom */ }
  if (st.kind === 'draw' && draftDrawBox.value) {
    const box = draftDrawBox.value;
    draftDrawBox.value = null;
    drawMode.value = false;
    if (box.width >= 0.025 && box.height >= 0.025) {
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
  }
  dragState.value = null;
}

function fmtPct(v: number) {
  return Number((v * 100).toFixed(1));
}

function fmtSignedPct(v: number) {
  const n = Number((v * 100).toFixed(1));
  return `${n >= 0 ? '+' : ''}${n}%`;
}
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
      <!-- Left Canvas Column -->
      <div class="zone-canvas-col">
        <div class="zone-canvas-wrap">
          <div
            ref="canvasEl"
            class="zone-canvas"
            :class="{ 'is-draw': drawMode }"
            :style="{ width: canvasWidthPx + 'px' }"
            @pointerdown="onCanvasPointerDown"
            @pointermove="onCanvasPointerMove"
            @pointerup="onCanvasPointerUp"
            @pointercancel="onCanvasPointerUp"
          >
            <img
              v-if="canvasSource === 'real' && currentRealSample.imageSrc"
              :src="currentRealSample.imageSrc"
              :alt="currentRealSample.title"
              class="block w-full h-auto select-none pointer-events-none"
              draggable="false"
            />
            <svg
              v-else-if="canvasSource === 'batch-virtual'"
              class="virtual-doc-svg"
              viewBox="0 0 1000 640"
              preserveAspectRatio="none"
              aria-label="本批票据汇总虚拟参考图"
            >
              <rect x="0" y="0" width="1000" height="640" fill="#fcfdff" />
              <rect x="16" y="16" width="968" height="608" fill="none" stroke="#cbd5e1" stroke-dasharray="6 4" stroke-width="1.2" />
              <g v-for="(r, idx) in batchVirtualRegions" :key="'bv-' + idx">
                <rect
                  :x="r.x * 1000"
                  :y="r.y * 640"
                  :width="r.width * 1000"
                  :height="r.height * 640"
                  rx="3"
                  fill="rgba(14, 165, 233, 0.08)"
                  stroke="rgba(14, 165, 233, 0.35)"
                  stroke-width="1"
                />
                <text :x="r.x * 1000 + 3" :y="(r.y + r.height * 0.74) * 640" font-size="11" fill="#1e293b">
                  {{ r.text.length > 26 ? r.text.slice(0, 26) + '…' : r.text }}
                </text>
                <text
                  v-if="r.coveragePct != null && validBatchSamples.length > 1"
                  :x="(r.x + r.width) * 1000 - 2"
                  :y="r.y * 640 - 2"
                  text-anchor="end"
                  font-size="8.5"
                  fill="#0284c7"
                >
                  {{ r.coveragePct }}%
                </text>
              </g>
            </svg>
            <svg
              v-else-if="canvasSource === 'virtual-invoice'"
              class="virtual-doc-svg"
              viewBox="0 0 1000 640"
              preserveAspectRatio="none"
              aria-label="虚拟标准电子发票参考图"
            >
              <rect x="0" y="0" width="1000" height="640" fill="#fffdf9" />
              <g transform="translate(26, 20)" opacity="0.72">
                <rect x="0" y="0" width="76" height="76" fill="#fff" stroke="#64748b" stroke-width="1.2" />
                <rect x="6" y="6" width="20" height="20" fill="none" stroke="#334155" stroke-width="3" />
                <rect x="12" y="12" width="8" height="8" fill="#334155" />
                <rect x="50" y="6" width="20" height="20" fill="none" stroke="#334155" stroke-width="3" />
                <rect x="56" y="12" width="8" height="8" fill="#334155" />
                <rect x="6" y="50" width="20" height="20" fill="none" stroke="#334155" stroke-width="3" />
                <rect x="12" y="56" width="8" height="8" fill="#334155" />
                <rect x="34" y="34" width="10" height="10" fill="#475569" />
                <rect x="48" y="48" width="14" height="8" fill="#475569" />
                <rect x="34" y="56" width="8" height="12" fill="#475569" />
              </g>
              <line x1="335" y1="68" x2="645" y2="68" stroke="#c0564b" stroke-width="1.8" />
              <line x1="335" y1="73" x2="645" y2="73" stroke="#c0564b" stroke-width="0.9" />
              <ellipse cx="490" cy="54" rx="56" ry="30" fill="none" stroke="#ef444444" stroke-width="2" />
              <ellipse cx="490" cy="54" rx="48" ry="23" fill="none" stroke="#ef444430" stroke-width="1" />
              <text x="490" y="58" text-anchor="middle" font-size="9" fill="#ef444466" font-weight="600">全国统一发票监制章</text>
              <rect x="20" y="122" width="960" height="462" fill="none" stroke="#c58f7e" stroke-width="1.6" />
              <line x1="20" y1="252" x2="980" y2="252" stroke="#c58f7e" stroke-width="1.3" />
              <line x1="500" y1="122" x2="500" y2="252" stroke="#c58f7e" stroke-width="1.3" />
              <line x1="65" y1="122" x2="65" y2="252" stroke="#c58f7e" stroke-width="1" />
              <line x1="545" y1="122" x2="545" y2="252" stroke="#c58f7e" stroke-width="1" />
              <line x1="20" y1="288" x2="980" y2="288" stroke="#e2b9ab" stroke-width="0.9" />
              <g stroke="#e7cfc6" stroke-width="0.8" stroke-dasharray="3 3">
                <line x1="230" y1="252" x2="230" y2="424" />
                <line x1="358" y1="252" x2="358" y2="424" />
                <line x1="435" y1="252" x2="435" y2="424" />
                <line x1="528" y1="252" x2="528" y2="424" />
                <line x1="635" y1="252" x2="635" y2="424" />
                <line x1="732" y1="252" x2="732" y2="424" />
                <line x1="855" y1="252" x2="855" y2="424" />
              </g>
              <line x1="20" y1="424" x2="980" y2="424" stroke="#c58f7e" stroke-width="1.3" />
              <line x1="20" y1="464" x2="980" y2="464" stroke="#c58f7e" stroke-width="1.3" />
              <line x1="65" y1="464" x2="65" y2="584" stroke="#c58f7e" stroke-width="1" />
              <text
                v-for="(r, idx) in VIRTUAL_INVOICE_REGIONS"
                :key="'vi-' + idx"
                :x="r.x * 1000"
                :y="(r.y + r.height * 0.78) * 640"
                :font-size="idx === 0 ? 22 : 11.8"
                :fill="idx === 0 ? '#9f4a3c' : '#334155'"
                :font-weight="idx === 0 ? '700' : '400'"
              >
                {{ r.text }}
              </text>
            </svg>
            <svg
              v-else
              class="virtual-doc-svg"
              viewBox="0 0 800 900"
              preserveAspectRatio="none"
              aria-label="虚拟送货单参考图"
            >
              <rect x="0" y="0" width="800" height="900" fill="#ffffff" />
              <line x1="120" y1="92" x2="680" y2="92" stroke="#334155" stroke-width="1.5" />
              <rect x="34" y="192" width="732" height="430" fill="none" stroke="#64748b" stroke-width="1.4" />
              <line x1="34" y1="252" x2="766" y2="252" stroke="#64748b" stroke-width="1.2" />
              <line x1="34" y1="324" x2="766" y2="324" stroke="#cbd5e1" stroke-width="1" />
              <line x1="34" y1="396" x2="766" y2="396" stroke="#cbd5e1" stroke-width="1" />
              <line x1="34" y1="468" x2="766" y2="468" stroke="#cbd5e1" stroke-width="1" />
              <line x1="34" y1="540" x2="766" y2="540" stroke="#cbd5e1" stroke-width="1" />
              <line x1="210" y1="192" x2="210" y2="622" stroke="#cbd5e1" stroke-width="1" />
              <line x1="338" y1="192" x2="338" y2="622" stroke="#cbd5e1" stroke-width="1" />
              <line x1="425" y1="192" x2="425" y2="622" stroke="#cbd5e1" stroke-width="1" />
              <line x1="520" y1="192" x2="520" y2="622" stroke="#cbd5e1" stroke-width="1" />
              <line x1="625" y1="192" x2="625" y2="622" stroke="#cbd5e1" stroke-width="1" />
              <text
                v-for="(r, idx) in VIRTUAL_DELIVERY_REGIONS"
                :key="'vd-' + idx"
                :x="r.x * 800"
                :y="(r.y + r.height * 0.78) * 900"
                :font-size="idx === 0 ? 22 : 13.5"
                :fill="idx === 0 ? '#0f172a' : '#334155'"
                :font-weight="idx === 0 ? '700' : '400'"
              >
                {{ r.text }}
              </text>
            </svg>

            <!-- Layer 1: Raw OCR fragments -->
            <svg v-if="showRawLayer" class="zone-preview-svg z-1" viewBox="0 0 1000 1000" preserveAspectRatio="none">
              <rect
                v-for="(r, idx) in activeSampleRegions"
                :key="'raw-' + idx"
                class="raw-frag-rect"
                :x="r.x * 1000"
                :y="r.y * 1000"
                :width="r.width * 1000"
                :height="r.height * 1000"
                vector-effect="non-scaling-stroke"
              />
            </svg>

            <!-- Layer 2: Live grouped-result preview -->
            <svg
              v-if="showGroupedLayer"
              class="zone-preview-svg z-2"
              :class="{ 'pointer-interactive': !showZoneLayer && !drawMode }"
              viewBox="0 0 1000 1000"
              preserveAspectRatio="none"
            >
              <rect
                v-for="(g, idx) in liveGroupedRegions"
                :key="'g-' + idx"
                class="live-group-rect"
                :class="[
                  {
                    'is-hot': hoveredBlockIdx === idx,
                    'is-merged': (g.sourceCount ?? 1) > 1 && g.tokenRole !== 'composed',
                    'is-picked': selectedBlockIndices.includes(idx),
                  },
                  g.tokenRole ? `is-role-${g.tokenRole}` : '',
                ]"
                :x="g.x * 1000"
                :y="g.y * 1000"
                :width="g.width * 1000"
                :height="g.height * 1000"
                vector-effect="non-scaling-stroke"
                @pointerenter="hoveredBlockIdx = idx"
                @pointerleave="hoveredBlockIdx = null"
                @click.stop="toggleBlockSelect(idx)"
              >
                <title>{{ g.text }}</title>
              </rect>
            </svg>

            <!-- Layer 3: Anchor snap offset lines & resolved ghost boxes -->
            <svg v-if="showAnchorLayer" class="zone-preview-svg z-3" viewBox="0 0 1000 1000" preserveAspectRatio="none">
              <g v-for="entry in resolvedPreviewZones" :key="'snap-' + entry.zone.id">
                <rect
                  v-if="entry.zone.enabled && entry.hasShift"
                  class="snapped-ghost-rect"
                  :x="entry.resolved.x * 1000"
                  :y="entry.resolved.y * 1000"
                  :width="entry.resolved.width * 1000"
                  :height="entry.resolved.height * 1000"
                  :stroke="MODE_META[entry.zone.mode].color"
                  vector-effect="non-scaling-stroke"
                />
                <line
                  v-if="entry.zone.enabled && entry.hasShift && entry.zone.anchorRef && entry.resolved.anchorPoint"
                  class="anchor-shift-line"
                  :x1="entry.zone.anchorRef.x * 1000"
                  :y1="entry.zone.anchorRef.y * 1000"
                  :x2="entry.resolved.anchorPoint.x * 1000"
                  :y2="entry.resolved.anchorPoint.y * 1000"
                  vector-effect="non-scaling-stroke"
                />
              </g>
            </svg>

            <!-- Layer 4: Interactive zones -->
            <template v-if="showZoneLayer">
              <div
                v-for="{ zone, resolved } in resolvedPreviewZones"
                :key="zone.id"
                class="zone-box"
                :class="{ 'is-selected': selectedId === zone.id, 'is-disabled': !zone.enabled }"
                :style="{
                  left: (zone.x * 100) + '%',
                  top: (zone.y * 100) + '%',
                  width: (zone.width * 100) + '%',
                  height: (zone.height * 100) + '%',
                  borderColor: MODE_META[zone.mode].color,
                  backgroundColor: MODE_META[zone.mode].bg,
                }"
                @pointerenter="hoveredZoneId = zone.id"
                @pointerleave="hoveredZoneId = null"
                @pointerdown="startZoneDrag($event, zone, 'move')"
              >
                <span
                  class="zone-tag"
                  :class="{ 'is-expanded': selectedId === zone.id || hoveredZoneId === zone.id }"
                  :style="{ backgroundColor: MODE_META[zone.mode].color }"
                >
                  <template v-if="selectedId === zone.id || hoveredZoneId === zone.id">
                    {{ zone.name }} · {{ MODE_META[zone.mode].label }}<template v-if="zone.anchorText"> · ⚓{{ zone.anchorText }}</template>
                  </template>
                  <template v-else>{{ zone.name }}</template>
                </span>
                <span
                  v-if="showAnchorLayer && resolved.anchorPoint && zone.enabled"
                  class="zone-anchor-dot"
                  :title="`锚点已吸附：${zone.anchorText}`"
                  :style="{
                    left: (((resolved.anchorPoint.x - zone.x) / Math.max(zone.width, 0.01)) * 100) + '%',
                    top: (((resolved.anchorPoint.y - zone.y) / Math.max(zone.height, 0.01)) * 100) + '%',
                  }"
                />
                <template v-if="selectedId === zone.id && !drawMode">
                  <span class="zone-handle nw" @pointerdown="startZoneDrag($event, zone, 'nw')" />
                  <span class="zone-handle n" @pointerdown="startZoneDrag($event, zone, 'n')" />
                  <span class="zone-handle ne" @pointerdown="startZoneDrag($event, zone, 'ne')" />
                  <span class="zone-handle e" @pointerdown="startZoneDrag($event, zone, 'e')" />
                  <span class="zone-handle se" @pointerdown="startZoneDrag($event, zone, 'se')" />
                  <span class="zone-handle s" @pointerdown="startZoneDrag($event, zone, 's')" />
                  <span class="zone-handle sw" @pointerdown="startZoneDrag($event, zone, 'sw')" />
                  <span class="zone-handle w" @pointerdown="startZoneDrag($event, zone, 'w')" />
                </template>
              </div>
            </template>

            <div
              v-if="draftDrawBox"
              class="zone-draft"
              :style="{
                left: (draftDrawBox.x * 100) + '%',
                top: (draftDrawBox.y * 100) + '%',
                width: (draftDrawBox.width * 100) + '%',
                height: (draftDrawBox.height * 100) + '%',
              }"
            />
          </div>
        </div>

        <!-- Bottom Status Bar -->
        <div class="canvas-status-bar">
          <template v-if="hoveredBlock">
            <span class="status-pill bg-sky-100 text-sky-800">#{{ (hoveredBlockIdx ?? 0) + 1 }}</span>
            <span v-if="hoveredBlock.tokenRole" class="status-pill" :class="ROLE_META[hoveredBlock.tokenRole].badgeClass">
              {{ ROLE_META[hoveredBlock.tokenRole].label }}
            </span>
            <span v-if="hoveredBlock.zoneName" class="status-pill bg-violet-100 text-violet-800">{{ hoveredBlock.zoneName }}</span>
            <span class="status-pill" :class="(hoveredBlock.sourceCount ?? 1) > 1 ? 'bg-blue-100 text-blue-800' : 'bg-slate-100 text-slate-700'">
              {{ (hoveredBlock.sourceCount ?? 1) > 1 ? `合并 ${hoveredBlock.sourceCount} 碎片` : '独立块' }}
            </span>
            <span class="truncate flex-1 font-medium text-ink">{{ hoveredBlock.text }}</span>
          </template>
          <template v-else>
            <span class="text-ink-soft">
              原始碎片 <b>{{ activeSampleRegions.length }}</b> 个 → 聚合为 <b>{{ liveGroupedRegions.length }}</b> 个可点击文字块
            </span>
            <span class="ml-auto text-[11px] text-ink-soft">方向键微调选中区（Shift 更精细）</span>
          </template>
        </div>
      </div>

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

        <!-- Tab 1: Zones -->
        <template v-if="sidebarTab === 'zones'">
          <div class="zone-list-panel">
            <div class="flex flex-wrap items-center gap-1.5 mb-1">
              <strong class="text-xs mr-auto">快捷模板</strong>
              <button type="button" class="preset-btn" @click="loadInvoicePreset">数电发票(9区)</button>
              <button type="button" class="preset-btn" @click="loadDeliveryPreset">送货单(3区)</button>
            </div>
            <div class="zone-list-scroll">
              <div v-if="!visibleZones.length" class="text-xs text-ink-soft py-3 text-center">
                当前单据暂无区域，可点上方模板或「＋ 拖拽画新框」
              </div>
              <div
                v-for="{ zone, groupedInside } in resolvedPreviewZones"
                :key="zone.id"
                class="zone-item"
                :class="{ on: selectedId === zone.id }"
                @click="selectedId = zone.id"
              >
                <input v-model="zone.enabled" type="checkbox" :aria-label="`启用 ${zone.name}`" @click.stop />
                <span class="zone-dot" :style="{ backgroundColor: MODE_META[zone.mode].color }" />
                <span class="min-w-0 flex-1 truncate text-xs font-medium">{{ zone.name }}</span>
                <span class="zone-count-pill">{{ groupedInside.length }}块</span>
                <span class="text-[10px] text-ink-soft shrink-0">{{ MODE_META[zone.mode].short }}</span>
                <button type="button" class="zone-order" :aria-label="`上移 ${zone.name}`" title="提高优先级" @click.stop="moveZone(zone.id, -1)">↑</button>
                <button type="button" class="zone-order" :aria-label="`下移 ${zone.name}`" title="降低优先级" @click.stop="moveZone(zone.id, 1)">↓</button>
                <button type="button" class="zone-del" :aria-label="`删除 ${zone.name}`" @click.stop="removeZone(zone.id)">✕</button>
              </div>
            </div>
          </div>

          <div v-if="selectedZone" class="zone-inspector">
            <div class="grid grid-cols-[minmax(0,1fr)_92px] gap-1.5">
              <label class="field-label">区域名称
                <input v-model="selectedZone.name" class="field-input text-xs" />
              </label>
              <label class="field-label">适用单据
                <select
                  :value="selectedZone.docKind || 'all'"
                  class="field-input text-xs"
                  @change="selectedZone.docKind = (($event.target as HTMLSelectElement).value as OcrZoneDocKind)"
                >
                  <option v-for="opt in DOC_KIND_OPTIONS" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
                </select>
              </label>
            </div>

            <div class="field-label">
              合并方式
              <div class="grid grid-cols-4 gap-1 mt-1">
                <button
                  v-for="(meta, key) in MODE_META"
                  :key="key"
                  type="button"
                  class="mode-btn"
                  :class="{ on: selectedZone.mode === key }"
                  :style="selectedZone.mode === key ? { borderColor: meta.color, color: meta.color, backgroundColor: meta.bg } : undefined"
                  @click="selectedZone.mode = key"
                >
                  {{ meta.label }}
                </button>
              </div>
              <p class="m-0 mt-1 text-[11px] text-ink-soft leading-snug">{{ MODE_META[selectedZone.mode].desc }}</p>
              <label class="flex items-center gap-1.5 mt-1.5 text-[11px] text-ink cursor-pointer">
                <input v-model="selectedZone.splitLabelValue" type="checkbox" />
                自动拆开本区「标签与数值」（如 （小写）¥500.00 → 两块）
              </label>
            </div>

            <div class="field-label">
              <div class="flex items-center justify-between gap-1">
                <span>定位锚点词（自动偏移吸附）</span>
                <span
                  v-if="selectedZone.anchorText && selectedZoneEntry"
                  class="text-[10.5px] font-medium"
                  :class="selectedZoneEntry.resolved.snapped ? 'text-emerald-700' : 'text-amber-700'"
                >
                  {{ selectedZoneEntry.resolved.snapped
                    ? `✓ 已吸附 (${fmtSignedPct(selectedZoneEntry.resolved.dx)}, ${fmtSignedPct(selectedZoneEntry.resolved.dy)})`
                    : '未命中，按预设方位' }}
                </span>
              </div>
              <div class="flex items-center gap-1.5 mt-1">
                <input v-model="selectedZone.anchorText" class="field-input text-xs flex-1" placeholder="如：税率、购、销、开户|备" />
                <button v-if="selectedZone.anchorText" type="button" class="btn px-2 py-1 text-[11px]" @click="clearAnchor">清除</button>
              </div>
            </div>

            <div v-if="anchorCandidates.length" class="flex flex-wrap items-center gap-1">
              <span class="text-[11px] text-ink-soft">框内候选：</span>
              <button
                v-for="cand in anchorCandidates"
                :key="cand.label"
                type="button"
                class="anchor-chip"
                :class="{ on: selectedZone.anchorText === cand.text }"
                @click="pickAnchorCandidate(cand)"
              >
                ⚓ {{ cand.label }}
              </button>
            </div>

            <div class="pt-1 border-t border-line">
              <div class="flex items-center justify-between mb-1">
                <span class="text-[11px] font-medium text-ink-soft">精细方位（%）</span>
                <button type="button" class="preset-btn" @click="autoFitSelectedZone">紧贴框内文字</button>
              </div>
              <div class="grid grid-cols-4 gap-1">
                <label class="coord-cell">X
                  <input type="number" step="0.5" min="0" max="98" :value="fmtPct(selectedZone.x)" @change="setZoneCoord('x', Number(($event.target as HTMLInputElement).value))" />
                </label>
                <label class="coord-cell">Y
                  <input type="number" step="0.5" min="0" max="98" :value="fmtPct(selectedZone.y)" @change="setZoneCoord('y', Number(($event.target as HTMLInputElement).value))" />
                </label>
                <label class="coord-cell">宽
                  <input type="number" step="0.5" min="2" max="100" :value="fmtPct(selectedZone.width)" @change="setZoneCoord('width', Number(($event.target as HTMLInputElement).value))" />
                </label>
                <label class="coord-cell">高
                  <input type="number" step="0.5" min="2" max="100" :value="fmtPct(selectedZone.height)" @change="setZoneCoord('height', Number(($event.target as HTMLInputElement).value))" />
                </label>
              </div>
            </div>

            <div v-if="selectedZoneEntry" class="zone-live-preview">
              <div class="flex items-center justify-between text-[11px] mb-1">
                <strong class="text-ink">本区实时效果</strong>
                <span class="text-ink-soft">
                  {{ selectedZoneEntry.rawInside.length }} 碎片 → <b>{{ selectedZoneEntry.groupedInside.length }}</b> 块
                </span>
              </div>
              <div v-if="!selectedZoneEntry.groupedInside.length" class="text-[11px] text-ink-soft">
                当前画布此区域内未落入文字碎片
              </div>
              <div v-else class="flex flex-wrap gap-1 max-h-24 overflow-auto">
                <span
                  v-for="(blk, bi) in selectedZoneEntry.groupedInside.slice(0, 8)"
                  :key="bi"
                  class="preview-text-chip"
                  :title="blk.text"
                >
                  {{ blk.text.length > 22 ? blk.text.slice(0, 22) + '…' : blk.text }}
                </span>
                <span v-if="selectedZoneEntry.groupedInside.length > 8" class="text-[10.5px] text-ink-soft self-center">
                  …共 {{ selectedZoneEntry.groupedInside.length }} 块
                </span>
              </div>
            </div>

            <details v-if="inlineSplits.length || composeRules.length" class="text-[11px] pt-1 border-t border-line">
              <summary class="cursor-pointer font-medium text-ink-soft select-none">
                已配置拆解/组合规则（{{ inlineSplits.length + composeRules.length }} 条）
              </summary>
              <div class="flex flex-col gap-1 mt-1.5">
                <div v-for="sp in inlineSplits" :key="sp.id" class="flex items-center gap-1 bg-amber-50 rounded px-1.5 py-0.5">
                  <span class="text-amber-800 font-medium">✂ 拆</span>
                  <span class="truncate flex-1">「{{ sp.matchPrefix }}」</span>
                  <button type="button" class="zone-del" @click="removeInlineSplit(sp.id)">✕</button>
                </div>
                <div v-for="cp in composeRules" :key="cp.id" class="flex items-center gap-1 bg-violet-50 rounded px-1.5 py-0.5">
                  <span class="text-violet-800 font-medium">🔗 合</span>
                  <span class="truncate flex-1">{{ cp.name }}（{{ cp.members.length }}块）</span>
                  <button type="button" class="zone-del" @click="removeComposeRule(cp.id)">✕</button>
                </div>
              </div>
            </details>
          </div>
        </template>

        <!-- Tab 2: Live Blocks Breakdown + Inline Split & Custom Compose -->
        <div v-else class="blocks-panel">
          <div class="flex flex-col gap-1.5 pb-1.5 border-b border-line">
            <label class="flex items-center gap-1.5 text-xs font-medium text-ink cursor-pointer">
              <input v-model="splitLabelValue" type="checkbox" />
              自动拆开「标签与数值」（无需重识）
            </label>
            <div class="flex flex-wrap items-center gap-1 text-[10px]">
              <span class="status-pill bg-slate-200 text-slate-700">标签</span>
              <span class="status-pill bg-emerald-100 text-emerald-800">数值</span>
              <span class="status-pill bg-violet-100 text-violet-800">🔗 自定义组合</span>
              <span class="status-pill bg-sky-100 text-sky-800">普通块</span>
              <span class="text-ink-soft ml-auto">勾选多块可自由组合</span>
            </div>
          </div>

          <div v-if="selectedBlockIndices.length >= 2" class="compose-bar">
            <span class="text-[11px] font-semibold text-violet-900">已选 {{ selectedBlockIndices.length }} 块</span>
            <select v-model="composeSeparator" class="compose-sep-select" aria-label="组合拼接符">
              <option value="">无缝</option>
              <option value=" ">空格</option>
              <option value="\n">换行</option>
            </select>
            <button type="button" class="compose-go-btn" @click="composeSelectedBlocks">🔗 组合为 1 块</button>
            <button type="button" class="zone-del" title="清空已选" @click="selectedBlockIndices = []">✕</button>
          </div>

          <div class="blocks-scroll">
            <div
              v-for="(g, idx) in liveGroupedRegions"
              :key="'blk-' + idx"
              class="block-row"
              :class="{
                on: hoveredBlockIdx === idx,
                'is-picked': selectedBlockIndices.includes(idx),
                'is-composed': g.tokenRole === 'composed',
              }"
              @pointerenter="hoveredBlockIdx = idx"
              @pointerleave="hoveredBlockIdx = null"
            >
              <input
                type="checkbox"
                class="mt-0.5 shrink-0 cursor-pointer"
                :checked="selectedBlockIndices.includes(idx)"
                :aria-label="`选择第 ${idx + 1} 块用于组合`"
                @change="toggleBlockSelect(idx)"
              />
              <span class="block-idx">#{{ idx + 1 }}</span>
              <div class="min-w-0 flex-1">
                <div class="text-xs text-ink break-all leading-snug">{{ g.text }}</div>
                <div class="flex flex-wrap items-center gap-1 mt-0.5 text-[10px] text-ink-soft">
                  <span v-if="g.tokenRole" class="status-pill" :class="ROLE_META[g.tokenRole].badgeClass">
                    {{ ROLE_META[g.tokenRole].label }}
                  </span>
                  <span v-else class="status-pill" :class="(g.sourceCount ?? 1) > 1 ? 'bg-blue-50 text-blue-700' : 'bg-slate-100 text-slate-600'">
                    {{ (g.sourceCount ?? 1) > 1 ? `合并 ${g.sourceCount} 碎片` : '独立' }}
                  </span>
                  <span v-if="g.zoneName" class="truncate max-w-24">{{ g.zoneName }}</span>
                  <span v-else class="text-amber-700">默认规则</span>
                  <span v-if="g.score != null" class="ml-auto font-mono">{{ Math.round(g.score * 100) }}%</span>
                </div>
                <div v-if="customSplitIdx === idx" class="char-split-bar">
                  <span class="text-[10px] text-ink-soft w-full">点击字间「|」即可从该处拆成两块：</span>
                  <template v-for="(ch, ci) in g.text.split('')" :key="ci">
                    <span class="char-tok">{{ ch }}</span>
                    <button
                      v-if="ci < g.text.length - 1"
                      type="button"
                      class="char-cut"
                      :title="`从「${g.text.slice(0, ci + 1)}」后切开`"
                      @click.stop="splitSingleBlockAt(g, ci + 1)"
                    >
                      |
                    </button>
                  </template>
                </div>
              </div>
              <div class="flex flex-col items-end gap-1 shrink-0">
                <button
                  v-if="g.composeId"
                  type="button"
                  class="preset-btn is-dissolve"
                  title="解散此自定义组合，还原为原原子块"
                  @click="removeComposeRule(g.composeId)"
                >
                  解散
                </button>
                <button
                  v-else-if="(g.sourceCount ?? 1) > 1"
                  type="button"
                  class="preset-btn is-split"
                  title="为此合并块添加最高优先级独立区，立即拆开"
                  @click="splitMergedBlock(g)"
                >
                  ✂ 拆碎片
                </button>
                <button
                  v-else-if="detectLabelValueSplit(g.text)"
                  type="button"
                  class="preset-btn is-split"
                  title="按标签与数值边界直接拆成两块（无需重识）"
                  @click="splitSingleBlockLabelValue(g)"
                >
                  ✂ 拆开
                </button>
                <button
                  v-else-if="!g.zoneId"
                  type="button"
                  class="preset-btn"
                  title="围绕此文字块创建专属版式区域"
                  @click="createZoneFromBlock(g)"
                >
                  ＋建区
                </button>
                <button
                  v-if="!g.composeId && g.text.length >= 2"
                  type="button"
                  class="char-cut-toggle"
                  :title="customSplitIdx === idx ? '收起字符切点' : '按任意字符位置切开'"
                  @click="customSplitIdx = customSplitIdx === idx ? null : idx"
                >
                  {{ customSplitIdx === idx ? '收起' : '自定切点' }}
                </button>
              </div>
            </div>
          </div>
        </div>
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
.zone-workbench {
  display: flex;
  flex-direction: column;
  min-height: 0;
  flex: 1;
}
.zone-workbench.is-inline {
  background: var(--panel, #fff);
  border: 1px solid var(--bd, #e2e8f0);
  border-radius: 12px;
  padding: 14px 16px;
  min-height: 620px;
  height: calc(100dvh - 250px);
}
.src-tab {
  padding: 4px 9px;
  border-radius: 6px;
  border: 0;
  cursor: pointer;
  background: transparent;
  color: var(--ink-soft, #64748b);
  font-size: 12px;
}
.src-tab.on {
  background: var(--panel, #fff);
  color: var(--ink, #0f172a);
  font-weight: 600;
  box-shadow: 0 1px 2px #0f172a14;
}
.layer-chip {
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid #cbd5e1;
  background: #fff;
  color: #64748b;
  font-size: 11px;
  cursor: pointer;
}
.layer-chip.on {
  border-color: #3b82f6;
  background: #eff6ff;
  color: #1d4ed8;
  font-weight: 500;
}
.zoom-btn {
  border: 0;
  background: transparent;
  padding: 3px 7px;
  font-size: 11.5px;
  color: #334155;
  cursor: pointer;
}
.zoom-btn:hover { background: #f1f5f9; }
.zone-editor-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 340px;
  gap: 12px;
  min-height: 0;
  flex: 1;
  overflow: hidden;
}
.zone-canvas-col {
  display: flex;
  flex-direction: column;
  min-height: 0;
  gap: 6px;
}
.zone-canvas-wrap {
  min-height: 0;
  flex: 1;
  overflow: auto;
  padding: 14px;
  border-radius: 10px;
  border: 1px solid var(--bd, #e2e8f0);
  background: #eef1f5 radial-gradient(#d8dee6 1px, transparent 1px) 0 0 / 14px 14px;
  display: flex;
  align-items: flex-start;
  justify-content: center;
}
.zone-canvas {
  position: relative;
  flex: none;
  background: #fff;
  box-shadow: 0 8px 24px -8px #0f172a30;
  user-select: none;
  touch-action: none;
}
.zone-canvas.is-draw { cursor: crosshair; }
.virtual-doc-svg {
  display: block;
  width: 100%;
  height: auto;
  pointer-events: none;
}
.zone-preview-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.zone-preview-svg.pointer-interactive .live-group-rect {
  pointer-events: auto;
  cursor: pointer;
}
.raw-frag-rect {
  fill: none;
  stroke: rgba(100, 116, 139, 0.32);
  stroke-width: 0.9px;
  stroke-dasharray: 2 2;
}
.live-group-rect {
  fill: rgba(14, 165, 233, 0.06);
  stroke: rgba(14, 165, 233, 0.58);
  stroke-width: 1.2px;
  stroke-dasharray: 4 2;
  transition: fill 0.1s ease, stroke 0.1s ease;
}
.live-group-rect.is-merged {
  fill: rgba(37, 99, 235, 0.09);
  stroke: rgba(37, 99, 235, 0.65);
  stroke-dasharray: none;
}
.live-group-rect.is-role-label {
  fill: rgba(100, 116, 139, 0.08);
  stroke: #64748b;
  stroke-dasharray: 3 2;
}
.live-group-rect.is-role-value {
  fill: rgba(5, 150, 105, 0.12);
  stroke: #059669;
  stroke-dasharray: none;
}
.live-group-rect.is-role-composed {
  fill: rgba(124, 58, 237, 0.15);
  stroke: #7c3aed;
  stroke-width: 1.8px;
  stroke-dasharray: none;
}
.live-group-rect.is-picked {
  fill: rgba(124, 58, 237, 0.24);
  stroke: #6d28d9;
  stroke-width: 2.3px;
  stroke-dasharray: none;
}
.live-group-rect.is-hot {
  fill: rgba(14, 165, 233, 0.28);
  stroke: #0284c7;
  stroke-width: 2.2px;
  stroke-dasharray: none;
}
.snapped-ghost-rect {
  fill: none;
  stroke-width: 1.5px;
  stroke-dasharray: 5 3;
  opacity: 0.78;
}
.anchor-shift-line {
  stroke: #ef4444;
  stroke-width: 1.4px;
  stroke-dasharray: 3 2;
}
.zone-box {
  position: absolute;
  z-index: 4;
  border: 1.8px solid #2563eb;
  border-radius: 3px;
  cursor: move;
  box-sizing: border-box;
}
.zone-box.is-selected {
  z-index: 6;
  border-width: 2px;
  box-shadow: 0 0 0 2px #ffffffdd, 0 4px 14px #0f172a33;
}
.zone-box.is-disabled {
  opacity: 0.3;
  border-style: dashed;
}
.zone-tag {
  position: absolute;
  left: 2px;
  top: 2px;
  padding: 0 5px;
  border-radius: 3px;
  color: #fff;
  font-size: 9.5px;
  font-weight: 600;
  line-height: 1.45;
  white-space: nowrap;
  pointer-events: none;
  opacity: 0.88;
}
.zone-tag.is-expanded {
  left: -1px;
  top: -18px;
  padding: 1px 6px;
  border-radius: 4px 4px 0 0;
  font-size: 10.5px;
  opacity: 1;
}
.zone-anchor-dot {
  position: absolute;
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: #ef4444;
  border: 2px solid #fff;
  transform: translate(-50%, -50%);
  box-shadow: 0 0 0 1px #ef4444;
  pointer-events: none;
}
.zone-handle {
  position: absolute;
  width: 9px;
  height: 9px;
  border-radius: 999px;
  background: #fff;
  border: 2px solid #1e293b;
  z-index: 7;
}
.zone-handle.nw { left: -5px; top: -5px; cursor: nwse-resize; }
.zone-handle.n  { left: 50%; top: -5px; transform: translateX(-50%); cursor: ns-resize; }
.zone-handle.ne { right: -5px; top: -5px; cursor: nesw-resize; }
.zone-handle.e  { right: -5px; top: 50%; transform: translateY(-50%); cursor: ew-resize; }
.zone-handle.se { right: -5px; bottom: -5px; cursor: nwse-resize; }
.zone-handle.s  { left: 50%; bottom: -5px; transform: translateX(-50%); cursor: ns-resize; }
.zone-handle.sw { left: -5px; bottom: -5px; cursor: nesw-resize; }
.zone-handle.w  { left: -5px; top: 50%; transform: translateY(-50%); cursor: ew-resize; }
.zone-draft {
  position: absolute;
  z-index: 8;
  border: 2px dashed #4f46e5;
  background: rgba(79, 70, 229, 0.14);
  pointer-events: none;
}
.canvas-status-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid var(--bd, #e2e8f0);
  background: var(--panel, #fff);
  font-size: 11.5px;
  min-height: 30px;
}
.status-pill {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
}
.zone-sidebar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  overflow: hidden;
}
.sidebar-tabs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  padding: 3px;
  border-radius: 8px;
  border: 1px solid var(--bd, #e2e8f0);
  background: var(--surface, #f8fafc);
}
.sidebar-tab {
  padding: 5px 6px;
  border-radius: 6px;
  border: 0;
  background: transparent;
  color: #64748b;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.sidebar-tab.on {
  background: var(--panel, #fff);
  color: var(--ink, #0f172a);
  font-weight: 600;
  box-shadow: 0 1px 2px #0f172a12;
}
.zone-list-panel,
.zone-inspector,
.blocks-panel {
  border: 1px solid var(--bd, #e2e8f0);
  border-radius: 10px;
  background: var(--panel, #fff);
  padding: 9px 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.zone-list-scroll {
  max-height: 152px;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.zone-inspector {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.blocks-panel {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.blocks-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.block-row {
  display: flex;
  gap: 6px;
  padding: 6px 7px;
  border-radius: 7px;
  border: 1px solid #e2e8f0;
  background: #fcfdff;
  transition: border-color 0.1s ease, background 0.1s ease;
}
.block-row.on { border-color: #0284c7; background: #f0f9ff; }
.block-row.is-picked { border-color: #7c3aed; background: #f5f3ff; }
.block-row.is-composed { border-left: 3px solid #7c3aed; }
.compose-bar {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 5px 7px;
  border-radius: 7px;
  background: #f5f3ff;
  border: 1px solid #c4b5fd;
}
.compose-sep-select {
  padding: 2px 4px;
  font-size: 11px;
  border-radius: 5px;
  border: 1px solid #c4b5fd;
  background: #fff;
  color: #4c1d95;
}
.compose-go-btn {
  margin-left: auto;
  padding: 3px 8px;
  border-radius: 5px;
  border: 0;
  background: #7c3aed;
  color: #fff;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.compose-go-btn:hover { background: #6d28d9; }
.preset-btn.is-dissolve { border-color: #c4b5fd; background: #f5f3ff; color: #6d28d9; }
.preset-btn.is-dissolve:hover { background: #ede9fe; }
.char-cut-toggle { border: 0; background: transparent; color: #64748b; font-size: 10px; cursor: pointer; padding: 0 2px; }
.char-cut-toggle:hover { color: #2563eb; text-decoration: underline; }
.char-split-bar {
  margin-top: 4px;
  padding: 4px 5px;
  border-radius: 6px;
  background: #f8fafc;
  border: 1px dashed #94a3b8;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 1px;
}
.char-tok { font-size: 11px; color: #1e293b; }
.char-cut { border: 0; background: transparent; color: #cbd5e1; font-size: 11px; font-weight: 700; padding: 0 2px; cursor: pointer; line-height: 1.1; }
.char-cut:hover { color: #d97706; background: #fef3c7; border-radius: 3px; }
.block-idx { font-size: 10.5px; font-family: ui-monospace, monospace; color: #64748b; padding-top: 1px; flex-shrink: 0; }
.zone-item { display: flex; align-items: center; gap: 5px; padding: 4px 6px; border-radius: 6px; cursor: pointer; border: 1px solid transparent; }
.zone-item:hover { background: #f8fafc; }
.zone-item.on { background: #eff6ff; border-color: #93c5fd; }
.zone-dot { width: 8px; height: 8px; border-radius: 999px; flex: none; }
.zone-count-pill { padding: 0 5px; border-radius: 999px; background: #f1f5f9; color: #475569; font-size: 10px; font-family: ui-monospace, monospace; }
.zone-order { border: 0; background: transparent; color: #94a3b8; cursor: pointer; padding: 0 2px; font-size: 10.5px; }
.zone-order:hover { color: #2563eb; }
.zone-del { border: 0; background: transparent; color: #94a3b8; cursor: pointer; padding: 0 3px; font-size: 11px; }
.zone-del:hover { color: #dc2626; }
.preset-btn { padding: 2px 7px; border-radius: 5px; border: 1px solid #cbd5e1; background: #f8fafc; color: #334155; font-size: 11px; cursor: pointer; }
.preset-btn:hover { background: #eff6ff; border-color: #93c5fd; color: #1d4ed8; }
.preset-btn.is-split { border-color: #f59e0b; background: #fffbeb; color: #b45309; font-weight: 600; }
.preset-btn.is-split:hover { background: #fef3c7; color: #92400e; }
.mode-btn { padding: 4px 3px; font-size: 11px; border-radius: 6px; border: 1px solid #cbd5e1; background: #fff; color: #334155; cursor: pointer; font-weight: 500; }
.anchor-chip { padding: 2px 6px; border-radius: 999px; border: 1px solid #cbd5e1; background: #f8fafc; font-size: 10.5px; color: #334155; cursor: pointer; }
.anchor-chip.on { border-color: #ef4444; background: #fef2f2; color: #b91c1c; }
.coord-cell { display: flex; flex-direction: column; gap: 2px; font-size: 10px; color: #64748b; }
.coord-cell input { width: 100%; padding: 3px 4px; border: 1px solid #cbd5e1; border-radius: 5px; font-size: 11px; font-family: ui-monospace, monospace; color: #0f172a; background: #fff; }
.zone-live-preview { padding: 7px 8px; border-radius: 8px; background: #f8fafc; border: 1px solid #e2e8f0; }
.preview-text-chip { display: inline-block; padding: 2px 6px; border-radius: 4px; background: #fff; border: 1px solid #cbd5e1; font-size: 10.5px; color: #1e293b; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
@media (max-width: 900px) {
  .zone-editor-body { grid-template-columns: 1fr; overflow: auto; }
}
</style>
