<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { OcrFrame, OcrRegion } from '../lib/ocr.ts';
import {
  detectLabelValueSplit,
  normalizeOcrRegionRules,
  type OcrInlineSplitRule,
  type OcrRegionZone,
  type OcrTokenRole,
  type OcrZoneDocKind,
} from '../lib/ocr-region-rules.ts';
import { appSettings, saveAppSettings } from '../lib/app-settings.ts';
import { flushLocalData } from '../lib/local-data.ts';
import { groupInteractiveRegions, keyFieldRegions, rotateRegion, type InteractiveRegion } from '../lib/recognition-regions.ts';
import { toast } from '../lib/toast.ts';

type PageFrame = OcrFrame & { page?: number };
type CropBox = { x: number; y: number; width: number; height: number };

const props = withDefaults(defineProps<{
  regions: OcrRegion[];
  frames?: PageFrame[];
  fields?: Record<string, unknown>;
  page?: number;
  rotation?: number;
  showTextBoxes?: boolean;
  showFrames?: boolean;
  cropMode?: boolean;
  docKind?: OcrZoneDocKind;
}>(), {
  frames: () => [],
  fields: undefined,
  page: 0,
  rotation: 0,
  showTextBoxes: true,
  showFrames: true,
  cropMode: false,
  docKind: 'all',
});

const emit = defineEmits<{
  copy: [text: string, region: OcrRegion];
  'crop-recognize': [crop: CropBox];
  'edit-zone': [zoneId?: string];
}>();

const rootEl = ref<HTMLDivElement | null>(null);
const menuEl = ref<HTMLDivElement | null>(null);
const copiedIndex = ref<number | null>(null);
const hoveredIndex = ref<number | null>(null);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;

const ROLE_LABEL: Record<OcrTokenRole, string> = {
  label: '标签',
  value: '数值',
  composed: '🔗 组合',
  text: '普通',
};

const pageRegions = computed(() =>
  groupInteractiveRegions(props.regions || [], props.page, appSettings.ocrRegionRules, props.docKind).map(r => ({
    raw: r as OcrRegion & InteractiveRegion,
    box: rotateRegion(r, props.rotation),
    low: Boolean(r.lowConfidence || (r.score != null && r.score < 0.85)),
    scorePct: r.score != null ? Math.round(r.score * 100) : null,
    sourceCount: r.sourceCount ?? 1,
    zoneName: r.zoneName,
    tokenRole: r.tokenRole,
    composeId: r.composeId,
  }))
);

const hoveredItem = computed(() =>
  hoveredIndex.value != null ? pageRegions.value[hoveredIndex.value] ?? null : null
);

const pageFrames = computed(() =>
  (props.frames || [])
    .filter(f => (f.page ?? 0) === props.page)
    .map(f => ({
      raw: f,
      box: rotateRegion(f, props.rotation),
      label: f.kind === 'table' ? '表格' : f.kind === 'document' ? '单据框' : '图框',
    }))
);

const fieldBoxes = computed(() =>
  props.fields ? keyFieldRegions(props.fields, props.regions || [], props.page, props.rotation) : []
);

function handleCopyBox(index: number, region: OcrRegion) {
  boxMenu.value = null;
  const text = region.text.trim();
  if (!text) return;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => {});
  }
  copiedIndex.value = index;
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => { copiedIndex.value = null; }, 900);
  emit('copy', text, region);
}

// Right-click context menu for direct splitting / zone editing
const boxMenu = ref<{
  idx: number;
  xPct: number;
  yPct: number;
  item: {
    raw: OcrRegion & InteractiveRegion;
    sourceCount: number;
    zoneName?: string;
  };
} | null>(null);

function openBoxMenu(
  event: MouseEvent,
  item: { raw: OcrRegion & InteractiveRegion; sourceCount: number; zoneName?: string },
  idx: number
) {
  const rect = rootEl.value?.getBoundingClientRect();
  let xPct = 10;
  let yPct = 14;
  if (rect && rect.width > 0 && rect.height > 0) {
    xPct = Math.max(4, Math.min(62, ((event.clientX - rect.left) / rect.width) * 100));
    yPct = Math.max(8, Math.min(70, ((event.clientY - rect.top) / rect.height) * 100));
  }
  boxMenu.value = { idx, xPct, yPct, item };
}

function splitBoxNow() {
  const m = boxMenu.value;
  if (!m) return;
  const raw = m.item.raw;
  const pad = 0.006;
  const x = Math.max(0, raw.x - pad);
  const y = Math.max(0, raw.y - pad);
  const width = Math.min(1 - x, Math.max(0.03, raw.width + pad * 2));
  const height = Math.min(1 - y, Math.max(0.025, raw.height + pad * 2));
  const anchor = raw.text.trim().slice(0, 4);
  const newZone: OcrRegionZone = {
    id: 'zone-split-' + Date.now().toString(36),
    name: anchor ? `独立：${anchor}` : '局部独立区',
    x,
    y,
    width,
    height,
    mode: 'split_cells',
    docKind: props.docKind,
    ...(anchor ? { anchorText: anchor, anchorRef: { x: raw.x + raw.width / 2, y: raw.y + raw.height / 2 } } : {}),
    enabled: true,
  };
  const current = normalizeOcrRegionRules(appSettings.ocrRegionRules);
  appSettings.ocrRegionRules = normalizeOcrRegionRules({
    ...current,
    zones: [newZone, ...current.zones],
  });
  saveAppSettings();
  void flushLocalData().catch(() => {});
  boxMenu.value = null;
  hoveredIndex.value = null;
  toast('已拆开此区域并立即生效');
}

function splitLabelValueNow() {
  const m = boxMenu.value;
  if (!m) return;
  const raw = m.item.raw;
  const detected = detectLabelValueSplit(raw.text);
  if (!detected) return;
  const rule: OcrInlineSplitRule = {
    id: 'split-' + Date.now().toString(36),
    matchPrefix: detected.left,
    splitAt: detected.splitAt,
    anchorRef: { x: raw.x + raw.width / 2, y: raw.y + raw.height / 2 },
    docKind: props.docKind,
    enabled: true,
  };
  const current = normalizeOcrRegionRules(appSettings.ocrRegionRules);
  appSettings.ocrRegionRules = normalizeOcrRegionRules({
    ...current,
    inlineSplits: [...(current.inlineSplits || []), rule],
  });
  saveAppSettings();
  void flushLocalData().catch(() => {});
  boxMenu.value = null;
  hoveredIndex.value = null;
  toast(`已拆开为「${detected.left}」与「${detected.right}」`);
}

function dissolveComposeNow() {
  const composeId = boxMenu.value?.item.raw.composeId;
  if (!composeId) return;
  const current = normalizeOcrRegionRules(appSettings.ocrRegionRules);
  appSettings.ocrRegionRules = normalizeOcrRegionRules({
    ...current,
    composeRules: (current.composeRules || []).filter(c => c.id !== composeId),
  });
  saveAppSettings();
  void flushLocalData().catch(() => {});
  boxMenu.value = null;
  hoveredIndex.value = null;
  toast('已解散该自定义组合');
}

function openZoneInEditor() {
  const zoneId = boxMenu.value?.item.raw.zoneId;
  boxMenu.value = null;
  emit('edit-zone', zoneId);
}

function onGlobalMouseDown(event: MouseEvent) {
  if (boxMenu.value && menuEl.value && !menuEl.value.contains(event.target as Node)) {
    boxMenu.value = null;
  }
}

function onGlobalKeyDown(event: KeyboardEvent) {
  if (event.key === 'Escape' && boxMenu.value) boxMenu.value = null;
}

onMounted(() => {
  document.addEventListener('mousedown', onGlobalMouseDown);
  window.addEventListener('keydown', onGlobalKeyDown);
});

// Drag-crop selection state (normalized to rotated screen space, then inverse-rotated on commit)
const dragStart = ref<{ x: number; y: number } | null>(null);
const dragCurrent = ref<{ x: number; y: number } | null>(null);
const activePointerId = ref<number | null>(null);

const draftCrop = computed<CropBox | null>(() => {
  if (!dragStart.value || !dragCurrent.value) return null;
  const x = Math.min(dragStart.value.x, dragCurrent.value.x);
  const y = Math.min(dragStart.value.y, dragCurrent.value.y);
  const width = Math.abs(dragCurrent.value.x - dragStart.value.x);
  const height = Math.abs(dragCurrent.value.y - dragStart.value.y);
  return { x, y, width, height };
});

function relativePoint(event: PointerEvent) {
  const rect = rootEl.value?.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
  const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
  const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
  return { x, y };
}

function onCropPointerDown(event: PointerEvent) {
  if (!props.cropMode || event.button !== 0) return;
  event.stopPropagation();
  event.preventDefault();
  const pt = relativePoint(event);
  dragStart.value = pt;
  dragCurrent.value = pt;
  activePointerId.value = event.pointerId;
  try { (event.currentTarget as HTMLElement)?.setPointerCapture?.(event.pointerId); } catch { /* jsdom fallback */ }
}

function onCropPointerMove(event: PointerEvent) {
  if (!props.cropMode || activePointerId.value !== event.pointerId || !dragStart.value) return;
  event.stopPropagation();
  dragCurrent.value = relativePoint(event);
}

function onCropPointerUp(event: PointerEvent) {
  if (!props.cropMode || activePointerId.value !== event.pointerId) return;
  event.stopPropagation();
  dragCurrent.value = relativePoint(event);
  const box = draftCrop.value;
  dragStart.value = null;
  dragCurrent.value = null;
  activePointerId.value = null;
  try { (event.currentTarget as HTMLElement)?.releasePointerCapture?.(event.pointerId); } catch { /* jsdom fallback */ }
  if (!box || box.width < 0.015 || box.height < 0.015) return;
  const invRot = (360 - (((props.rotation || 0) % 360) + 360) % 360) % 360;
  emit('crop-recognize', rotateRegion(box, invRot));
}

onBeforeUnmount(() => {
  clearTimeout(copiedTimer);
  document.removeEventListener('mousedown', onGlobalMouseDown);
  window.removeEventListener('keydown', onGlobalKeyDown);
});
</script>

<template>
  <div
    ref="rootEl"
    class="ocr-interactive-overlay"
    :class="{ 'is-crop-mode': cropMode }"
    @pointerdown="onCropPointerDown"
    @pointermove="onCropPointerMove"
    @pointerup="onCropPointerUp"
    @pointercancel="onCropPointerUp"
  >
    <svg
      class="ocr-svg"
      viewBox="0 0 1000 1000"
      preserveAspectRatio="none"
      role="img"
      :aria-label="`已叠加 ${pageFrames.length} 个图框与 ${pageRegions.length} 个文字框`"
    >
      <!-- 1. Detected Table / Document Frames -->
      <g v-if="showFrames" class="ocr-frames-layer">
        <g v-for="(frame, idx) in pageFrames" :key="'f-' + idx">
          <rect
            class="ocr-frame-rect"
            :class="'is-frame-' + frame.raw.kind"
            :x="frame.box.x * 1000"
            :y="frame.box.y * 1000"
            :width="frame.box.width * 1000"
            :height="frame.box.height * 1000"
            vector-effect="non-scaling-stroke"
          />
        </g>
      </g>

      <!-- 2. Key-field highlights (compatible with RecognitionOverlay) -->
      <g v-if="fieldBoxes.length" class="ocr-fields-layer">
        <rect
          v-for="(box, idx) in fieldBoxes"
          :key="'k-' + idx"
          class="ocr-field-rect"
          :x="box.x * 1000"
          :y="box.y * 1000"
          :width="box.width * 1000"
          :height="box.height * 1000"
          vector-effect="non-scaling-stroke"
        >
          <title>{{ box.label }}：{{ box.value }}&#10;识别文本：{{ box.text }}</title>
        </rect>
      </g>

      <!-- 3. Atomic Click-to-Copy OCR Text Boxes -->
      <g v-if="showTextBoxes && !cropMode" class="ocr-texts-layer">
        <rect
          v-for="(item, idx) in pageRegions"
          :key="'r-' + idx"
          class="ocr-text-rect"
          :class="[
            { 'is-low': item.low, 'is-copied': copiedIndex === idx },
            item.tokenRole ? `is-role-${item.tokenRole}` : '',
          ]"
          :x="item.box.x * 1000"
          :y="item.box.y * 1000"
          :width="item.box.width * 1000"
          :height="item.box.height * 1000"
          vector-effect="non-scaling-stroke"
          @pointerenter="hoveredIndex = idx"
          @pointerleave="hoveredIndex = null"
          @pointerdown.stop
          @click.stop="handleCopyBox(idx, item.raw)"
          @contextmenu.prevent.stop="openBoxMenu($event, item, idx)"
        >
          <title>{{ item.raw.text }}{{ item.scorePct !== null ? `\n置信度：${item.scorePct}%` : '' }}&#10;点击复制文字</title>
        </rect>
      </g>

      <!-- 4. Active Drag-Crop Selection Box -->
      <rect
        v-if="cropMode && draftCrop"
        class="ocr-crop-rect"
        :x="draftCrop.x * 1000"
        :y="draftCrop.y * 1000"
        :width="draftCrop.width * 1000"
        :height="draftCrop.height * 1000"
        vector-effect="non-scaling-stroke"
      />
    </svg>

    <!-- Corner badges for detected table / document frames -->
    <template v-if="showFrames">
      <span
        v-for="(frame, idx) in pageFrames"
        :key="'fl-' + idx"
        class="ocr-frame-badge"
        :style="{ left: (frame.box.x * 100) + '%', top: (frame.box.y * 100) + '%' }"
      >
        {{ frame.label }}
      </span>
    </template>

    <!-- Crisp hover inspection bar (instant feedback without sluggish native title delay) -->
    <div v-if="showTextBoxes && !cropMode && hoveredItem" class="ocr-hover-pill" role="status">
      <span v-if="hoveredItem.tokenRole" class="ocr-pill-tag" :class="`is-role-${hoveredItem.tokenRole}`">
        {{ ROLE_LABEL[hoveredItem.tokenRole] }}
      </span>
      <span v-if="hoveredItem.zoneName" class="ocr-pill-tag is-zone">{{ hoveredItem.zoneName }}</span>
      <span v-if="hoveredItem.sourceCount > 1" class="ocr-pill-tag is-merged">合并 {{ hoveredItem.sourceCount }} 碎片</span>
      <span v-if="hoveredItem.scorePct !== null" class="ocr-pill-tag" :class="hoveredItem.low ? 'is-low' : 'is-ok'">
        {{ hoveredItem.scorePct }}%
      </span>
      <span class="ocr-pill-text">{{ hoveredItem.raw.text }}</span>
      <span class="ocr-pill-hint">点击复制 · 右键拆分/调区</span>
    </div>

    <!-- Right-click quick context menu for instant split or zone editing -->
    <div
      v-if="showTextBoxes && !cropMode && boxMenu"
      ref="menuEl"
      class="ocr-box-menu"
      role="menu"
      :style="{ left: boxMenu.xPct + '%', top: boxMenu.yPct + '%' }"
      @pointerdown.stop
      @click.stop
    >
      <div class="ocr-box-menu-head">
        <span class="ocr-box-menu-title">{{ boxMenu.item.raw.text }}</span>
        <span class="ocr-box-menu-sub">
          {{ boxMenu.item.zoneName || '默认规则' }} · {{ boxMenu.item.sourceCount > 1 ? `合并 ${boxMenu.item.sourceCount} 碎片` : '独立块' }}
        </span>
      </div>
      <button
        v-if="boxMenu.item.raw.composeId"
        type="button"
        class="ocr-box-menu-btn is-split"
        role="menuitem"
        @click="dissolveComposeNow"
      >
        解散此自定义组合
      </button>
      <button
        v-else-if="boxMenu.item.sourceCount > 1"
        type="button"
        class="ocr-box-menu-btn is-split"
        role="menuitem"
        @click="splitBoxNow"
      >
        ✂ 拆开此块（设为独立）
      </button>
      <button
        v-else-if="detectLabelValueSplit(boxMenu.item.raw.text)"
        type="button"
        class="ocr-box-menu-btn is-split"
        role="menuitem"
        @click="splitLabelValueNow"
      >
        ✂ 拆开标签与数值
      </button>
      <button type="button" class="ocr-box-menu-btn" role="menuitem" @click="openZoneInEditor">
        ⚙ 在工作台调整此区域…
      </button>
      <button type="button" class="ocr-box-menu-btn" role="menuitem" @click="handleCopyBox(boxMenu.idx, boxMenu.item.raw)">
        📋 复制文字
      </button>
    </div>
  </div>
</template>

<style scoped>
.ocr-interactive-overlay {
  position: absolute;
  inset: 0;
  z-index: 2;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.ocr-interactive-overlay.is-crop-mode {
  pointer-events: auto;
  cursor: crosshair;
  touch-action: none;
}
.ocr-svg {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.ocr-frame-rect {
  fill: rgba(5, 150, 105, 0.04);
  stroke: #059669;
  stroke-width: 1.8px;
  stroke-dasharray: 6 4;
  pointer-events: none;
}
.ocr-frame-badge {
  position: absolute;
  transform: translateY(-100%);
  padding: 1px 5px;
  border-radius: 3px;
  background: rgba(5, 150, 105, 0.88);
  color: #fff;
  font-size: 10px;
  line-height: 1.3;
  font-weight: 600;
  pointer-events: none;
  white-space: nowrap;
}
.ocr-field-rect {
  fill: rgba(37, 99, 235, 0.08);
  stroke: #2563eb;
  stroke-width: 1.5px;
  pointer-events: none;
}
.ocr-text-rect {
  fill: rgba(2, 132, 199, 0.04);
  stroke: rgba(2, 132, 199, 0.48);
  stroke-width: 1.2px;
  pointer-events: auto;
  cursor: pointer;
  transition: fill 0.12s ease, stroke 0.12s ease;
}
.ocr-text-rect:hover {
  fill: rgba(2, 132, 199, 0.18);
  stroke: #0284c7;
  stroke-width: 1.8px;
}
.ocr-text-rect.is-role-label {
  fill: rgba(100, 116, 139, 0.06);
  stroke: rgba(100, 116, 139, 0.55);
  stroke-dasharray: 3 2;
}
.ocr-text-rect.is-role-value {
  fill: rgba(5, 150, 105, 0.08);
  stroke: rgba(5, 150, 105, 0.65);
}
.ocr-text-rect.is-role-composed {
  fill: rgba(124, 58, 237, 0.11);
  stroke: #7c3aed;
  stroke-width: 1.6px;
}
.ocr-text-rect.is-low {
  fill: rgba(245, 158, 11, 0.18);
  stroke: #d97706;
  stroke-width: 2px;
}
.ocr-text-rect.is-low:hover {
  fill: rgba(245, 158, 11, 0.32);
  stroke: #b45309;
}
.ocr-text-rect.is-copied {
  fill: rgba(16, 185, 129, 0.28);
  stroke: #059669;
  stroke-width: 2px;
}
.ocr-crop-rect {
  fill: rgba(79, 70, 229, 0.16);
  stroke: #4f46e5;
  stroke-width: 2px;
  stroke-dasharray: 5 3;
  pointer-events: none;
}
.ocr-hover-pill {
  position: absolute;
  left: 8px;
  right: 8px;
  top: 8px;
  z-index: 5;
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border-radius: 7px;
  background: rgba(15, 23, 42, 0.88);
  color: #f8fafc;
  font-size: 11.5px;
  line-height: 1.35;
  pointer-events: none;
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.28);
  backdrop-filter: blur(4px);
}
.ocr-pill-tag {
  padding: 0 5px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
  flex-shrink: 0;
}
.ocr-pill-tag.is-zone { background: rgba(139, 92, 246, 0.32); color: #ddd6fe; }
.ocr-pill-tag.is-role-label { background: rgba(148, 163, 184, 0.28); color: #e2e8f0; }
.ocr-pill-tag.is-role-value { background: rgba(16, 185, 129, 0.3); color: #a7f3d0; }
.ocr-pill-tag.is-role-composed { background: rgba(124, 58, 237, 0.4); color: #e9d5ff; }
.ocr-pill-tag.is-merged { background: rgba(59, 130, 246, 0.32); color: #bfdbfe; }
.ocr-pill-tag.is-ok { background: rgba(16, 185, 129, 0.28); color: #a7f3d0; font-family: ui-monospace, monospace; }
.ocr-pill-tag.is-low { background: rgba(245, 158, 11, 0.35); color: #fde68a; font-family: ui-monospace, monospace; }
.ocr-pill-text {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ocr-pill-hint {
  font-size: 10px;
  color: #94a3b8;
  white-space: nowrap;
  flex-shrink: 0;
}
.ocr-box-menu {
  position: absolute;
  z-index: 8;
  width: 210px;
  padding: 6px;
  border-radius: 9px;
  background: rgba(15, 23, 42, 0.96);
  color: #f8fafc;
  border: 1px solid rgba(148, 163, 184, 0.28);
  box-shadow: 0 12px 28px rgba(15, 23, 42, 0.42);
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.ocr-box-menu-head {
  padding: 2px 5px 5px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.2);
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.ocr-box-menu-title {
  font-size: 11px;
  font-weight: 600;
  color: #f1f5f9;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ocr-box-menu-sub {
  font-size: 10px;
  color: #94a3b8;
}
.ocr-box-menu-btn {
  width: 100%;
  text-align: left;
  border: 0;
  background: transparent;
  color: #e2e8f0;
  font-size: 11.5px;
  padding: 5px 6px;
  border-radius: 6px;
  cursor: pointer;
}
.ocr-box-menu-btn:hover {
  background: rgba(51, 65, 85, 0.85);
}
.ocr-box-menu-btn.is-split {
  color: #fde68a;
  font-weight: 600;
}
.ocr-box-menu-btn.is-split:hover {
  background: rgba(217, 119, 6, 0.28);
}
</style>
