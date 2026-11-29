<script setup lang="ts">
import { Button } from '@vuetify/v0'
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { ButtonHTMLAttributes, VNode } from 'vue'
import { createPreviewPan } from '../../lib/preview-pan.ts'
import { centerPreviewAt, previewCenter } from '../../lib/preview-navigation.ts'
import PreviewMinimap from '../PreviewMinimap.vue'

const props = withDefaults(defineProps<{
  ready: boolean, label: string, minZoom?: number, maxZoom?: number, resetKey?: string | number,
  resetZoomKey?: string | number, minimapSrc?: string | null, canvasClass?: string, pageClass?: string
}>(), { minZoom: 100, maxZoom: 400 })
const zoom = defineModel<number>('zoom', { default: 100 })
defineSlots<{
  toolbar?(controls: { zoom: number, changeZoom(delta: number): void, resetZoom(): void }): VNode[]
  default(props: { zoom: number }): VNode[]
  empty?(): VNode[]
  footer?(): VNode[]
}>()
const viewport = ref<HTMLElement | null>(null)
const page = ref<HTMLElement | null>(null)
const dragging = ref(false)
const pan = createPreviewPan(() => viewport.value, value => { dragging.value = value })
let positionGeneration = 0
function changeZoom(delta: number) {
  if (props.ready) zoom.value = Math.max(props.minZoom, Math.min(props.maxZoom, zoom.value + delta))
}
async function resetPosition() {
  const generation = ++positionGeneration
  pan.cancel()
  await nextTick()
  if (generation === positionGeneration) viewport.value?.scrollTo(0, 0)
}
async function resetZoom() {
  zoom.value = Math.max(props.minZoom, Math.min(props.maxZoom, 100))
  await resetPosition()
}
function buttonAttrs(label: string, onClick: () => void) {
  return { type: 'button', 'aria-label': label, onClick } satisfies ButtonHTMLAttributes
}
function wheel(event: WheelEvent) {
  if (!props.ready || !event.deltaY || !(event.ctrlKey || event.metaKey)) return
  event.preventDefault()
  changeZoom(event.deltaY < 0 ? 25 : -25)
}
watch(zoom, async () => {
  const frame = viewport.value, currentPage = page.value, generation = positionGeneration
  if (!frame || !currentPage) return
  const point = previewCenter(frame.getBoundingClientRect(), currentPage.getBoundingClientRect())
  await nextTick()
  if (generation === positionGeneration && frame === viewport.value && currentPage === page.value) centerPreviewAt(frame, currentPage, point)
}, {flush:'sync'})
watch(() => props.resetZoomKey, resetZoom)
watch(() => props.resetKey, resetPosition)
onBeforeUnmount(() => { positionGeneration++; pan.cancel() })
</script>

<template>
  <section class="flex min-h-0 min-w-0 flex-col">
    <slot name="toolbar" :zoom="zoom" :change-zoom="changeZoom" :reset-zoom="resetZoom">
      <div v-if="ready" class="flex shrink-0 items-center gap-1 border-b border-line bg-panel p-1">
        <Button.Root class="ui-btn-sm" v-bind="buttonAttrs('缩小' + label, () => changeZoom(-25))" :disabled="zoom <= minZoom">−</Button.Root>
        <Button.Root class="ui-btn-sm" v-bind="buttonAttrs('重置' + label + '缩放', resetZoom)">{{ zoom }}%</Button.Root>
        <Button.Root class="ui-btn-sm" v-bind="buttonAttrs('放大' + label, () => changeZoom(25))" :disabled="zoom >= maxZoom">＋</Button.Root>
      </div>
    </slot>
    <div class="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)]">
      <div ref="viewport" class="min-h-0 min-w-0 overflow-auto outline-none [grid-area:1/1]" :class="[canvasClass, { 'can-pan cursor-grab touch-none': ready, 'dragging !cursor-grabbing select-none': dragging }]"
        tabindex="0" :aria-label="label" @dragstart.prevent @wheel="wheel" @pointerdown="ready && pan.down($event)"
        @pointermove="pan.move" @pointerup="pan.up" @pointercancel="pan.up" @lostpointercapture="pan.up">
        <div v-if="ready" ref="page" :class="pageClass" :style="{ width: zoom + '%' }" class="mx-auto shrink-0">
          <slot :zoom="zoom" />
        </div>
        <slot v-else name="empty" />
      </div>
      <PreviewMinimap v-if="minimapSrc && zoom > 150" :viewport="viewport" :page="page" :src="minimapSrc" enabled />
    </div>
    <slot name="footer" />
  </section>
</template>
