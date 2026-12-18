<script setup lang="ts">
import { UiModal } from './ui/modal'
import { errorText } from '../lib/invoice-ui-types.ts'
import { accountBookLabels, type AccountBook } from '../lib/account-book.ts'
import type { KeyedInvoice } from '../lib/invoice-ui-types.ts'
import { computed, ref } from 'vue';
import { invoiceActions, invoiceStore } from '../invoiceStore.ts';
import { directory } from '../lib/expense-directory.ts';
import { isMultiProject, withProjectAllocation } from '../lib/invoice-allocation.ts';

const props = defineProps<{action:string;entries:KeyedInvoice[]}>();
const emit = defineEmits<{close:[];saved:[message:string]}>();
const changingProject = computed(() => props.action === 'project');
const changingBook = computed(() => props.action === 'book');
const book = ref<AccountBook>('project');
const project = ref('');
const today = new Date();
const date = ref([today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')].join('-'));
const message = ref('');
const eligible = computed(() => props.entries.filter(entry => !isMultiProject(entry)));
function submit() {
  message.value = '';
  try {
    if (changingBook.value) {
      const changed = invoiceActions.setInvoiceAccountBook(props.entries.map(entry => entry.key), book.value);
      emit('saved', '已将 ' + changed + ' 张发票设为' + accountBookLabels[book.value] + '。');
    } else if (changingProject.value) {
      const review = eligible.value.map(entry => {
        const { allocation, projectAllocations } = withProjectAllocation(entry, { mode: 'single', project: project.value });
        return { id: entry.key, kind: 'invoice' as const, targetKey: entry.key, canApply: true, fingerprint: JSON.stringify(invoiceStore.ledger[entry.key] ?? entry),
          patch: { project: project.value, allocation, projectAllocations } };
      });
      const result = invoiceActions.applyAssignmentImport(review, review.map(entry => entry.id));
      emit('saved', '已调整 ' + result.invoicesUpdated + ' 张发票的工地。');
    } else {
      const result = invoiceActions.markReimbursedBatch(props.entries.map(entry => entry.key), date.value);
      emit('saved', '已标记 ' + result.marked + ' 张，原已报销 ' + result.already + ' 张，记录已移除 ' + result.missing + ' 张。');
    }
  } catch (error) { message.value = errorText(error); }
}
</script>

<template>
  <UiModal.Root :model-value="true" @update:model-value="value => { if (!value) emit('close'); }">
    
      
      <UiModal.Content class="ui-dialog z-61 flex max-h-[88dvh] w-[min(420px,94vw)] flex-col overflow-hidden p-0">
        <header class="shrink-0 flex items-center justify-between gap-2 border-b border-line bg-panel px-4 py-3">
          <UiModal.Title class="text-base font-semibold">{{ changingBook ? '划分账本' : changingProject ? '批量改工地' : '批量标记已报销' }}</UiModal.Title>
          <UiModal.Close class="ui-btn-sm">关闭</UiModal.Close>
        </header>
        <div class="min-h-0 flex-1 overflow-y-auto p-4">
          <UiModal.Description class="mb-3 mt-0 text-xs text-ink-secondary">
            {{ changingBook ? '已选择 ' + entries.length + ' 张发票。' : changingProject ? '可更新 ' + eligible.length + ' 张。' + (eligible.length < entries.length ? '已有多工地分摊的 ' + (entries.length - eligible.length) + ' 张需进入详情逐张调整。' : '') : '为 ' + entries.length + ' 张所选发票登记报销日期。' }}
          </UiModal.Description>
          <form class="grid gap-3" @submit.prevent="submit">
            <label v-if="changingBook" class="ui-label">目标账本<select v-model="book" class="ui-input"><option value="project">设为工程公账</option><option value="personal">设为个人报销</option></select></label>
            <label v-else-if="changingProject" class="ui-label">目标工地<select v-model="project" class="ui-input" required><option value="">选择工地</option><option v-for="name in directory.projects" :key="name">{{ name }}</option></select></label>
            <label v-else class="ui-label">报销日期<input v-model="date" class="ui-input" type="date" required /></label>
            <p v-if="message" class="text-xs text-danger" role="alert">{{ message }}</p>
            <footer class="flex justify-end gap-2">
              <UiModal.Close class="ui-btn">取消</UiModal.Close>
              <button type="submit" class="ui-btn-primary" :disabled="invoiceStore.savingIntake || (changingProject ? !project || !eligible.length : !changingBook && !date)">确认</button>
            </footer>
          </form>
        </div>
      </UiModal.Content>
    
  </UiModal.Root>
</template>
