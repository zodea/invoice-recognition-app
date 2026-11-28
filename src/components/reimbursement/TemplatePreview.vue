<script setup lang="ts">
import { computed } from 'vue'
import type { Sheet } from '../../lib/reimbursement-export/plan'
import { columnPixels, displayValue, total } from '../../lib/reimbursement-export/plan'
import { supplementary } from '../../lib/reimbursement-export/template'
import type { Column, Field, ReimbursementTemplate } from '../../types/reimbursement'

const props = defineProps<{ sheet: Sheet, template: ReimbursementTemplate }>()
const emit = defineEmits<{ resize: [field: Field, width: number] }>()
const border = computed(() => {
  const line = props.template.borderStyle
  return (line === 'medium' ? '2px' : '1px') + ' ' + (line === 'dashed' || line === 'dotted' ? line : 'solid') + ' ' + props.template.colors.border
})
const width = computed(() => props.sheet.columns.reduce((sum, c) => sum + columnPixels(c.wch), 0))
let drag: { pointerId: number, start: number, width: number, field: Field } | undefined
function start(event: PointerEvent, column: Column) {
  if (event.button !== 0 || !(event.currentTarget instanceof HTMLElement)) return
  event.preventDefault()
  event.currentTarget.setPointerCapture(event.pointerId)
  drag = { pointerId: event.pointerId, start: event.clientX, width: column.wch, field: column.field }
}
function resize(field: Field, width: number) { emit('resize', field, Math.min(255, Math.max(3, Math.round(width * 10) / 10))) }
function move(event: PointerEvent) {
  if (drag?.pointerId === event.pointerId) resize(drag.field, drag.width + (event.clientX - drag.start) / 7)
}
</script>
<template>
  <div class="overflow-auto rounded border border-line" tabindex="0" aria-label="当前批次样表">
    <table :aria-label="sheet.name" class="sample bg-white text-black" :style="{width: width+'px', fontFamily: sheet.page.font, fontSize: sheet.page.size+'pt', whiteSpace: sheet.page.wrap ? 'pre-wrap' : 'nowrap'}">
      <colgroup><col v-for="column in sheet.columns" :key="column.field" :style="{width: columnPixels(column.wch)+'px'}"></colgroup>
      <thead>
        <tr :style="{height:sheet.page.titleHeight+'pt'}">
          <th :colspan="sheet.merge" :style="{fontFamily:sheet.page.titleFont,fontSize:sheet.page.titleSize+'pt',fontWeight:sheet.page.titleBold?700:400}">{{ sheet.title }}</th>
          <td v-if="sheet.columns.length>sheet.merge" :colspan="sheet.columns.length-sheet.merge"></td>
        </tr>
        <tr :style="{height:sheet.page.headerHeight+'pt'}"><th v-for="c in sheet.columns" :key="c.field" scope="col" class="relative" :style="{border,background:supplementary.has(c.field)?template.colors.extra:template.colors.header}">
          {{ c.label }}
          <span role="separator" tabindex="0" aria-orientation="vertical" :aria-label="'调整'+c.label+'列宽'" :aria-valuenow="c.wch" :aria-valuemin="3" :aria-valuemax="255"
            class="absolute inset-y-0 right-0 w-2 cursor-col-resize touch-none hover:bg-blue-500/40 focus:bg-blue-500/40"
            @pointerdown="start($event,c)" @pointermove="move" @lostpointercapture="drag=undefined"
            @keydown.left.prevent="resize(c.field,c.wch-1)" @keydown.right.prevent="resize(c.field,c.wch+1)" />
        </th></tr>
      </thead>
      <tbody><tr v-for="(row,index) in sheet.rows.slice(0,8)" :key="index" :style="{height:row.height+'pt'}">
        <td v-for="c in sheet.columns" :key="c.field" :style="{border,textAlign:c.align,background:row.flagged.includes(c.field)?template.colors.problem:undefined}">
          <span :title="c.field==='attachment'?row.links.join('\n'):undefined" :style="c.field==='attachment' && row.links.length ? {color:template.colors.link,textDecoration:template.underline?'underline':'none'} : {}">{{ displayValue(row.values[c.field],c) }}</span>
        </td>
      </tr></tbody>
      <tfoot><tr :style="{height:sheet.page.totalHeight+'pt'}"><td v-for="(c,i) in sheet.columns" :key="c.field" class="font-bold"
        :style="{textAlign:c.align}">{{ sheet.sumFields.includes(c.field)?displayValue(total(sheet,c),c):i===0?(sheet.sumFields.length?'合计':'不计入费用'):'' }}</td></tr>
        <template v-if="sheet.signature"><tr v-for="label in ['制表人','签收人']" :key="label" :style="{height:sheet.page.totalHeight+'pt'}"><td :colspan="sheet.columns.length">{{label}}：　　　　　　　　　日期：</td></tr></template>
      </tfoot>
    </table>
  </div>
  <p class="mt-2 text-xs text-ink-secondary">显示前 {{Math.min(8,sheet.rows.length)}} 行，共 {{sheet.rows.length}} 行。合计包含本表全部明细。</p>
</template>
<style scoped>
.sample { table-layout: fixed; border-collapse: collapse; }
.sample :is(td,th) { overflow: hidden; overflow-wrap: anywhere; padding: 0 3px; vertical-align: middle; }
</style>
