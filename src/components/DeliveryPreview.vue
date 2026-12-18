<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { DeliveryFile } from '../store.ts'
import { recognizePageRegion, type OcrRegion } from '../lib/ocr.ts'
import { toast } from '../lib/toast.ts'
import OcrInteractiveOverlay from './OcrInteractiveOverlay.vue'
import OcrZoneTemplateEditor from './OcrZoneTemplateEditor.vue'
import UiDocumentViewport from './ui/UiDocumentViewport.vue'

const props = defineProps<{file: DeliveryFile}>()
const page = ref(0)
const showOverlay = ref(false)
const zoneEditorOpen = ref(false)
const editingZoneId = ref<string | null>(null)
const cropMode = ref(false)
const cropBusy = ref(false)
const cropResult = ref<{ text: string; score?: number } | null>(null)

const pages = computed(() => props.file.pages)
const src = computed(() => pages.value[page.value]?.dataUrl)
const hasRegions = computed(() => Boolean(props.file.ocrRegions?.length || props.file.ocrFrames?.length))
const lowConfCount = computed(() =>
  (props.file.ocrRegions || [])
    .filter(r => (r.page ?? 0) === page.value && Boolean(r.lowConfidence || (r.score != null && r.score < 0.85)))
    .length
)

watch(() => props.file.id, () => {
  page.value = 0
  cropMode.value = false
  cropResult.value = null
  showOverlay.value = lowConfCount.value > 0
})
watch(lowConfCount, count => {
  if (count > 0) showOverlay.value = true
})
watch(() => pages.value.length, count => {
  page.value = Math.min(page.value, Math.max(0, count - 1))
})
watch(page, () => {
  cropMode.value = false
  cropResult.value = null
})

function openZoneEditor(zoneId?: string) {
  editingZoneId.value = zoneId || null
  zoneEditorOpen.value = true
}

function handleCopyText(text: string) {
  toast('已复制：' + (text.length > 36 ? text.slice(0, 36) + '…' : text))
}

function copyCropText() {
  const text = cropResult.value?.text?.trim()
  if (!text) return
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => {})
  }
  handleCopyText(text)
}

async function handleCropRecognize(crop: { x: number; y: number; width: number; height: number }) {
  const dataUrl = src.value
  if (!dataUrl || cropBusy.value) return
  cropBusy.value = true
  cropMode.value = false
  cropResult.value = null
  try {
    let hits: OcrRegion[] = []
    const lines = await recognizePageRegion(
      { dataUrl, pageIndex: page.value },
      crop,
      regions => { hits = regions },
      { enhance: 'red_stamp_suppress' }
    )
    const text = lines.join(' ').trim()
    const score = hits.length ? Math.round(hits.reduce((s, r) => s + (r.score ?? 1), 0) / hits.length * 100) : undefined
    cropResult.value = { text: text || '（框选区域未识别到文字）', score }
    if (text) {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text).catch(() => {})
      }
      toast('框选识别已复制：' + (text.length > 30 ? text.slice(0, 30) + '…' : text))
    }
  } catch (error) {
    cropResult.value = { text: '框选识别失败：' + (error instanceof Error ? error.message : String(error)) }
  } finally {
    cropBusy.value = false
  }
}
</script>

<template>
  <UiDocumentViewport
    :ready="!!src"
    label="送货单原图预览，拖动平移，Ctrl 加滚轮缩放"
    :reset-zoom-key="file.id + '/' + page"
    page-class="p-2"
    class="bg-surface"
  >
    <template #toolbar="{zoom, changeZoom, resetZoom}">
      <header class="flex shrink-0 flex-wrap items-center gap-1 border-b border-line bg-panel px-2.5 py-1.5">
        <h3 class="mr-auto text-xs font-semibold">送货单原图</h3>
        <template v-if="pages.length">
          <button
            v-if="hasRegions"
            class="ui-btn-sm"
            :class="{ 'border-sky-600 bg-sky-50 text-sky-700': showOverlay }"
            type="button"
            :aria-pressed="showOverlay"
            :title="lowConfCount ? `显示文字框与图框（当前页 ${lowConfCount} 处低置信度待核）` : '显示识别文字框与图框（点击文字框可复制）'"
            @click="showOverlay = !showOverlay"
          >
            图框<span v-if="lowConfCount" class="ml-1 rounded-full bg-amber-100 px-1 text-[10px] font-semibold text-amber-800">{{ lowConfCount }}待核</span>
          </button>
          <button
            class="ui-btn-sm"
            :class="{ 'border-indigo-600 bg-indigo-50 text-indigo-700': cropMode }"
            type="button"
            :disabled="!src || cropBusy"
            :aria-pressed="cropMode"
            title="在原图拖拽框选局部区域，自动去红章高清重识并复制"
            @click="cropMode = !cropMode"
          >
            {{ cropBusy ? '重识中…' : cropMode ? '取消框选' : '框选重识' }}
          </button>
          <button
            class="ui-btn-sm"
            type="button"
            title="打开可视化版式框选工作台，自定义送货单文字块合并区域"
            @click="openZoneEditor()"
          >
            版式规范
          </button>
          <button class="ui-btn-sm" type="button" aria-label="缩小送货单" :disabled="zoom <= 100" @click="changeZoom(-25)">−</button>
          <button class="ui-btn-sm ui-money" type="button" aria-label="重置送货单缩放" @click="resetZoom">{{ zoom }}%</button>
          <button class="ui-btn-sm" type="button" aria-label="放大送货单" :disabled="zoom >= 400" @click="changeZoom(25)">＋</button>
          <template v-if="pages.length > 1">
            <button class="ui-btn-sm" :disabled="page === 0" type="button" aria-label="送货单上一页" @click="page--">‹</button>
            <span class="ui-money text-xs">{{ page + 1 }} / {{ pages.length }}</span>
            <button class="ui-btn-sm" :disabled="page === pages.length - 1" type="button" aria-label="送货单下一页" @click="page++">›</button>
          </template>
        </template>
      </header>
      <div v-if="cropMode || cropBusy || cropResult" class="flex flex-wrap items-center gap-2 border-b border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs text-indigo-950" role="status">
        <span v-if="cropMode">按住左键在下方送货单上拖拽框选需要局部去红章重识的区域…</span>
        <span v-else-if="cropBusy">正在对框选区域执行去红章高清识别…</span>
        <template v-else-if="cropResult">
          <span class="min-w-0 flex-1 break-all"><b>框选结果</b><template v-if="cropResult.score != null">（{{ cropResult.score }}%）</template>：{{ cropResult.text }}</span>
          <button class="ui-btn-sm" type="button" @click="copyCropText">复制</button>
          <button class="ui-btn-sm" type="button" @click="cropResult = null">关闭</button>
        </template>
      </div>
    </template>
    <div class="relative w-full">
      <DocumentImage :file="file.blob" :name="file.name" :src="src" :page-number="page + 1" :alt="'送货单原图第 ' + (page + 1) + ' 页'" class="block w-full bg-panel" draggable="false" />
      <OcrInteractiveOverlay
        v-if="showOverlay || cropMode"
        :regions="file.ocrRegions || []"
        :frames="file.ocrFrames || []"
        :page="page"
        :show-text-boxes="showOverlay"
        :show-frames="showOverlay"
        :crop-mode="cropMode"
        doc-kind="delivery"
        @copy="handleCopyText"
        @crop-recognize="handleCropRecognize"
        @edit-zone="openZoneEditor"
      />
    </div>
    <template #empty>
      <div class="grid h-full min-h-22 place-items-center p-3 text-center text-xs text-ink-secondary" role="status">{{ file.rendering ? '正在读取原图…' : file.renderError || '暂无原图预览' }}</div>
    </template>
  </UiDocumentViewport>
  <OcrZoneTemplateEditor
    v-model:open="zoneEditorOpen"
    :sample-image-src="src || null"
    :sample-regions="file.ocrRegions || []"
    :sample-title="file.name"
    :initial-zone-id="editingZoneId"
    initial-doc-kind="delivery"
    @saved="showOverlay = true"
  />
</template>
