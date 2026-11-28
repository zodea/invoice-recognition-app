import { onBeforeUnmount, ref } from 'vue';

import type { ConfirmationRequest } from '../types/domain'

export function useConfirmation() {
  const confirmation = ref<ConfirmationRequest | null>(null);
  let resolveAnswer: ((accepted: boolean) => void) | null = null;
  function answerConfirmation(accepted: boolean) {
    const resolve = resolveAnswer;
    resolveAnswer = null;
    confirmation.value = null;
    resolve?.(accepted);
  }
  function requestConfirmation(title: string, message: string, confirmLabel = '确认删除') {
    if (resolveAnswer) return Promise.resolve(false);
    confirmation.value = { title, message, confirmLabel };
    return new Promise<boolean>(resolve => { resolveAnswer = resolve; });
  }
  onBeforeUnmount(() => answerConfirmation(false));
  return { confirmation, requestConfirmation, answerConfirmation };
}
