<script setup lang="ts" generic="T extends object">
import { Checkbox } from '@vuetify/v0'
import { useResizeObserver } from '@vueuse/core'
import { computed, onActivated, onDeactivated, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import type { CSSProperties, VNode } from 'vue'
import type { RowId, TableColumn } from './data-table'

const props = defineProps<{
  label: string
  rows: readonly T[]
  columns: readonly TableColumn<T>[]
  rowKey: (row: T, index: number) => RowId
  selectable?: boolean
  resizable?: boolean
  height?: number
  emptyText?: string
}>()
const selected = defineModel<RowId[]>('selected', { default: () => [] })
type Cell = { row: T, index: number, column: TableColumn<T> }
defineSlots<{ empty?(): VNode[] } & { [K in `cell-${string}`]?: (props: Cell) => VNode[] }>()
const viewport = useTemplateRef('viewport')
const available = shallowRef(0)
const active = shallowRef(true)
function measure() {
  if (active.value && viewport.value) available.value = viewport.value.clientWidth
}
useResizeObserver(() => active.value ? viewport.value : null, measure)
onMounted(measure)
onActivated(() => { active.value = true; measure() })
onDeactivated(() => { active.value = false })

const customWidths = ref<Record<string, number>>({})
const selectionWidth = 44
const layout = computed(() => {
  const widths = props.columns.map(c => customWidths.value[c.key] ?? c.width)
  const initial = widths.reduce((sum, n) => sum + n, props.selectable ? selectionWidth : 0)
  const extra = Math.max(0, available.value - initial)
  const growIndex = props.columns.findIndex(c => c.grow && customWidths.value[c.key] === undefined)
  if (growIndex >= 0) widths[growIndex] = (widths[growIndex] ?? 0) + extra
  let left = props.selectable ? selectionWidth : 0
  let right = props.columns.reduce((sum, c, i) => sum + (c.fixed === 'right' ? widths[i] ?? 0 : 0), 0)
  return props.columns.map((column, i) => {
    const width = widths[i] ?? column.width
    const style: CSSProperties = { textAlign: column.align ?? 'left' }
    if (column.fixed === 'left') { style.left = left + 'px'; left += width }
    if (column.fixed === 'right') { right -= width; style.right = right + 'px' }
    return { column, style, width }
  })
})
const tableWidth = computed(() => layout.value.reduce((sum, c) => sum + c.width, props.selectable ? selectionWidth : 0))
const keys = computed(() => props.selectable ? props.rows.map(props.rowKey) : [])
const selection = computed(() => new Set(selected.value))
const chosen = computed(() => keys.value.filter(key => selection.value.has(key)).length)
watch(keys, ids => {
  const current = new Set(ids)
  const kept = selected.value.filter(key => current.has(key))
  if (kept.length !== selected.value.length) selected.value = kept
})
function toggle(key: RowId, checked: boolean) {
  const next = new Set(selected.value)
  if (checked) next.add(key)
  else next.delete(key)
  selected.value = [...next]
}
function value(row: T, column: TableColumn<T>) {
  return column.field ? String(row[column.field] ?? '') : ''
}
let drag: { id: number, key: string, x: number, width: number } | null = null
function start(event: PointerEvent, key: string, width: number) {
  if (event.button !== 0 || !(event.currentTarget instanceof HTMLElement)) return
  event.currentTarget.setPointerCapture?.(event.pointerId)
  drag = { id: event.pointerId, key, x: event.clientX, width }
}
function resize(key: string, width: number) { customWidths.value[key] = Math.max(48, Math.round(width)) }
function move(event: PointerEvent) {
  if (drag && event.pointerId === drag.id) resize(drag.key, drag.width + event.clientX - drag.x)
}
</script>

<template>
  <div ref="viewport" class="relative overflow-auto outline-none" tabindex="0" role="region" :aria-label="label"
    :style="{ height: height ? height + 'px' : '100%' }">
    <table class="data-table" :aria-label="label" :style="{ width: tableWidth + 'px' }">
      <colgroup><col v-if="selectable" :style="{ width: selectionWidth + 'px' }" />
        <col v-for="c in layout" :key="c.column.key" :style="{ width: c.width + 'px' }" />
      </colgroup>
      <thead><tr>
        <th v-if="selectable" class="sticky left-0 top-0 pinned" scope="col">
          <Checkbox.Root label="全选当前表格" class="table-check ui-focus" :disabled="keys.length === 0"
            :model-value="keys.length > 0 && chosen === keys.length" :indeterminate="chosen > 0 && chosen < keys.length"
            @update:model-value="selected = $event ? [...keys] : []"><span aria-hidden="true">{{ chosen ? (chosen === keys.length ? '✓' : '−') : '' }}</span></Checkbox.Root>
        </th>
        <th v-for="{ column, style, width } in layout" :key="column.key" scope="col" class="sticky top-0"
          :class="{ pinned: column.fixed }" :style="style" :title="column.label">
          {{ column.label }}
          <span v-if="resizable" class="resize ui-focus" role="separator" tabindex="0" aria-orientation="vertical"
            :aria-label="'调整' + column.label + '列宽'" :aria-valuenow="width" :aria-valuemin="48"
            @pointerdown.prevent="start($event, column.key, width)" @pointermove="move" @lostpointercapture="drag = null"
            @pointerup="drag = null" @pointercancel="drag = null"
            @keydown.left.prevent="resize(column.key, width - 8)" @keydown.right.prevent="resize(column.key, width + 8)" />
        </th>
      </tr></thead>
      <tbody><tr v-for="(row, index) in rows" :key="rowKey(row, index)">
        <td v-if="selectable" class="sticky left-0 pinned">
          <Checkbox.Root class="table-check ui-focus" :label="'选择第 ' + (index + 1) + ' 行'"
            :model-value="selection.has(rowKey(row, index))" @update:model-value="toggle(rowKey(row, index), $event === true)">
            <span aria-hidden="true">{{ selection.has(rowKey(row, index)) ? '✓' : '' }}</span>
          </Checkbox.Root>
        </td>
        <td v-for="{ column, style } in layout" :key="column.key" :class="{ 'sticky pinned': column.fixed }" :style="style" :title="value(row, column)">
          <slot :name="`cell-${column.key}`" :row="row" :index="index" :column="column">{{ value(row, column) }}</slot>
        </td>
      </tr><tr v-if="!rows.length"><td :colspan="columns.length + Number(!!selectable)" class="text-ink-soft"><slot name="empty">{{ emptyText || '暂无记录' }}</slot></td></tr></tbody>
    </table>
  </div>
</template>

<style scoped>
.data-table { table-layout:fixed; border-collapse:separate; border-spacing:0; font-size:13px; color:#1e293b }
td,th { border-bottom:1px solid #eef0f3; border-right:1px solid #f1f5f9; padding:7px 10px; height:38px; vertical-align:middle; white-space:nowrap; text-overflow:ellipsis; overflow:hidden }
th { z-index:2; height:36px; background:#f9fafb; color:#4b5563; font-size:12px; font-weight:600; border-bottom:1px solid #e2e8f0 }
td { background:white }
tr:hover td { background:#f0f6ff }
td.pinned { z-index:1 }
th.pinned { z-index:3 }
.resize { position:absolute; inset:0 0 0 auto; width:8px; cursor:col-resize; touch-action:none }
.data-table :deep(.table-check) { width:17px; height:17px; line-height:14px; border:1px solid #64748b; border-radius:3px; text-align:center }
.data-table :deep(.table-check[aria-checked=true]),.data-table :deep(.table-check[aria-checked=mixed]) { color:white; background:#2563eb }
</style>
