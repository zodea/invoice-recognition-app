<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { localDataState as data, flushLocalData } from '../lib/local-data.ts';

withDefaults(defineProps<{ compact?: boolean }>(), { compact: false });

const lastSavedTime = ref(formatNow());
function formatNow() {
  const now = new Date();
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}
watch(() => [data.pending, data.fileWrites], ([pending, writes], [prevPending, prevWrites]) => {
  if ((prevPending || prevWrites) && !pending && !writes && !data.error) {
    lastSavedTime.value = formatNow();
  }
});

const label = computed(() =>
  data.error ? '保存失败，请重试' : data.pending || data.fileWrites ? '正在保存…' : `本地数据已保存 · ${lastSavedTime.value}`
);

async function retry() {
  try {
    await flushLocalData();
    data.notice = '';
  } catch { /* persistent error remains visible */ }
}
</script>

<template>
  <div class="local-data-status" :class="{ 'is-compact': compact }" aria-live="polite" :title="data.root || label">
    <span class="status-dot" :class="data.error ? 'is-error' : data.pending || data.fileWrites ? 'is-pending' : 'is-ok'" aria-hidden="true"></span>
    <span v-show="!compact" class="status-text" :class="data.error ? 'text-danger' : ''">{{ label }}</span>
    <div v-if="data.error || data.notice" class="local-data-error" role="alert">
      <span>{{ data.notice || '数据尚未保存到磁盘，请勿关闭软件。' }} {{ data.error }}</span>
      <button class="btn" :disabled="data.busy" @click="retry">重试保存</button>
    </div>
  </div>
</template>

<style scoped>
.local-data-status {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  font-size: 12px;
  color: #64748b;
  white-space: nowrap;
}
.local-data-status.is-compact {
  justify-content: center;
  padding: 8px 0;
}
.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex-shrink: 0;
}
.status-dot.is-ok {
  background: #10b981;
  box-shadow: 0 0 0 3px #10b98122;
}
.status-dot.is-pending {
  background: #f59e0b;
  box-shadow: 0 0 0 3px #f59e0b22;
}
.status-dot.is-error {
  background: #ef4444;
  box-shadow: 0 0 0 3px #ef444422;
}
.status-text {
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
