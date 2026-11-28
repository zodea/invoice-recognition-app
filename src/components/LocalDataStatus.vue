<script setup lang="ts">
import { computed } from 'vue';
import { localDataState as data, flushLocalData } from '../lib/local-data.ts';

withDefaults(defineProps<{ compact?: boolean }>(), { compact: false });

const label = computed(() =>
  data.error ? '保存失败，请重试' : data.pending || data.fileWrites ? '正在保存…' : '本地数据已同步'
);

async function retry() {
  try {
    await flushLocalData();
    data.notice = '';
  } catch { /* persistent error remains visible */ }
}
</script>

<template>
  <div v-if="data.desktop || data.pending || data.error || data.notice" class="local-data-status" :class="{ 'is-compact': compact }" aria-live="polite" :title="data.root || label">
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
  padding: 6px 10px;
  font-size: 11px;
  color: #64748b;
  white-space: nowrap;
}
.local-data-status.is-compact {
  justify-content: center;
  padding: 6px 0;
}
.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex-shrink: 0;
}
.status-dot.is-ok { background: #10b981; }
.status-dot.is-pending { background: #f59e0b; }
.status-dot.is-error { background: #ef4444; }
.status-text {
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
