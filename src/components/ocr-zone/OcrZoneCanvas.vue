<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import {
  VIRTUAL_DELIVERY_REGIONS,
  VIRTUAL_INVOICE_REGIONS,
  type BatchVirtualSampleRegion,
  type OcrRegionZone,
} from '../../lib/ocr-region-rules.ts';
import type { InteractiveRegion } from '../../lib/recognition-regions.ts';
import {
  MODE_META,
  ROLE_META,
  type CanvasSource,
  type DragKind,
  type ResolvedPreviewZone,
} from './zone-workbench-types.ts';

const props = defineProps<{
  canvasSource: CanvasSource;
  drawMode: boolean;
  canvasWidthPx: number;
  showRawLayer: boolean;
  showGroupedLayer: boolean;
  showZoneLayer: boolean;
  showAnchorLayer: boolean;
  currentRealSample: { imageSrc: string | null; regions: InteractiveRegion[]; title: string };
  batchVirtualRegions: BatchVirtualSampleRegion[];
  validBatchSamplesCount: number;
  activeSampleRegions: InteractiveRegion[];
  liveGroupedRegions: InteractiveRegion[];
  resolvedPreviewZones: ResolvedPreviewZone[];
  selectedId: string | null;
  hoveredZoneId: string | null;
  hoveredBlockIdx: number | null;
  selectedBlockIndices: number[];
}>();

const emit = defineEmits<{
  'select-zone': [id: string];
  'hover-zone': [id: string | null];
  'hover-block': [idx: number | null];
  'toggle-block-select': [idx: number];
  'update-zone-rect': [payload: { id: string; x: number; y: number; width: number; height: number }];
  'finish-draw-box': [box: { x: number; y: number; width: number; height: number }];
}>();

const canvasEl = shallowRef<HTMLDivElement | null>(null);
const dragState = ref<{
  kind: DragKind;
  zoneId?: string;
  pointerId: number;
  startX: number;
  startY: number;
  orig: { x: number; y: number; width: number; height: number };
} | null>(null);
const draftDrawBox = ref<{ x: number; y: number; width: number; height: number } | null>(null);

const hoveredBlock = computed(() =>
  props.hoveredBlockIdx != null ? props.liveGroupedRegions[props.hoveredBlockIdx] ?? null : null
);

const RESIZE_HANDLES: Exclude<DragKind, 'move' | 'draw'>[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

function canvasPoint(event: PointerEvent) {
  const rect = canvasEl.value?.getBoundingClientRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
  return {
    x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
    y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
  };
}

function startZoneDrag(event: PointerEvent, zone: OcrRegionZone, kind: Exclude<DragKind, 'draw'>) {
  if (event.button !== 0 || props.drawMode) return;
  event.stopPropagation();
  event.preventDefault();
  emit('select-zone', zone.id);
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
  if (!props.drawMode || event.button !== 0) return;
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
  if (!st.zoneId) return;
  const dx = pt.x - st.startX;
  const dy = pt.y - st.startY;
  const minSize = 0.025;
  let { x, y, width, height } = st.orig;
  if (st.kind === 'move') {
    x = Math.max(0, Math.min(1 - width, st.orig.x + dx));
    y = Math.max(0, Math.min(1 - height, st.orig.y + dy));
  } else {
    if (st.kind.includes('e')) {
      width = Math.max(minSize, Math.min(1 - st.orig.x, st.orig.width + dx));
    } else if (st.kind.includes('w')) {
      const newX = Math.max(0, Math.min(st.orig.x + st.orig.width - minSize, st.orig.x + dx));
      width = st.orig.x + st.orig.width - newX;
      x = newX;
    }
    if (st.kind.includes('s')) {
      height = Math.max(minSize, Math.min(1 - st.orig.y, st.orig.height + dy));
    } else if (st.kind.includes('n')) {
      const newY = Math.max(0, Math.min(st.orig.y + st.orig.height - minSize, st.orig.y + dy));
      height = st.orig.y + st.orig.height - newY;
      y = newY;
    }
  }
  emit('update-zone-rect', { id: st.zoneId, x, y, width, height });
}

function onCanvasPointerUp(event: PointerEvent) {
  const st = dragState.value;
  if (!st || st.pointerId !== event.pointerId) return;
  try { canvasEl.value?.releasePointerCapture?.(event.pointerId); } catch { /* jsdom */ }
  if (st.kind === 'draw' && draftDrawBox.value) {
    const box = draftDrawBox.value;
    draftDrawBox.value = null;
    emit('finish-draw-box', box);
  }
  dragState.value = null;
}
</script>

<template>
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
              v-if="r.coveragePct != null && validBatchSamplesCount > 1"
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
            <line v-for="lx in [230, 358, 435, 528, 635, 732, 855]" :key="lx" :x1="lx" y1="252" :x2="lx" y2="424" />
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
          <line v-for="ly in [324, 396, 468, 540]" :key="'hy-' + ly" x1="34" :y1="ly" x2="766" :y2="ly" stroke="#cbd5e1" stroke-width="1" />
          <line v-for="lx in [210, 338, 425, 520, 625]" :key="'vx-' + lx" :x1="lx" y1="192" :x2="lx" y2="622" stroke="#cbd5e1" stroke-width="1" />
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
            @pointerenter="emit('hover-block', idx)"
            @pointerleave="emit('hover-block', null)"
            @click.stop="emit('toggle-block-select', idx)"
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
            @pointerenter="emit('hover-zone', zone.id)"
            @pointerleave="emit('hover-zone', null)"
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
              <span
                v-for="dir in RESIZE_HANDLES"
                :key="dir"
                class="zone-handle"
                :class="dir"
                @pointerdown="startZoneDrag($event, zone, dir)"
              />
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
</template>

<style scoped>
.zone-canvas-col { display: flex; flex-direction: column; min-height: 0; gap: 6px; }
.zone-canvas-wrap {
  min-height: 0; flex: 1; overflow: auto; padding: 14px; border-radius: 10px;
  border: 1px solid var(--bd, #e2e8f0);
  background: #eef1f5 radial-gradient(#d8dee6 1px, transparent 1px) 0 0 / 14px 14px;
  display: flex; align-items: flex-start; justify-content: center;
}
.zone-canvas {
  position: relative; flex: none; background: #fff;
  box-shadow: 0 8px 24px -8px #0f172a30; user-select: none; touch-action: none;
}
.zone-canvas.is-draw { cursor: crosshair; }
.virtual-doc-svg { display: block; width: 100%; height: auto; pointer-events: none; }
.zone-preview-svg { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.zone-preview-svg.pointer-interactive .live-group-rect { pointer-events: auto; cursor: pointer; }
.raw-frag-rect { fill: none; stroke: rgba(100, 116, 139, 0.32); stroke-width: 0.9px; stroke-dasharray: 2 2; }
.live-group-rect {
  fill: rgba(14, 165, 233, 0.06); stroke: rgba(14, 165, 233, 0.58); stroke-width: 1.2px;
  stroke-dasharray: 4 2; transition: fill 0.1s ease, stroke 0.1s ease;
}
.live-group-rect.is-merged { fill: rgba(37, 99, 235, 0.09); stroke: rgba(37, 99, 235, 0.65); stroke-dasharray: none; }
.live-group-rect.is-role-label { fill: rgba(100, 116, 139, 0.08); stroke: #64748b; stroke-dasharray: 3 2; }
.live-group-rect.is-role-value { fill: rgba(5, 150, 105, 0.12); stroke: #059669; stroke-dasharray: none; }
.live-group-rect.is-role-composed { fill: rgba(124, 58, 237, 0.15); stroke: #7c3aed; stroke-width: 1.8px; stroke-dasharray: none; }
.live-group-rect.is-picked { fill: rgba(124, 58, 237, 0.24); stroke: #6d28d9; stroke-width: 2.3px; stroke-dasharray: none; }
.live-group-rect.is-hot { fill: rgba(14, 165, 233, 0.28); stroke: #0284c7; stroke-width: 2.2px; stroke-dasharray: none; }
.snapped-ghost-rect { fill: none; stroke-width: 1.5px; stroke-dasharray: 5 3; opacity: 0.78; }
.anchor-shift-line { stroke: #ef4444; stroke-width: 1.4px; stroke-dasharray: 3 2; }
.zone-box { position: absolute; z-index: 4; border: 1.8px solid #2563eb; border-radius: 3px; cursor: move; box-sizing: border-box; }
.zone-box.is-selected { z-index: 6; border-width: 2px; box-shadow: 0 0 0 2px #ffffffdd, 0 4px 14px #0f172a33; }
.zone-box.is-disabled { opacity: 0.3; border-style: dashed; }
.zone-tag {
  position: absolute; left: 2px; top: 2px; padding: 0 5px; border-radius: 3px;
  color: #fff; font-size: 9.5px; font-weight: 600; line-height: 1.45;
  white-space: nowrap; pointer-events: none; opacity: 0.88;
}
.zone-tag.is-expanded { left: -1px; top: -18px; padding: 1px 6px; border-radius: 4px 4px 0 0; font-size: 10.5px; opacity: 1; }
.zone-anchor-dot {
  position: absolute; width: 8px; height: 8px; border-radius: 999px; background: #ef4444;
  border: 2px solid #fff; transform: translate(-50%, -50%); box-shadow: 0 0 0 1px #ef4444; pointer-events: none;
}
.zone-handle { position: absolute; width: 9px; height: 9px; border-radius: 999px; background: #fff; border: 2px solid #1e293b; z-index: 7; }
.zone-handle.nw { left: -5px; top: -5px; cursor: nwse-resize; }
.zone-handle.n  { left: 50%; top: -5px; transform: translateX(-50%); cursor: ns-resize; }
.zone-handle.ne { right: -5px; top: -5px; cursor: nesw-resize; }
.zone-handle.e  { right: -5px; top: 50%; transform: translateY(-50%); cursor: ew-resize; }
.zone-handle.se { right: -5px; bottom: -5px; cursor: nwse-resize; }
.zone-handle.s  { left: 50%; bottom: -5px; transform: translateX(-50%); cursor: ns-resize; }
.zone-handle.sw { left: -5px; bottom: -5px; cursor: nesw-resize; }
.zone-handle.w  { left: -5px; top: 50%; transform: translateY(-50%); cursor: ew-resize; }
.zone-draft { position: absolute; z-index: 8; border: 2px dashed #4f46e5; background: rgba(79, 70, 229, 0.14); pointer-events: none; }
.canvas-status-bar {
  display: flex; align-items: center; gap: 6px; padding: 6px 10px; border-radius: 8px;
  border: 1px solid var(--bd, #e2e8f0); background: var(--panel, #fff); font-size: 11.5px; min-height: 30px;
}
.status-pill { padding: 1px 6px; border-radius: 999px; font-size: 10px; font-weight: 600; white-space: nowrap; }
</style>
