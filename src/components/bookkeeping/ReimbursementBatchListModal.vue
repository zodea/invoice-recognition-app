<script setup lang="ts">
import { computed } from 'vue';
import { UiModal } from '../ui/modal';
import AppIcon from '../AppIcon.vue';
import { formatMoney } from '../../lib/format.ts';
import {
  deleteReimbursementBatch,
  reimbursementBatchStore,
  revokeReimbursementBatch,
  type ReimbursementBatch,
} from '../../lib/reimbursement-batches.ts';
import { flushLocalData } from '../../lib/local-data.ts';
import { toast, toastInfo } from '../../lib/toast.ts';

defineProps<{ open: boolean }>();
const emit = defineEmits<{
  'update:open': [value: boolean];
  revokeRecords: [recordKeys: string[]];
}>();

const batches = computed(() => reimbursementBatchStore.rows);

async function revoke(batch: ReimbursementBatch) {
  revokeReimbursementBatch(batch.id);
  emit('revokeRecords', batch.recordKeys);
  await flushLocalData();
  toastInfo(`已撤销批次「${batch.name}」`);
}

async function remove(batch: ReimbursementBatch) {
  deleteReimbursementBatch(batch.id);
  await flushLocalData();
  toast(`已移除批次记录「${batch.name}」`);
}
</script>

<template>
  <UiModal.Root :model-value="open" @update:model-value="emit('update:open', $event)">
    <UiModal.Content class="v4-scope v4-batch-list-modal">
      <div class="mh">
        <span class="hic"><AppIcon name="archive" :size="20" /></span>
        <div>
          <UiModal.Title style="font-size:16px;font-weight:650;margin:0">报销批次管理</UiModal.Title>
          <div class="fs12 muted">共 {{ batches.length }} 个批次，可在收款登记中对冲回款</div>
        </div>
        <span class="sp1"></span>
        <UiModal.Close class="v4-btn g ico"><AppIcon name="close" :size="18" /></UiModal.Close>
      </div>
      <div class="mscroll">
        <div v-if="!batches.length" class="empty">还没有生成过报销批次</div>
        <div v-for="b in batches" :key="b.id" class="paycard">
          <div class="r1">
            <div>
              <b>{{ b.name }}</b>
              <div class="fs12 muted">{{ b.date }} · 报销人 {{ b.reimburser || '—' }} · {{ b.recordKeys.length }} 笔</div>
            </div>
            <span class="sp1"></span>
            <span class="pill" :class="b.status === 'active' ? 'o' : 'n'">{{ b.status === 'active' ? '生效中' : '已撤销' }}</span>
            <b class="mono" style="font-size:15px">¥{{ formatMoney(b.totalAmount) }}</b>
          </div>
          <div class="row" style="gap:6px;flex-wrap:wrap">
            <span v-for="g in b.buyerGroups" :key="g.buyer" class="pill a">
              {{ g.sheetName }} · {{ g.count }} 笔 · ¥{{ formatMoney(g.total) }}
            </span>
          </div>
          <div class="row" style="justify-content:flex-end">
            <button v-if="b.status === 'active'" type="button" class="v4-btn s" @click="revoke(b)">撤销批次</button>
            <button type="button" class="v4-btn s d" @click="remove(b)">删除记录</button>
          </div>
        </div>
      </div>
    </UiModal.Content>
  </UiModal.Root>
</template>

<style scoped>
.v4-batch-list-modal {
  position: fixed;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: min(680px, 92vw);
  max-height: 82dvh;
  z-index: 61;
  background: #fff;
  border-radius: 16px;
  box-shadow: 0 30px 80px -20px #0f172a80;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  outline: none;
}
.mh { display: flex; align-items: center; gap: 14px; padding: 16px 22px; border-bottom: 1px solid var(--bd2); }
.mh .hic { width: 38px; height: 38px; border-radius: 10px; display: grid; place-items: center; background: var(--a-s); color: var(--a); border: 1px solid var(--a-l); }
.mscroll { flex: 1; overflow: auto; padding: 18px 22px; }
</style>
