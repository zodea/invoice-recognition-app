<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { UiModal } from './ui/modal';
import AppIcon from './AppIcon.vue';
import { directory } from '../lib/expense-directory.ts';
import { mergeArchiveEntry, previewArchiveMerge } from '../lib/archive-cascade.ts';
import { archiveKinds } from '../lib/directory-merge.ts';
import { formatMoney } from '../lib/format.ts';
import { flushLocalData } from '../lib/local-data.ts';
import { toast, toastError } from '../lib/toast.ts';
import type { DirectoryKind } from '../lib/expense-types.ts';

const props = defineProps<{
  open: boolean;
  kind: DirectoryKind;
  sourceName: string;
}>();

const emit = defineEmits<{
  'update:open': [value: boolean];
  merged: [targetName: string];
}>();

const candidates = computed(() => directory[props.kind].filter(name => name !== props.sourceName));
const targetName = ref('');
const addAlias = ref(true);
const autoBackup = ref(true);
const busy = ref(false);

watch([() => props.open, () => props.sourceName, candidates], () => {
  if (!candidates.value.includes(targetName.value)) {
    targetName.value = candidates.value[0] || '';
  }
}, { immediate: true });

const preview = computed(() =>
  props.sourceName && targetName.value
    ? previewArchiveMerge(props.kind, props.sourceName, targetName.value)
    : null
);

const supportsAlias = computed(() => props.kind === 'projects' || props.kind === 'buyers');

async function confirmMerge() {
  if (busy.value || !props.sourceName || !targetName.value) return;
  busy.value = true;
  try {
    if (autoBackup.value) await flushLocalData();
    const res = mergeArchiveEntry(props.kind, props.sourceName, targetName.value, {
      addAlias: supportsAlias.value && addAlias.value,
    });
    await flushLocalData();
    toast(`已将「${props.sourceName}」合并到「${targetName.value}」，更新 ${res.updatedInvoices + res.updatedPayments + res.updatedJournals} 条记录`);
    emit('merged', targetName.value);
    emit('update:open', false);
  } catch (err) {
    toastError('合并失败：' + (err instanceof Error ? err.message : String(err)));
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UiModal.Root :model-value="open" @update:model-value="emit('update:open', $event)">
    <UiModal.Content class="v4-scope v4-merge-modal">
      <div class="ph2">
        <AppIcon name="merge" :size="18" />
        <UiModal.Title style="font-size:15px;font-weight:650;margin:0">合并{{ archiveKinds[kind] }}</UiModal.Title>
        <span class="sp1"></span>
        <UiModal.Close class="v4-btn g s ico"><AppIcon name="close" :size="16" /></UiModal.Close>
      </div>

      <div class="pb">
        <div class="row" style="gap:14px;align-items:stretch">
          <div class="sec" style="flex:1;padding:14px">
            <div class="fs12 muted">被合并（将移除）</div>
            <div class="row" style="margin-top:8px"><AppIcon name="map" :size="16" /><b>{{ sourceName }}</b></div>
            <div v-if="preview" class="fs12 soft" style="margin-top:6px">
              发票 {{ preview.invoices }} · 付款 {{ preview.payments }} · 速记 {{ preview.journals }}
            </div>
          </div>
          <div style="display:grid;place-items:center;color:var(--tx3)"><AppIcon name="right" :size="22" /></div>
          <div class="sec" style="flex:1;padding:14px;border-color:var(--a);background:var(--a-t);margin-top:0">
            <div class="fs12 muted">合并到（保留）</div>
            <select v-model="targetName" class="sel mt-2" style="height:34px" aria-label="合并目标档案">
              <option v-for="c in candidates" :key="c" :value="c">{{ c }}</option>
            </select>
          </div>
        </div>

        <div v-if="preview" class="grp">
          <h5>将要更新的记录<span class="n">合并后统一显示为「{{ targetName }}」</span></h5>
          <div class="sec" style="padding:4px 16px">
            <div class="irow2"><AppIcon name="receipt" :size="15" />进项台账发票<b>{{ preview.invoices }} 张 · ¥{{ formatMoney(preview.invoiceAmount) }}</b></div>
            <div class="irow2"><AppIcon name="wallet" :size="15" />工程付款记录<b>{{ preview.payments }} 笔</b></div>
            <div class="irow2"><AppIcon name="book" :size="15" />工人速记<b>{{ preview.journals }} 笔</b></div>
            <div v-if="kind === 'projects'" class="irow2"><AppIcon name="supplier" :size="15" />分供方合作工地<b>{{ preview.suppliers }} 家</b></div>
            <div v-if="kind === 'projects'" class="irow2"><AppIcon name="delivery" :size="15" />送货单分区<b>{{ preview.partitions }}</b></div>
          </div>
        </div>

        <div class="col fs12 soft" style="gap:10px">
          <label v-if="supportsAlias" class="row" style="cursor:pointer">
            <input v-model="addAlias" type="checkbox" />
            把「{{ sourceName }}」记为「{{ targetName }}」的别名（以后识别到会自动归入）
          </label>
          <label class="row" style="cursor:pointer">
            <input v-model="autoBackup" type="checkbox" />
            合并前自动保存本地数据快照
          </label>
        </div>

        <div class="note warn">
          <AppIcon name="alert" :size="16" />
          <span>合并后可在「回收站」恢复被合并的档案名称，但已更新的记录需要手动改回。</span>
        </div>
      </div>

      <div class="pf">
        <span class="sp1"></span>
        <button type="button" class="v4-btn" @click="emit('update:open', false)">取消</button>
        <button type="button" class="v4-btn p" :disabled="busy || !targetName" @click="confirmMerge">
          <AppIcon name="merge" :size="16" />确认合并 {{ preview?.totalRecords || 0 }} 条记录
        </button>
      </div>
    </UiModal.Content>
  </UiModal.Root>
</template>

<style scoped>
.v4-merge-modal {
  position: fixed;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: min(620px, 92vw);
  max-height: 88dvh;
  z-index: 65;
  background: #fff;
  border: 1px solid var(--bd);
  border-radius: 16px;
  box-shadow: 0 30px 60px -20px #0f172a55;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  outline: none;
}
.ph2 { display: flex; align-items: center; gap: 10px; padding: 16px 20px; border-bottom: 1px solid var(--bd2); }
.pb { padding: 18px 20px; overflow: auto; display: flex; flex-direction: column; gap: 16px; }
.pf { display: flex; align-items: center; gap: 10px; padding: 14px 20px; border-top: 1px solid var(--bd2); background: #fcfcfd; }
.grp h5 { font-size: 12.5px; font-weight: 650; color: var(--tx); display: flex; align-items: center; gap: 8px; margin: 0 0 10px; }
.grp h5 .n { font-size: 11px; font-weight: 500; color: var(--tx3); }
.irow2 { display: flex; align-items: center; gap: 10px; padding: 10px 0; border-bottom: 1px solid var(--bd2); font-size: 12.5px; }
.irow2:last-child { border-bottom: 0; }
.irow2 b { margin-left: auto; font-variant-numeric: tabular-nums; }
</style>
