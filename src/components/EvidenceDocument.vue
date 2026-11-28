<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { isPdf } from '../lib/file-utils.ts'
import UiDocumentViewport from './ui/UiDocumentViewport.vue'
import DocumentImage from './DocumentImage.vue'

const props = defineProps<{ file?: File | null, fillHeight?: boolean }>()
const pages = ref<(string | null)[]>([])
const index = ref(0)
const documentRevision = ref(0)
const notice = ref('')
const current = computed(() => pages.value[index.value])
function release(pages: (string | null)[]) {
  for (const url of pages) if (url) URL.revokeObjectURL(url)
}
watch(() => props.file, async (file, _, onCleanup) => {
  const controller = new AbortController()
  let loaded: (string | null)[] = []
  onCleanup(() => {
    controller.abort()
    release(loaded)
  })
  pages.value = []
  index.value = 0
  documentRevision.value++
  notice.value = file ? '正在读取原件…' : '请选择原件'
  if (!file) return
  try {
    if (isPdf(file)) {
      const { renderPdfPages } = await import('../lib/pdftext.ts')
      loaded = await renderPdfPages(file, { maxPages: 20, scale: 1.4, maxPixels: 360000, signal: controller.signal })
    } else {
      loaded = [URL.createObjectURL(file)]
    }
    if (controller.signal.aborted) { release(loaded); return }
    pages.value = loaded
    notice.value = loaded.length ? '当前页无法预览' : '没有可预览的页面'
  } catch (error) {
    if (!controller.signal.aborted) notice.value = '预览失败：' + (error instanceof Error ? error.message : String(error))
  }
}, { immediate: true })
</script>

<template>
  <UiDocumentViewport label="原件画布" :ready="!!current" :reset-zoom-key="documentRevision + '/' + index"
    canvas-class="document-canvas evidence-viewport" class="evidence-document overflow-hidden rounded-lg border border-line bg-surface" :class="{ 'is-fill': fillHeight }">
    <template #toolbar="{zoom, changeZoom, resetZoom}">
      <div v-if="pages.length" class="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line bg-panel px-2 py-1">
        <button type="button" class="ui-btn-sm" aria-label="缩小原件" :disabled="!current || zoom <= 100" @click="changeZoom(-25)">−</button>
        <button type="button" class="ui-btn-sm" title="重置缩放和平移" :disabled="!current" @click="resetZoom">{{ zoom }}%</button>
        <button type="button" class="ui-btn-sm" aria-label="放大原件" :disabled="!current || zoom >= 400" @click="changeZoom(25)">＋</button>
        <template v-if="pages.length > 1">
          <button type="button" class="ui-btn-sm" :disabled="index === 0" @click="index--">上一页</button>
          <span class="ui-money text-xs">{{ index + 1 }} / {{ pages.length }}</span>
          <button type="button" class="ui-btn-sm" :disabled="index + 1 === pages.length" @click="index++">下一页</button>
        </template>
      </div>
    </template>
    <DocumentImage :file="file" :src="current" :page-number="index + 1" :alt="file?.name || '凭证原件'" :draggable="false" class="block w-full" />
    <template #empty><p class="work-empty" role="status">{{ notice }}</p></template>
  </UiDocumentViewport>
</template>

<style scoped>
.evidence-document :deep(.evidence-viewport) { min-height: 180px; max-height: 55dvh; }
.evidence-document.is-fill { flex: 1; height: 100%; }
.evidence-document.is-fill :deep(.evidence-viewport) { min-height: 0; max-height: none; }
</style>
