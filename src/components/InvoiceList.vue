<script setup lang="ts">
import type { CurrentInvoice, InvoiceItem } from '../lib/invoice-ui-types.ts';
import { computed, defineAsyncComponent, nextTick, ref, watch, useTemplateRef } from 'vue';
import AppIcon from './AppIcon.vue';
import { selectInvoice } from '../invoiceStore.ts';
import { useConfirmation } from '../composables/useConfirmation.ts';

const props = defineProps<{
  id?: string;
  items: InvoiceItem[];
  activeId?: string;
  counts: Record<string, number>;
  search?: string;
}>();
const filter = defineModel<string>('filter', { required: true });
const emit = defineEmits<{
  'select-all': [];
  'select-none': [];
  invert: [];
  collapse: [];
  'update:search': [value: string];
  'flush-search': [];
}>();

const segments = [
  ['all', '全部'],
  ['pending', '待核'],
  ['issue', '异常'],
  ['ready', '就绪'],
] as const;

const rows = useTemplateRef('rows');
const pageSize = 30;
const ConfirmAction = defineAsyncComponent(() => import('./ConfirmAction.vue'));
const page = ref(0);
const pageCount = computed(() => Math.max(1, Math.ceil(props.items.length / pageSize)));
const visibleItems = computed(() => props.items.slice(page.value * pageSize, (page.value + 1) * pageSize));
const checkedCount = computed(() => props.items.filter(item => item.inv.include).length);
const { confirmation, requestConfirmation, answerConfirmation } = useConfirmation();

watch(pageCount, count => { page.value = Math.min(page.value, count - 1); });
watch(page, () => rows.value?.scrollTo({ top: 0 }), { flush: 'post' });
watch(() => props.activeId, async id => {
  const index = props.items.findIndex(item => item.inv.id === id);
  if (index < 0) return;
  page.value = Math.floor(index / pageSize);
  await nextTick();
  rows.value?.querySelector('[aria-pressed=true]')?.scrollIntoView({
    block: 'nearest',
    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
  });
}, { flush: 'post' });

async function setIncluded(invoice: CurrentInvoice, event: Event) {
  if (!(event.target instanceof HTMLInputElement)) return;
  const checked = event.target.checked;
  event.target.checked = invoice.include;
  if (checked && invoice.history?.entry?.reimbursement === '已报销' && !await requestConfirmation('可能重复报销', '这张发票已报销。仍要加入打印和汇总吗？', '加入')) return;
  invoice.include = checked;
  invoice.includeTouched = true;
}

function statusKind(item: InvoiceItem): { cls: string; icon: string } {
  if (item.inv.status === 'running') return { cls: 'run', icon: 'refresh' };
  if (item.inv.status === 'idle') return { cls: 'idle', icon: 'more' };
  if (item.status.tone === 'danger') return { cls: 'er', icon: 'close' };
  if (item.status.tone === 'warn') return { cls: 'wn', icon: 'alert' };
  return { cls: 'ok', icon: 'check' };
}
</script>

<template>
  <aside :id="id" class="card queue invoice-list" aria-label="票据列表">
    <div class="qh">
      <div class="row">
        <h3 style="font-size:14.5px;margin:0;font-weight:650">本批票据</h3>
        <span class="pill n">{{ items.length }} 张</span>
        <span class="sp1"></span>
        <button type="button" class="v4-btn g s" @click="emit('collapse')">收起</button>
      </div>
      <div class="segline" role="group" aria-label="票据状态筛选">
        <button
          v-for="[value, label] in segments"
          :key="value"
          type="button"
          :class="{ on: filter === value }"
          :aria-pressed="filter === value"
          @click="filter = value"
        >
          {{ label }} {{ counts[value] || 0 }}
        </button>
      </div>
      <div class="row" style="gap:8px">
        <input
          :value="search"
          type="search"
          class="in sr"
          style="height:34px"
          placeholder="搜索票号或公司"
          aria-label="搜索发票"
          @input="emit('update:search', ($event.target as HTMLInputElement).value)"
          @change="emit('flush-search')"
          @keydown.enter="emit('flush-search')"
        />
        <button
          type="button"
          class="v4-btn s ico"
          style="width:34px;height:34px;flex:none"
          title="全选 / 反选"
          aria-label="反选本批票据"
          @click="emit('invert')"
        >
          <AppIcon name="check" :size="15" />
        </button>
      </div>
    </div>

    <div ref="rows" class="ilist">
      <div v-if="!items.length" class="empty">没有符合条件的票据</div>
      <div
        v-for="item in visibleItems"
        :key="item.inv.id"
        class="irow"
        :class="{ on: activeId === item.inv.id }"
        :data-inv-list="item.inv.id"
        @click="selectInvoice(item.inv.id)"
      >
        <input
          type="checkbox"
          :checked="item.inv.include"
          :aria-label="`选择 ${item.inv.name} 用于打印`"
          @click.stop
          @change="setIncluded(item.inv, $event)"
        />
        <button
          type="button"
          class="irow-btn"
          :aria-pressed="activeId === item.inv.id"
          @click.stop="selectInvoice(item.inv.id)"
        >
          <div class="irow-top">
            <div class="nm" :title="item.inv.fields.seller || item.inv.name">{{ item.inv.fields.seller || item.inv.name }}</div>
            <b class="amt">{{ item.inv.fields.total === '' || item.inv.fields.total == null ? '—' : `¥${item.inv.fields.total}` }}</b>
          </div>
          <div class="mt">
            <span class="shrink-0 whitespace-nowrap">{{ item.inv.fields.date || '—' }}</span>
            <span class="irow-status" :title="item.status.label">
              <span class="st" :class="statusKind(item).cls" style="width:14px;height:14px;flex:none">
                <AppIcon :name="statusKind(item).icon" :size="9" />
              </span>
              <span class="truncate">{{ item.status.label }}</span>
            </span>
          </div>
        </button>
      </div>
    </div>

    <nav v-if="pageCount > 1" class="pager" style="padding:8px 14px;font-size:12px" aria-label="票据列表分页">
      <button type="button" class="v4-btn s" :disabled="page === 0" @click="page--">上一页</button>
      <span class="sp1 text-center mono" aria-live="polite">{{ page + 1 }} / {{ pageCount }}</span>
      <button type="button" class="v4-btn s" :disabled="page + 1 >= pageCount" @click="page++">下一页</button>
    </nav>

    <div class="pager" style="padding:10px 16px;font-size:12px">
      <span>已勾选 {{ checkedCount }} 张</span>
      <span class="sp1"></span>
      <button type="button" class="lnk" @click="emit('select-all')">全选</button>
      <button type="button" class="lnk" @click="emit('invert')">反选</button>
      <button type="button" class="lnk" @click="emit('select-none')">全不选</button>
    </div>

    <ConfirmAction v-if="confirmation" :request="confirmation" @answer="answerConfirmation" />
  </aside>
</template>

<style scoped>
.queue { min-height: 0; height: 100%; }
.qh { padding: 12px 12px 10px; border-bottom: 1px solid var(--bd2); display: flex; flex-direction: column; gap: 8px; flex: none; }
.qh :deep(.segline) { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 2px; padding: 2px; }
.qh :deep(.segline button) { font-size: 11px; padding: 0 2px; height: 27px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; justify-content: center; }
.ilist { flex: 1; overflow: auto; padding: 6px 8px; }
.irow {
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr);
  gap: 8px;
  align-items: center;
  padding: 8px 10px;
  border-radius: 10px;
  cursor: pointer;
  position: relative;
}
.irow + .irow { margin-top: 2px; }
.irow:hover { background: #f7f8fa; }
.irow.on { background: var(--a-s); }
.irow.on::before {
  content: "";
  position: absolute;
  left: 0;
  top: 10px;
  bottom: 10px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--a);
}
.irow-btn {
  min-width: 0;
  text-align: left;
  border: 0;
  background: transparent;
  padding: 0;
  cursor: pointer;
}
.irow-top { display: flex; align-items: baseline; gap: 6px; min-width: 0; }
.irow .nm { flex: 1; min-width: 0; font-size: 12.5px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--tx); }
.irow .amt { flex: none; font-variant-numeric: tabular-nums; font-size: 12.5px; color: var(--tx); }
.irow .mt { font-size: 11px; color: var(--tx3); display: flex; gap: 6px; margin-top: 3px; align-items: center; justify-content: space-between; min-width: 0; }
.irow-status { display: inline-flex; align-items: center; gap: 3px; min-width: 0; font-size: 10.5px; color: var(--tx3); }
.lnk { border: 0; background: transparent; padding: 0; color: var(--a); font-size: 12px; cursor: pointer; }
.lnk:hover { text-decoration: underline; }
</style>
