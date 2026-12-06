import type { ArchiveAlias } from './expense-types.ts';
import { normalizeEntityName, resolveArchiveAlias } from './entity-resolver.ts';
import { standaloneDocumentType } from './document-kind.ts';

export const buyerCheckLabels = {
  missing: '购买方未填写',
  unmatched: '购买方不在档案中',
  matched: '已匹配购买方档案',
  exempt: '无需购买方',
  unconfigured: '请先添加购买方档案',
};

export function normalizeBuyerName(value: unknown) {
  return normalizeEntityName(value);
}

export function createBuyerChecker(buyers: readonly string[] = [], aliases: readonly ArchiveAlias[] = []) {
  const names = new Set(buyers.map(normalizeBuyerName).filter(Boolean));
  return (entry: import('./invoice-domain.ts').InvoiceFact = {}) => {
    if (standaloneDocumentType(entry)) return 'exempt';
    if (!names.size) return 'unconfigured';
    const buyer = normalizeBuyerName(resolveArchiveAlias('buyers', entry.buyer || '', { buyers, aliases }));
    if (!buyer) return 'missing';
    return names.has(buyer) ? 'matched' : 'unmatched';
  };
}

export function matchesBuyerCheck(status: string, filter: string) {
  if (filter === 'all') return true;
  if (filter === 'issues') return status === 'missing' || status === 'unmatched';
  return status === filter;
}
