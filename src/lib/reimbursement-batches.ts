import { reactive } from 'vue';
import { appStorage, takeStoredJson } from './app-storage.ts';

export interface ReimbursementBatchGroup {
  buyer: string;
  sheetName: string;
  count: number;
  total: number;
  voucherSummary: string[];
}

export interface ReimbursementBatch {
  id: string;
  name: string;
  date: string;
  reimburser: string;
  templateId: string;
  attachmentPattern: string;
  recordKeys: string[];
  totalAmount: number;
  buyerGroups: ReimbursementBatchGroup[];
  splitByReadiness: boolean;
  status: 'active' | 'revoked';
  createdAt: string;
}

export type ReimbursementBatchInput = Omit<ReimbursementBatch, 'id' | 'status' | 'createdAt'>;

const storageKey = 'reimbursementBatches.v1';

function loadInitial(): ReimbursementBatch[] {
  try {
    const raw = takeStoredJson<unknown>(storageKey) ?? [];
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

export const reimbursementBatchStore = reactive<{ rows: ReimbursementBatch[] }>({
  rows: loadInitial(),
});

export function saveReimbursementBatches(rows: ReimbursementBatch[]) {
  appStorage.setItem(storageKey, JSON.stringify(rows));
  reimbursementBatchStore.rows = rows;
}

export function createReimbursementBatch(input: ReimbursementBatchInput): ReimbursementBatch {
  if (!input.name?.trim()) throw new Error('请填写批次名称');
  if (!input.recordKeys.length) throw new Error('批次至少包含一条记录');
  const id = 'rb_' + Array.from(crypto.getRandomValues(new Uint32Array(2)), v => v.toString(16).padStart(8, '0')).join('');
  const batch: ReimbursementBatch = {
    ...input,
    name: input.name.trim(),
    id,
    status: 'active',
    createdAt: new Date().toISOString(),
  };
  saveReimbursementBatches([batch, ...reimbursementBatchStore.rows]);
  return batch;
}

export function revokeReimbursementBatch(id: string): ReimbursementBatch | null {
  const target = reimbursementBatchStore.rows.find(row => row.id === id);
  if (!target) return null;
  const updated: ReimbursementBatch = { ...target, status: 'revoked' };
  saveReimbursementBatches(reimbursementBatchStore.rows.map(row => (row.id === id ? updated : row)));
  return updated;
}

export function deleteReimbursementBatch(id: string) {
  saveReimbursementBatches(reimbursementBatchStore.rows.filter(row => row.id !== id));
}
