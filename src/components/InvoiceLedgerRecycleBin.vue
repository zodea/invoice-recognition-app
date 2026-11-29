<script setup lang="ts">
import { UiModal } from './ui/modal'
import type { TrashItem, Ledger } from '../lib/invoice-domain.ts'
import { useDebouncedFilter } from '../composables/useDebouncedFilter.ts';
import { computed, ref } from 'vue';
import { useConfirmation } from '../composables/useConfirmation.ts';
const { confirmation, requestConfirmation, answerConfirmation } = useConfirmation();
const props = defineProps<{message?:string;busy?:boolean;pendingCleanup?:number;records:TrashItem[];ledger:Ledger}>();
const open = defineModel<boolean>({ default: false });
const emit = defineEmits<{restore:[ids:string[]];purge:[ids:string[]];retry:[]}>();
const query = ref('');
const { applied: appliedQuery } = useDebouncedFilter(query);
const filtered = computed(() => props.records.filter(r => `${r.entry.number || r.key} ${r.entry.buyer || ''} ${r.entry.seller || ''}`.includes(appliedQuery.value.trim())));
const restorable = computed(() => filtered.value.filter(r => !Object.hasOwn(props.ledger, r.key)));
async function confirmPurge(records:TrashItem[], all = false) {
 if (props.busy || !records.length) return;
 const label = all ? '清空回收站' : '永久删除';
 const ok = await requestConfirmation(label+'（'+records.length+' 张）',
  '这 '+records.length+' 张记录将永久删除，无法从回收站恢复。软件内不再被台账或其他回收站记录引用的原件副本也会清理；电脑原文件夹中的文件不受影响。', label);
 if(ok) emit('purge', records.map(r=>r.id));
}
</script>
<template>
  <UiModal.Root v-model="open"><UiModal.Content class="trash-dialog">
    <ConfirmAction :request="confirmation" @answer="answerConfirmation" /><header class="trash-header"><UiModal.Title>发票回收站（{{ records.length }}）</UiModal.Title><button class="btn" @click="open=false">关闭回收站</button></header>
    <UiModal.Description>回收站永久保留，不自动过期。可恢复或手动永久删除；同号码已存在时恢复不会覆盖现有记录。永久删除不可恢复，只清理软件内不再被引用的原件副本。</UiModal.Description>
    <p v-if="message" role="status">{{ message }}</p>
    <div class="trash-tools"><input v-model="query" class="field-input" aria-label="搜索回收站" placeholder="搜索号码或公司" /><button class="btn" :disabled="busy || !restorable.length" @click="emit('restore',restorable.map(r=>r.id))">恢复筛选结果（{{ restorable.length }}）</button><button class="btn-danger" :disabled="busy || !records.length" @click="confirmPurge(records,true)">清空回收站（{{ records.length }}）</button></div><div v-if="pendingCleanup"><button class="btn" :disabled="busy" @click="emit('retry')">重试原件清理（{{ pendingCleanup }}）</button></div><p v-if="busy" role="status">正在清理，请稍候…</p>
    <div class="trash-table-wrap"><table class="trash-table"><thead><tr><th>发票号码</th><th>购买方</th><th>销售方</th><th>删除时间</th><th>操作</th></tr></thead><tbody>
      <tr v-for="r in filtered" :key="r.id"><td>{{ r.entry.number || r.key }}</td><td><MiddleEllipsis :text="r.entry.buyer || '—'" class="trash-company" :tail="6" /></td><td><MiddleEllipsis :text="r.entry.seller || '—'" class="trash-company" :tail="6" /></td><td>{{ r.deletedAt ? new Date(r.deletedAt).toLocaleString('zh-CN') : '—' }}</td><td><span v-if="Object.hasOwn(ledger,r.key)">同号码已存在</span><button v-else class="btn" :disabled="busy" @click="emit('restore',[r.id])">恢复</button><button class="btn-danger" :disabled="busy" @click="confirmPurge([r])">永久删除</button></td></tr>
      <tr v-if="!filtered.length"><td colspan="5" class="py-10 text-center text-ink-soft">{{ records.length?'没有符合条件的记录':'回收站为空' }}</td></tr>
    </tbody></table></div>
  </UiModal.Content></UiModal.Root>
</template>
<style scoped>
.trash-overlay{position:fixed;inset:0;background:#0f172a66;z-index:60}.trash-dialog{position:fixed;inset:8vh 4vw;z-index:61;background:white;border:1px solid #e2e8f0;box-shadow:0 20px 60px rgba(15,23,42,.22);border-radius:12px;padding:24px;display:flex;flex-direction:column;gap:14px;color:#263548;max-width:1100px;margin:auto;outline:none}.trash-header,.trash-tools{display:flex;align-items:center;justify-content:space-between;gap:12px}.trash-header h2{margin:0;font-size:20px}.trash-tools input{max-width:350px}.trash-table-wrap{overflow:auto;min-height:0}.trash-table{width:100%;border-collapse:separate;border-spacing:0;font-size:12px}.trash-table th,.trash-table td{text-align:left;padding:10px 12px;border-bottom:1px solid #eef0f3;white-space:nowrap}.trash-table th{position:sticky;top:0;z-index:1;background:#f9fafb;color:#4b5563;font-weight:600;border-bottom:1px solid #e2e8f0}.trash-table tbody tr:hover td{background:#f8fafc}.trash-company{width:180px;max-width:180px}
.trash-tools{flex-wrap:wrap}.trash-table td:last-child{display:flex;align-items:center;gap:8px}.trash-dialog p{margin:0;font-size:12px;line-height:1.6}.trash-dialog button{font-size:12px;padding:5px 9px;min-height:30px}
</style>
