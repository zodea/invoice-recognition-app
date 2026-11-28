<script setup lang="ts">
import { defaultWindow, useEventListener, useIntersectionObserver, useResizeObserver } from '@vueuse/core';
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue';
import { isPdf } from '../lib/file-utils.ts';
import { acquirePreview, previewKey } from '../lib/preview-cache.ts';

const props = withDefaults(defineProps<{
  file?: Blob | null, name?: string, src?: string | null, pageNumber?: number, rotation?: number, alt?: string, draggable?: boolean | 'false' | 'true'
}>(), { pageNumber: 1, rotation: 0, alt: '' });
const emit = defineEmits<{dragstart: [event: DragEvent]}>();
const element = ref<HTMLImageElement | null>(null);
const highResolution = ref('');
const width = ref(0);
const pixelRatio = ref(1);
const visible = ref(false);
const aspectRatio = ref('');
let generation = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const active = ref(true);
const observedImage = computed(() => active.value ? element.value : null);
let renderedWidth = 0;

let currentPage: Awaited<ReturnType<typeof acquirePreview>> | null = null;
function release() {
  currentPage?.release();
  currentPage = null;
  highResolution.value = '';
  renderedWidth = 0;
}
function loaded() {
  const image = element.value;
  if (!aspectRatio.value && image?.naturalWidth) aspectRatio.value = image.naturalWidth + ' / ' + image.naturalHeight;
}
function measure() {
  if (!active.value) return;
  width.value = element.value?.getBoundingClientRect().width || 0;
  pixelRatio.value = window.devicePixelRatio || 1;
}
watch([() => props.file, () => props.name, () => props.pageNumber, () => props.rotation, width, pixelRatio, visible], (current, previous) => {
  const request = ++generation;
  clearTimeout(timer);
  if (current.slice(0, 4).some((value, index) => value !== previous[index])) { release(); aspectRatio.value = ''; }
  if (!visible.value) { release(); return; }
  if (!props.file || !width.value || !isPdf({ name: props.name, blob: props.file })) return;
  // 合并连续缩放；已生成的高清图在缩小时继续复用。
  const targetWidth = Math.ceil(width.value * pixelRatio.value / 256) * 256;
  if (targetWidth <= renderedWidth) return;
  timer = setTimeout(async () => {
    try {
      const { file, pageNumber, rotation } = props;
      if (!file) return;
      const key = previewKey(file, pageNumber, rotation, targetWidth);
      const page = await acquirePreview(key, async () => {
        const { renderPdfPages } = await import('../lib/pdftext.ts');
        const [url] = await renderPdfPages(file, { firstPage: pageNumber, maxPages: 1, targetWidth, rotation });
        if (!url) return '';
        const decoded = new Image();
        decoded.src = url;
        try { await decoded.decode(); }
        catch (error) { URL.revokeObjectURL(url); throw error; }
        return url;
      });
      if (request !== generation) { page.release(); return; }
      const previousPage = currentPage;
      currentPage = page;
      highResolution.value = page.url;
      renderedWidth = targetWidth;
      previousPage?.release();
    } catch { /* 高清渲染失败时继续显示已有原图 */ }
  }, 150);
});

useResizeObserver(observedImage, measure);
useIntersectionObserver(observedImage, ([entry]) => {
  if (active.value && entry?.target === element.value) visible.value = entry.isIntersecting;
}, { rootMargin: '200px' });
useEventListener(() => active.value ? defaultWindow : undefined, 'resize', measure);
onMounted(measure);
onActivated(() => { active.value = true; measure(); });
function suspend() {
  active.value = false;
  visible.value = false;
  generation++;
  clearTimeout(timer);
  release();
}
onDeactivated(suspend);
onBeforeUnmount(suspend);
</script>

<template>
  <img ref="element" :src="highResolution || src || undefined" :alt="alt" :draggable="draggable" @dragstart="emit('dragstart', $event)" decoding="async" :style="aspectRatio ? { aspectRatio } : undefined" @load="loaded" />
</template>
