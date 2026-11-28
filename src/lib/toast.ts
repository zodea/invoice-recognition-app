// 轻量全局 toast：一次性的“操作结果/状态”用它短暂提示，自动消失，
// 不再常驻在固定操作区（issue #4）。
import { reactive } from "vue";

type ToastType = 'success' | 'error' | 'info' | 'warn';
interface ToastOptions {type?: ToastType; duration?: number; undo?: () => void; onDismiss?: () => void}
interface ToastItem extends ToastOptions { id:number; message:string; type:ToastType }
let seq = 0;
const timers = new Map<number, ReturnType<typeof setTimeout>>();
export const toastState = reactive<{items:ToastItem[]}>({ items: [] });

// type: success | error | info | warn ；duration<=0 表示不自动消失（需手动关）
export function toast(message: string, opts: ToastOptions = {}) {
  const { type = "success", duration = 4200, undo, onDismiss } = opts;
  const id = ++seq;
  toastState.items.push({ id, message: String(message ?? ""), type, undo, onDismiss });
  if (duration > 0) timers.set(id, setTimeout(() => dismissToast(id), duration));
  return id;
}

export const toastError = (m: string, o?: ToastOptions) => toast(m, { type: "error", duration: 6000, ...o });
export const toastInfo = (m: string, o?: ToastOptions) => toast(m, { type: "info", ...o });
export const toastWarn = (m: string, o?: ToastOptions) => toast(m, { type: "warn", duration: 5200, ...o });

export function toastUndo(message: string, undo: () => void, onDismiss?: () => void) {
  return toast(message, { duration: 8000, undo, onDismiss });
}

export function undoToast(id:number) {
  const item = toastState.items.find(item => item.id === id);
  if (!item?.undo) return;
  try { item.undo(); }
  catch (error) { toastError('撤销失败：' + (error instanceof Error ? error.message : error)); }
  finally { dismissToast(id); }
}

export function dismissToast(id:number) {
  const i = toastState.items.findIndex((t) => t.id === id);
  if (i < 0) return;
  clearTimeout(timers.get(id));
  timers.delete(id);
  const [item] = toastState.items.splice(i, 1);
  item?.onDismiss?.();
}
