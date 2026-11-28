<script setup lang="ts">
import { ref, watch } from 'vue';
import { useElementVisibility } from '@vueuse/core';
import { isPdf } from '../lib/file-utils.ts';
const props = defineProps<{file?:File|null}>();
const frame = ref<HTMLElement|null>(null);
const visible = useElementVisibility(frame, { rootMargin: '160px' });
const source = ref('');
watch([() => props.file, visible], async ([file, shown], _, onCleanup) => {
  let stale = false, url = '';
  onCleanup(() => { stale = true; if (url) URL.revokeObjectURL(url); });
  source.value = '';
  if (!shown || !file || isPdf(file)) return;
  let bitmap:ImageBitmap|undefined, canvas:HTMLCanvasElement|undefined;
  try {
    bitmap = await createImageBitmap(file, { resizeWidth: 160, resizeQuality: 'medium' });
    if (stale) return;
    canvas = document.createElement('canvas');
    canvas.height = Math.min(bitmap.height, 320);
    canvas.width = Math.max(1, Math.round(bitmap.width * canvas.height / bitmap.height));
    const context = canvas.getContext('2d');
    if (!context) throw Error('无法创建缩略图画布');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const surface = canvas;
    const blob = await new Promise<Blob|null>(resolve => surface.toBlob(resolve, 'image/png'));
    if (!stale) url = URL.createObjectURL(blob || file);
  } catch { if (!stale) url = URL.createObjectURL(file); }
  finally {
    bitmap?.close();
    if (canvas) canvas.width = canvas.height = 0;
  }
  if (!stale) source.value = url;
});
</script>
<template>
  <span ref="frame" class="inline-grid h-13 w-19 place-items-center overflow-hidden rounded border border-line bg-surface">
    <img v-if="source" :src="source" class="h-full w-full object-contain" alt="" loading="lazy" decoding="async" />
    <span v-else-if="file && isPdf(file)" class="ui-badge-neutral" aria-hidden="true">PDF</span>
  </span>
</template>
