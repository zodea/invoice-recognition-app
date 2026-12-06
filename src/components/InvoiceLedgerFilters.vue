<script setup lang="ts">
import type { LedgerFilters, LedgerPreset } from '../lib/invoice-ui-types.ts'
defineSlots<{default():import('vue').VNode[]}>()
import { computed } from 'vue';

const props = defineProps<{presets:LedgerPreset[];counts:Record<string,number>;projects:string[];buyers:string[];buyerCounts:Record<string,number>;buyersConfigured?:boolean;hasFilters?:boolean}>();
const filters = defineModel<LedgerFilters>({ required: true });
const emit = defineEmits<{reset:[];scan:[];'apply-input':[]}>();
const dateShortcuts = [
  { label: '本月', months: 1, offset: 0 },
  { label: '本季度', months: 3, offset: 0 },
  { label: '上季度', months: 3, offset: -3 },
];
const currentPreset = computed(() => props.presets.find(({ key }) => key === filters.value.preset)?.key || 'all');
function dateText(date:Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}
function chooseDates({ months, offset }:{months:number;offset:number}) {
  const now = new Date();
  const month = Math.floor(now.getMonth() / months) * months + offset;
  filters.value.startDate = dateText(new Date(now.getFullYear(), month, 1));
  filters.value.endDate = dateText(new Date(now.getFullYear(), month + months, 0));
}
</script>

<template>
  <div class="flex min-w-0 flex-wrap items-center gap-1.5 px-3 pt-2" role="group" aria-label="快捷筛选">
    <button v-for="{ key, label } in presets" :key="key" type="button" class="ui-btn !rounded-full"
      :class="{ 'border-brand/25 bg-brand-soft text-brand-deep': currentPreset === key }"
      :aria-pressed="currentPreset === key" @click="filters.preset = key">
      {{ label }} <span class="ui-money text-xs">{{ counts[key] }}</span>
    </button>
  </div>
  <div class="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2" aria-label="台账筛选">
    <input v-model="filters.query" @change="emit('apply-input')" @keydown.enter="emit('apply-input')" type="search" class="ui-input w-62 max-w-full" aria-label="搜索台账" placeholder="销售方、票号、费用名或备注" />
    <select v-model="filters.accountBook" class="ui-input" aria-label="账本" @change="filters.preset = 'all'">
      <option value="all">全部账本</option><option value="project">工程公账</option><option value="personal">个人报销</option>
    </select>
    <select v-model="filters.project" class="ui-input w-39 max-w-full" aria-label="使用工地">
      <option value="">全部工地</option><option v-for="value in projects" :key="value">{{ value }}</option>
    </select>
    <select v-model="filters.buyer" class="ui-input w-39 max-w-full" aria-label="购买方">
      <option value="">全部购买方</option><option v-for="value in buyers" :key="value">{{ value }}</option>
    </select>
    <UiPopover label="更多筛选" class="w-[min(450px,94vw)] max-h-[min(75vh,530px)] overflow-auto">
          <div class="flex flex-col gap-3">
            <div class="flex flex-wrap gap-1.5">
              <button v-for="item in dateShortcuts" :key="item.label" type="button" class="ui-btn-sm" @click="chooseDates(item)">{{ item.label }}</button>
            </div>
            <div class="grid grid-cols-2 gap-2">
              <label class="ui-label">开票日期从<input v-model="filters.startDate" class="ui-input" type="date" /></label>
              <label class="ui-label">开票日期至<input v-model="filters.endDate" class="ui-input" type="date" :min="filters.startDate || undefined" /></label>
              <label class="ui-label">最小金额<input v-model="filters.min" @change="emit('apply-input')" @keydown.enter="emit('apply-input')" class="ui-input ui-money" type="number" step=".01" /></label>
              <label class="ui-label">最大金额<input v-model="filters.max" @change="emit('apply-input')" @keydown.enter="emit('apply-input')" class="ui-input ui-money" type="number" step=".01" /></label>
              <label class="ui-label">精确金额<input v-model="filters.amountQuery" @change="emit('apply-input')" @keydown.enter="emit('apply-input')" class="ui-input ui-money" inputmode="decimal" aria-label="按金额查询发票" /></label>
              <label class="ui-label">查询金额口径<select v-model="filters.amountField" class="ui-input"><option value="total">价税合计</option><option value="amount">不含税金额</option><option value="tax">税额</option></select></label>
              <label class="ui-label">抵税状态<select v-model="filters.selection" class="ui-input"><option value="all">全部</option><option value="selected">已抵税</option><option value="unselected">未勾选</option><option value="unknown">未知</option></select></label>
              <label class="ui-label">报销核对<select v-model="filters.reimbursement" class="ui-input"><option value="all">全部</option><option>未核对</option><option>已报销</option><option>未报销</option></select></label>
              <label class="ui-label">红字状态<select v-model="filters.red" class="ui-input"><option value="all">全部</option><option value="normal">正常有效蓝票</option><option value="red_credit">红字冲红票（负数）</option><option value="flushed">已被红冲蓝票（全额/部分）</option><option value="abnormal">红字锁定 / 作废异常</option></select></label>
              <label class="ui-label">原件<select v-model="filters.attachment" class="ui-input"><option value="all">全部</option><option value="yes">已关联</option><option value="no">未关联</option></select></label>
            </div>
            <InvoiceBuyerCheck compact v-model="filters.buyerCheck" :configured="buyersConfigured" :counts="buyerCounts" @scan="emit('scan')" />
            <label class="flex items-center gap-2 text-xs"><input v-model="filters.supplementOnly" type="checkbox" aria-label="仅看有附件" />仅看补充附件</label>
          </div>
        </UiPopover>
    <button v-if="hasFilters" type="button" class="ui-btn-ghost" @click="emit('reset')">重置全部条件</button>
    <slot />
  </div>
</template>
