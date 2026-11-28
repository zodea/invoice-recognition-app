// @vitest-environment jsdom
import { mount } from '@vue/test-utils'
import { shallowRef, nextTick } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import UiDataTable from '../../src/components/ui/UiDataTable.vue'
import type { TableColumn } from '../../src/components/ui/data-table'

interface Row { id: string, name: string }
const columns: TableColumn<Row>[] = [
  { key: 'name', label: '材料', field: 'name', width: 120, fixed: 'left', grow: true },
  { key: 'action', label: '操作', width: 80, fixed: 'right' },
]
afterEach(() => vi.unstubAllGlobals())

it('保留可见行选择、固定列、宽度下限和自定义空态', async () => {
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: () => void) {}
    observe() { this.callback() }
    disconnect() {}
  })
  const rows = shallowRef<Row[]>([{ id: 'a', name: '石粉' }, { id: 'b', name: '水泥' }])
  const selected = shallowRef<string[]>([])
  const wrapper = mount({
    components: { UiDataTable },
    setup: () => ({ columns, rows, selected, rowKey: (row: Row) => row.id }),
    template: `<UiDataTable label="材料对比" :rows="rows" :columns="columns" :row-key="rowKey"
      v-model:selected="selected" selectable resizable><template #empty>请导入报价</template></UiDataTable>`,
  })
  try {
    await wrapper.get('[aria-label="选择第 1 行"]').trigger('click')
    expect(selected.value).toEqual(['a'])
    expect(wrapper.get('[aria-label="全选当前表格"]').attributes('aria-checked')).toBe('mixed')
    await wrapper.get('[aria-label="全选当前表格"]').trigger('click')
    expect(selected.value).toEqual(['a', 'b'])
    await wrapper.get('[aria-label="选择第 2 行"]').trigger('click')
    expect(selected.value).toEqual(['a'])
    const width = wrapper.get('[aria-label="调整材料列宽"]')
    await width.trigger('keydown', { key: 'ArrowLeft' })
    expect(width.attributes('aria-valuenow')).toBe('112')
    await width.trigger('keydown', { key: 'ArrowRight' })
    expect(width.attributes('aria-valuenow')).toBe('120')
    rows.value = []
    await nextTick()
    expect(selected.value).toEqual([])
    expect(wrapper.get('tbody').text()).toContain('请导入报价')
  } finally { wrapper.unmount() }
})
