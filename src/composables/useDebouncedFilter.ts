import { shallowRef, toValue, watch } from 'vue';

import type { Ref, ComputedRef } from 'vue'
// Clear immediately so reset and navigation see the entire list in the same tick.
export function useDebouncedFilter<T extends string | null | undefined>(source: Ref<T> | ComputedRef<T> | (() => T)) {
  const applied = shallowRef<T>(toValue(source));
  watch(source, (value, _, onCleanup) => {
    if (value === '' || value == null) { applied.value = value; return; }
    const timer = setTimeout(() => { applied.value = value; }, 180);
    onCleanup(() => clearTimeout(timer));
  }, { flush: 'sync' });
  function flush() { applied.value = toValue(source); }
  return { applied, flush };
}
