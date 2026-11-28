<script setup lang="ts">
import { useClipboard } from '@vueuse/core';
import { toast, toastError } from '../lib/toast.ts';
const props = withDefaults(defineProps<{value?:string}>(),{value:''});
const {copy:copyValue,copied}=useClipboard({source:()=>props.value,legacy:true});
async function copy() {
  try { await copyValue(); toast('已复制完整单号'); }
  catch { toastError('复制失败，请选择完整单号复制'); }
}
</script>

<template>
  <span v-if="value" class="inline-flex max-w-full min-w-0 items-center gap-1"><MiddleEllipsis :text="value" :tail="8" /><button type="button" class="ui-btn-sm shrink-0" aria-label="复制完整单号" @click="copy">{{ copied ? '已复制' : '复制' }}</button></span>
  <span v-else>未识别</span>
</template>
