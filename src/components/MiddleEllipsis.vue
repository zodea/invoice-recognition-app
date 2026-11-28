<script setup lang="ts">
import { computed } from "vue";

const props = withDefaults(defineProps<{ text?: string, tail?: number, title?: string }>(), { text: "", tail: 5 });
const parts = computed(() => {
  const chars = Array.from(props.text);
  if (props.tail <= 0 || chars.length <= props.tail) return [props.text, ""];
  return [chars.slice(0, -props.tail).join(""), chars.slice(-props.tail).join("")];
});
</script>

<template>
  <span class="middle-ellipsis" :title="title || text" :aria-label="text"><span class="middle-ellipsis-start">{{ parts[0] }}</span><span class="middle-ellipsis-end">{{ parts[1] }}</span></span>
</template>
