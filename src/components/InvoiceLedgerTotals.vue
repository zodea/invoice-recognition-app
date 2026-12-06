<script setup lang="ts">
import type { computeEffectiveLedgerTotals } from '../lib/invoice-red-flush.ts'
import { computed } from 'vue';
import { formatMoney } from '../lib/format.ts';
import { toChineseUpper } from '../lib/chinese-money.ts';

const props = defineProps<{totals:ReturnType<typeof computeEffectiveLedgerTotals>;count:number;project?:string;projectTotal?:number}>();
const effectiveCount = computed(() => props.count - props.totals.excludedCount);
const items = computed(() => ([
  ['amount', '不含税金额'], ['tax', '税额'],
  ['total', props.project ? '整票价税合计' : '价税合计'], ['validTax', '有效抵扣税额'],
] as const).map(([key, name]) => ({
  name, value: props.totals.effective[key], count: props.totals.effective[`${key}Count`],
  gross: props.totals.gross[key], grossCount: props.totals.gross[`${key}Count`],
})));
</script>

<template>
    <p class="px-3 pb-1 text-xs font-semibold">有效净额 <span v-if="totals.excludedCount" class="font-normal text-ink-soft">已剔除 {{ totals.excludedCount }} 张</span></p>
    <dl class="grid grid-cols-2 lg:grid-cols-4 gap-2 px-3 pb-2" aria-label="筛选结果金额汇总">
      <div v-for="item in items" :key="item.name" class="min-w-0 rounded-md border border-line bg-surface px-2.5 py-1.5">
        <dt class="truncate text-[11.5px] text-ink-soft">{{ item.name }}</dt>
        <dd class="flex items-baseline gap-2">
          <UiTooltip v-if="item.count || (!effectiveCount && item.grossCount)" :label="item.name" :text="toChineseUpper(item.value)" :delay="150" class="ui-money min-w-0 truncate text-base font-semibold">{{ formatMoney(item.value) }}</UiTooltip>
          <span v-else class="text-base text-ink-soft">—</span>
          <small v-if="item.count < effectiveCount" class="whitespace-nowrap text-warn">{{ effectiveCount - item.count }} 张缺失</small>
        </dd>
        <dd v-if="totals.hasDifference || totals.excludedCount" class="ui-money text-xs text-ink-secondary">账面原始合计 {{ item.grossCount ? formatMoney(item.gross) : '—' }}</dd>
      </div>
    </dl>
  <p v-if="project" class="px-3 pb-2 text-xs text-ink-secondary">{{ project }}分配金额 <strong class="ui-money">{{ formatMoney(projectTotal) }}</strong></p>
</template>
