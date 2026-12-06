import { allocationKind } from './payment-allocation.ts';
import { isMultiProject, projectExpenseRows } from './invoice-allocation.ts';

import { isExcludedFromEffectiveTotals } from './invoice-red-flush.ts';
import type { InvoiceFact, Ledger } from './invoice-domain.ts';
import type { AllocationInput } from './payment-allocation.ts';
export function expenseSummary(entries: (InvoiceFact & AllocationInput & {supplementOnly?:boolean})[], bySeller = false, options: {effectiveLedger?:Ledger, groupBy?:string, projectFilter?:string, allocationFilter?:string, resolveBuyer?: (name: string) => string, resolveProject?: (name: string) => string} = {}) {
  const { groupBy = 'combined', projectFilter = '', allocationFilter = '' } = options;
  const resolveProject = (name: string) => name && name !== '待分配' ? options.resolveProject?.(name) ?? name : name;
  const selectedProject = resolveProject(projectFilter);
  const map = new Map<string,{buyer:string,project:string,allocation:string,seller:string,cents:number,reimbursedCents:number,count:number}>();
  for (const entry of entries) {
    if (entry.supplementOnly || (options.effectiveLedger && isExcludedFromEffectiveTotals(entry, options.effectiveLedger).excluded)) continue;
    const allocation = allocationKind(entry);
    const multi = isMultiProject(entry);
    const parts = multi ? projectExpenseRows(entry) : [{ project: entry.project, total: Number(entry.total) || 0 }];
    const buyer = entry.buyer ? options.resolveBuyer?.(entry.buyer) ?? entry.buyer : '未归属公司';
    const seller = bySeller ? entry.seller || '未知厂家' : '全部厂家';
    const counted = new Set();
    for (const part of parts) {
      const site = resolveProject(part.project || '') || '未指定工地';
      if ((selectedProject && selectedProject !== site) || (allocationFilter && allocationFilter !== allocation)) continue;
      let project = groupBy === 'allocation' ? '' : site;
      if (groupBy === 'combined') project = multi || allocation === '指定工地' ? site : allocation;
      const kind = ['both', 'allocation'].includes(groupBy) ? allocation : '';
      const key = JSON.stringify([buyer, project, kind, seller]);
      const record = map.get(key) || { buyer, project, allocation: kind, seller, cents: 0, reimbursedCents: 0, count: 0 };
      const cents = Math.round(Number(part.total ?? 0) * 100);
      record.cents += cents;
      if (entry.reimbursement === '已报销') record.reimbursedCents += cents;
      if (!counted.has(key)) { record.count++; counted.add(key); }
      map.set(key, record);
    }
  }
  return [...map.values()].map(record => ({ ...record, total: record.cents / 100, reimbursed: record.reimbursedCents / 100 }));
}
