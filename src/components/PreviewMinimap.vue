<script setup lang="ts">
import { useEventListener, useResizeObserver } from '@vueuse/core';
import { computed, onActivated, onBeforeUnmount, onDeactivated, ref, watch } from 'vue';
import { centerPreviewAt, visiblePreviewRegion } from '../lib/preview-navigation.ts';

const props = defineProps<{viewport: HTMLElement | null, page: Element | null, src?: string | null, enabled?: boolean}>();
const map = ref<HTMLButtonElement | null>(null);
const region = ref<ReturnType<typeof visiblePreviewRegion>>(null);
const active = ref(true);
const observedViewport = computed(() => active.value && props.enabled ? props.viewport : null);
const observedPage = computed(() => {
  const page = props.page;
  return active.value && props.enabled && page && (page instanceof HTMLElement || page instanceof SVGElement) ? page : null;
});
let animation: number | null = null, pointerId: number | null = null;

function measure() {
  animation = null;
  if (!props.viewport || !props.page) { region.value = null; return; }
  const rect = props.viewport.getBoundingClientRect();
  region.value = visiblePreviewRegion({ left: rect.left + props.viewport.clientLeft, top: rect.top + props.viewport.clientTop, width: props.viewport.clientWidth, height: props.viewport.clientHeight }, props.page.getBoundingClientRect());
}
function schedule() {
  if (!observedViewport.value || !observedPage.value) return;
  if (animation == null) animation = requestAnimationFrame(measure);
}
function disconnect() {
  if (animation != null) cancelAnimationFrame(animation);
  animation = null;
  cancelDrag();
}
useResizeObserver(() => [observedViewport.value, observedPage.value], schedule);
useEventListener(observedViewport, 'scroll', schedule, { passive: true });
watch([observedViewport, observedPage, () => props.src], ([frame, page]) => {
  disconnect();
  if (frame && page) schedule();
  else region.value = null;
}, { flush: 'post', immediate: true });
onActivated(() => { active.value = true; });
onDeactivated(() => { active.value = false; disconnect(); });

function navigate(event: PointerEvent) {
  const rect = map.value?.getBoundingClientRect();
  if (!rect?.width || !rect?.height) return;
  centerPreviewAt(props.viewport, props.page, { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height });
  schedule();
}
function down(event: PointerEvent) {
  if (event.button !== 0 || pointerId !== null) return;
  event.preventDefault();
  pointerId = event.pointerId;
  map.value?.setPointerCapture(pointerId);
  navigate(event);
}
function move(event: PointerEvent) { if (event.pointerId === pointerId) navigate(event); }
function cancelDrag() {
  const id = pointerId;
  pointerId = null;
  if (id != null && map.value?.hasPointerCapture(id)) map.value.releasePointerCapture(id);
}
function up(event: PointerEvent) { if (event.pointerId === pointerId) cancelDrag(); }
function keydown(event: KeyboardEvent) {
  const viewport = props.viewport;
  if (!viewport) return;
  const directions: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const delta = directions[event.key];
  if (delta) {
    event.preventDefault();
    viewport.scrollLeft += delta[0] * viewport.clientWidth * .3;
    viewport.scrollTop += delta[1] * viewport.clientHeight * .3;
    schedule();
  }
}
function keyboardClick(event: MouseEvent) {
  if (event.detail === 0) { centerPreviewAt(props.viewport, props.page, { x: .5, y: .5 }); schedule(); }
}
onBeforeUnmount(() => { active.value = false; disconnect(); });
</script>

<template>
  <aside v-if="enabled && src && region" class="preview-minimap" aria-label="票面鸟瞰图">
    <span class="minimap-heading">鸟瞰 <small>当前区域</small></span>
    <button ref="map" type="button" class="minimap-map" aria-label="鸟瞰定位：点击或拖动查看区域，方向键平移" @pointerdown.stop="down" @pointermove.stop="move" @pointerup.stop="up" @pointercancel="up" @lostpointercapture="up" @keydown="keydown" @click="keyboardClick">
      <img :src="src" alt="整张票面缩略图" draggable="false" @dragstart.prevent @load="schedule" />
      <svg class="minimap-frame" viewBox="0 0 1 1" preserveAspectRatio="none"><rect :x="region.x" :y="region.y" :width="region.width" :height="region.height" vector-effect="non-scaling-stroke"/></svg>
    </button>
  </aside>
</template>

<style scoped>
.preview-minimap { grid-area:1/1;place-self:end;margin:8px 10px 54px; z-index: 3; padding: 5px; max-width: 126px; border: 1px solid #cbd5e1; border-radius: 7px; background: #fffffff2; box-shadow: 0 2px 10px #0f172a24; }
.minimap-heading { display: flex; justify-content: space-between; gap: 6px; margin-bottom: 3px; font-size: 10.5px; color: #334155; white-space: nowrap; }
.minimap-heading small { color: #2563eb; font-size: 10px; }
.minimap-map { position: relative; display: inline-block; line-height: 0; margin: 0 auto; padding: 0; border: 0; background: white; cursor: crosshair; touch-action: none; }
.minimap-map img { display: block; max-width: 112px; max-height: 76px; width: auto; height: auto; user-select: none; -webkit-user-drag: none; }
.minimap-frame { position: absolute; inset: 0; width: 100%; height: 100%; fill: #2563eb1a; stroke: #2563eb; stroke-width: 2px; pointer-events: none; }
.minimap-map:focus-visible { outline: 2px solid #2563eb; outline-offset: 3px; }
</style>
