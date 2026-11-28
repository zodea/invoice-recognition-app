import { useDebounceFn } from '@vueuse/core'
import { onScopeDispose, shallowRef, toValue, watch } from 'vue'
import type { MaybeRefOrGetter } from 'vue'

// 清空或显式提交立即生效，防止随后到达的旧查询覆盖当前结果。
export function useDebouncedFilter<T extends string | null | undefined>(source: MaybeRefOrGetter<T>) {
  const applied = shallowRef<T>(toValue(source))
  const applyLater = useDebounceFn((value: T) => { applied.value = value }, 180)
  function flush() {
    applyLater.cancel()
    applied.value = toValue(source)
  }
  watch(() => toValue(source), value => {
    if (value === '' || value == null) flush()
    else void applyLater(value)
  }, { flush: 'sync' })
  onScopeDispose(applyLater.cancel, true)
  return { applied, flush }
}
