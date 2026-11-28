import { effectScope, ref } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import { useDebouncedFilter } from '../../src/composables/useDebouncedFilter.ts'

afterEach(() => vi.useRealTimers())
it('筛选延迟合并输入，清空、提交与离开工作区均撤销旧计时器', async () => {
  vi.useFakeTimers()
  const query = ref<string | null>('原始值')
  const scope = effectScope()
  const result = scope.run(() => useDebouncedFilter(query))
  if (!result) throw Error('筛选器未初始化')
  query.value = '石'
  await vi.advanceTimersByTimeAsync(120)
  query.value = '石粉'
  await vi.advanceTimersByTimeAsync(120)
  expect(result.applied.value).toBe('原始值')
  await vi.advanceTimersByTimeAsync(60)
  expect(result.applied.value).toBe('石粉')
  query.value = '不会覆盖空值'
  query.value = ''
  expect(result.applied.value).toBe('')
  await vi.advanceTimersByTimeAsync(180)
  expect(result.applied.value).toBe('')
  query.value = '水泥'
  result.flush()
  expect(result.applied.value).toBe('水泥')
  query.value = null
  expect(result.applied.value).toBeNull()
  query.value = '离开前的输入'
  scope.stop()
  await vi.advanceTimersByTimeAsync(300)
  expect(result.applied.value).toBeNull()
})
