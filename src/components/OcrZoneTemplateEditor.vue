<script setup lang="ts">
import { UiModal } from './ui/modal';
import OcrZoneWorkbench, { type ZoneEditorBatchSample } from './OcrZoneWorkbench.vue';
import type { InteractiveRegion } from '../lib/recognition-regions.ts';

export type { ZoneEditorBatchSample };

withDefaults(defineProps<{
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
  'update:open': [boolean];
  saved: [];
}>();
</script>

<template>
  <OcrZoneWorkbench
    v-if="inline"
    :open="open"
    inline
    :sample-image-src="sampleImageSrc"
    :sample-regions="sampleRegions"
    :sample-title="sampleTitle"
    :initial-doc-kind="initialDocKind"
    :initial-zone-id="initialZoneId"
    :batch-samples="batchSamples"
    @saved="emit('saved')"
  />
  <UiModal.Root v-else :model-value="open" @update:model-value="emit('update:open', $event)">
    <UiModal.Content class="zone-editor-modal fixed z-52 top-[3vh] left-1/2 -translate-x-1/2 w-[min(1140px,96vw)] max-h-[94vh] flex flex-col overflow-hidden bg-bg rounded-card shadow-pop p-4 outline-none">
      <OcrZoneWorkbench
        :open="open"
        :sample-image-src="sampleImageSrc"
        :sample-regions="sampleRegions"
        :sample-title="sampleTitle"
        :initial-doc-kind="initialDocKind"
        :initial-zone-id="initialZoneId"
        :batch-samples="batchSamples"
        @close="emit('update:open', false)"
        @saved="emit('saved')"
      >
        <template #title>
          <UiModal.Title class="m-0 text-base font-700">可视化版式框选工作台</UiModal.Title>
        </template>
        <template #close>
          <UiModal.Close class="ml-auto btn px-2.5 py-1 text-xs">关闭 ✕</UiModal.Close>
        </template>
      </OcrZoneWorkbench>
    </UiModal.Content>
  </UiModal.Root>
</template>
