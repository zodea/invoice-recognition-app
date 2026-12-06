import { computed, toValue } from 'vue';
import { directory } from '../lib/expense-directory.ts';
import { createBuyerChecker } from '../lib/invoice-buyer-check.ts';

import type { MaybeRefOrGetter } from 'vue'
import type { InvoiceFact } from '../lib/invoice-domain'

export const directoryBuyerChecker = computed(() => createBuyerChecker(directory.buyers, directory.aliases));

export function useBuyerCheck(entries: MaybeRefOrGetter<readonly InvoiceFact[]>) {
  const configured = computed(() => directory.buyers.some(name => String(name).trim()));
  const counts = computed(() => {
    const result = { missing: 0, unmatched: 0 };
    for (const entry of toValue(entries)) {
      const status = directoryBuyerChecker.value(entry);
      if (status === 'missing' || status === 'unmatched') result[status]++;
    }
    return { ...result, issues: result.missing + result.unmatched };
  });
  return { checker: directoryBuyerChecker, configured, counts };
}
