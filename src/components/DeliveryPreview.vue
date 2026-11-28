<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { DeliveryFile } from '../store.ts'
import UiDocumentViewport from './ui/UiDocumentViewport.vue'

const props = defineProps<{file: DeliveryFile}>()
const page = ref(0)
const pages = computed(() => props.file.pages)
const src = computed(() => pages.value[page.value]?.dataUrl)
watch(() => pages.value.length, count => { page.value = Math.min(page.value, Math.max(0, count - 1)) })
</script>

<template>
  <UiDocumentViewport :ready="!!src" label="送货单原图预览，拖动平移，Ctrl 加滚轮缩放" :reset-zoom-key="file.id + '/' + page" page-class="p-2" class="bg-surface">
    <template #toolbar="{zoom, changeZoom, resetZoom}">
      <header class="flex shrink-0 flex-wrap items-center gap-1 border-b border-line bg-panel px-2.5 py-1.5">
        <h3 class="mr-auto text-xs font-semibold">送货单原图</h3>
        <template v-if="pages.length">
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
    </template>
    <DocumentImage :file="file.blob" :name="file.name" :src="src" :page-number="page + 1" :alt="'送货单原图第 ' + (page + 1) + ' 页'" class="block w-full bg-panel" draggable="false" />
    <template #empty>
      <div class="grid h-full min-h-22 place-items-center p-3 text-center text-xs text-ink-secondary" role="status">{{ file.rendering ? '正在读取原图…' : file.renderError || '暂无原图预览' }}</div>
    </template>
  </UiDocumentViewport>
</template>
