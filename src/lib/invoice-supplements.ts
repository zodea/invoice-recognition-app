import type { InvoiceFact, Ledger, SupplementInput, InvoiceSupplement, SupplementPorts } from './invoice-domain.ts'
import { appStorage } from './app-storage.ts';
import {parseInvoiceFilename} from './invoice-filename.ts';
import {standaloneDocumentType} from './document-kind.ts';
const normalize=(value:unknown)=>String(value||'').normalize('NFKC').replace(/\s/g,'');
export const supplementStorageKey='invoiceSupplements.v1';
export function supplementType(fields: InvoiceFact={}) {
 return [fields.attachmentType,fields.docType,fields.type].find(value=>['行程单','快递邮寄明细','邮寄明细','寄件明细','快递明细','行程及费用明细','付款凭证附件'].includes(value || ''))||'';
}
export function readInvoiceSupplements(storage=appStorage):InvoiceSupplement[] {
 const cached=storage?.takeParsedItem?.(supplementStorageKey);
 const records:unknown=cached!==undefined ? cached : JSON.parse(storage?.getItem(supplementStorageKey)||'[]');
 if(!Array.isArray(records) || records.some(row=>!row || typeof row.hash!=="string" || !row.hash || !row.fields || typeof row.fields!=="object" || Array.isArray(row.fields)))throw new Error('附件索引异常，请先检查本地备份');
 return records;
}
export function writeInvoiceSupplements(records: InvoiceSupplement[],storage=appStorage){storage.setItem(supplementStorageKey,JSON.stringify(records));}
export function searchSupplementInvoices(ledger: Ledger, query: string) {
 const term=normalize(query).toLowerCase();
 return Object.entries(ledger).filter(([key,entry]) =>
   !standaloneDocumentType(entry) && !supplementType(entry) &&
   [key,entry.number,entry.seller,entry.buyer,entry.date,entry.total].some(value =>
     String(value ?? '').normalize('NFKC').replace(/\s/g,'').toLowerCase().includes(term)))
   .map(([key,entry])=>({...entry,key}));
}
const TRAVEL_KEYWORDS = /客运|出租|网约|行程|打车|滴滴|曹操|优行|如约|如祺|享道|首汽|高德|出行|运输|交通|高速|路桥|通行|车费|机票|航空|铁路|火车|动车|高铁|车票|差旅/i;
export function canPairWithItinerary(entry: InvoiceFact = {}) {
 if (entry.docType === '医疗票据') return false;
 const hay = [entry.category, entry.service, entry.purpose, entry.seller, entry.type, entry.docType, entry.remark, ...(entry.details || []).map(d => d.service)].filter(Boolean).join(' ');
 return TRAVEL_KEYWORDS.test(hay);
}
export function supplementInvoiceCandidates(doc: SupplementInput,ledger: Ledger) {
 const fields=doc.fields||{},fallback=parseInvoiceFilename(doc.name ?? ""),seller=normalize(fields.seller||fallback.seller),date=fields.date||fallback.date;
 const amount=fields.total!==''&&fields.total!=null?fields.total:fallback.total;
 const isItinerary = supplementType(fields)==='行程单';
 // Require an explicit invoice-number label. A bare trip or order number is not evidence of a match.
 const raw=String(doc.rawText||'').normalize('NFKC');
 const labeled=raw.match(/发\s*票\s*号\s*码\s*[:：]?\s*(\d(?:[ \t]*\d){7,24})(?![ \t]*\d)/);
 const tripBrand = isItinerary && (raw+' '+doc.name).match(/滴滴|曹操|如祺|享道|首汽约车/)?.[0];
 const related=normalize(fields.relatedInvoiceNumber||fields.invoiceNumber||labeled?.[1]);
 return Object.entries(ledger).filter(([,e])=>!standaloneDocumentType(e)&&!supplementType(e)).flatMap(([key,entry])=>{
  const sameNumber=!!related&&related===String(entry.number||key);
  const sameDate=!!date&&date===entry.date;
  const known=amount!==''&&amount!=null&&entry.total!==''&&entry.total!=null&&Number.isFinite(Number(amount))&&Number.isFinite(Number(entry.total));
  const sameTotal=known&&Math.round(Number(amount)*100)===Math.round(Number(entry.total)*100);
  const sameSeller=!!seller&&seller===normalize(entry.seller);
  if(isItinerary && !sameNumber && !sameSeller && !canPairWithItinerary(entry))return [];
  const sameBuyer=!!fields.buyer&&normalize(fields.buyer)===normalize(entry.buyer);
  const buyerConflict=!!fields.buyer&&!!entry.buyer&&!sameBuyer;
  const samePlatform = !!tripBrand && !seller && normalize(entry.seller).includes(tripBrand);
  const sameTransaction = sameDate && sameTotal && (sameSeller || samePlatform);
  const conflict = (sameNumber && known && !sameTotal) || ((sameNumber || sameTransaction) && buyerConflict);
  const strong = !conflict && (related ? sameNumber : sameTransaction);
  if(!sameNumber&&!sameTotal&&!sameDate)return [];
  return [{entry:{...entry,key},strong,conflict,score:(sameNumber?20:0)+(sameTotal?4:0)+(sameDate?2:0)+(sameSeller?3:0)+(sameBuyer?1:0),hint:conflict?'关联票号存在，但金额或购买方冲突':sameNumber?'关联发票号码一致':strong?(sameSeller?'日期、金额、销售方一致':'行程平台、日期、金额一致'):sameDate&&sameTotal?'日期金额一致，需确认销售方':sameTotal?'仅金额一致，需进一步核对':'仅日期一致，需进一步核对'}];
 }).sort((a,b)=>b.score-a.score);
}
export function supplementLedgerKeys(record: InvoiceSupplement) {
 const keys = record.ledgerKey ? [record.ledgerKey] : [];
 if (supplementType(record.fields) === '付款凭证附件') keys.push(...(record.ledgerKeys ?? []));
 return [...new Set(keys)];
}
const pendingLinks = new Map<string, Promise<InvoiceSupplement>>();
export async function linkInvoiceSupplement(record: InvoiceSupplement, key: string, ports: SupplementPorts): Promise<InvoiceSupplement> {
 const pending = pendingLinks.get(record.hash);
 if (pending) {
   // Re-read both indexes when another copy of this original finishes linking.
   await pending.catch(() => {});
   return linkInvoiceSupplement(record, key, ports);
 }
 const saving = appendSupplementLink(record, key, ports);
 pendingLinks.set(record.hash, saving);
 try { return await saving; }
 finally { pendingLinks.delete(record.hash); }
}
async function appendSupplementLink(record: InvoiceSupplement,key: string,ports: SupplementPorts) {
 const existing=ports.getRecords().find(r=>r.hash===record.hash) ?? record;
 const shared = supplementType(existing.fields) === '付款凭证附件';
 const keys = supplementLedgerKeys(existing);
 if (keys.includes(key)) return existing;
 if (!shared && keys.length) throw new Error('此附件已关联其他发票');
 const ledger=ports.getLedger(),entry=ledger[key];
 if(!entry||standaloneDocumentType(entry)||supplementType(entry))throw new Error('主发票不存在，请先保存主票');
 if (!shared) {
   const prior=Object.entries(ledger).find(([otherKey,value])=>otherKey!==key&&value.supplementHashes?.includes(record.hash));
   if(prior)throw new Error('该附件已经关联发票 '+(prior[1].number||prior[0])+'，不能重复关联');
 }
 const file=await ports.getOriginal('supplement:'+record.hash);if(!file)throw new Error('附件原件不存在，请重新保存');
 await ports.append(key,file,{hash:record.hash,type:supplementType(existing.fields)||'附属明细',date:existing.fields.date||'',total:existing.fields.total});
 const current=ports.getLedger();if(!current[key])throw new Error('主票已被删除，附件仍保留待匹配');
 const latest = ports.getRecords().find(r => r.hash === record.hash) ?? existing;
 const latestKeys = supplementLedgerKeys(latest);
 if (!shared && latestKeys.some(other => other !== key)) throw new Error('此附件已关联其他发票');
 const linked = { ...latest, ledgerKey: latest.ledgerKey || key,
   ...(shared ? { ledgerKeys: [...new Set([...latestKeys, key])] } : {}),
   manualUnlinked:false, matchedBy:record.matchedBy||'用户确认关联', linkedAt:new Date().toISOString() };
 ports.saveLedger({...current,[key]:{...current[key],supplementHashes:[...new Set([...(current[key].supplementHashes||[]),record.hash])]}});
 try { ports.saveRecords(ports.getRecords().map(r=>r.hash===record.hash?linked:r)); }
 catch (error) { ports.saveLedger(current); throw error; }
 return linked;
}
export function unlinkInvoiceSupplement(record: InvoiceSupplement, ports: Pick<SupplementPorts, 'getRecords' | 'saveRecords' | 'getLedger' | 'saveLedger'>, targetKey?: string) {
 record = ports.getRecords().find(r => r.hash === record.hash) ?? record;
 const key = targetKey ?? record.ledgerKey;
 const keys = supplementLedgerKeys(record);
 if (!key || !keys.includes(key)) return;
 const ledger = ports.getLedger(), entry = ledger[key];
 const remaining = keys.filter(other => other !== key);
 const next = { ...record, ledgerKey: remaining[0] ?? '',
   ...(supplementType(record.fields) === '付款凭证附件' ? { ledgerKeys: remaining } : {}),
   ...(!remaining.length ? { matchedBy: '', linkedAt: '', manualUnlinked: true } : {}),
   previousLedgerKeys: [...new Set([...(record.previousLedgerKeys || []), key])] };
 if (entry) ports.saveLedger({ ...ledger, [key]: { ...entry, supplementHashes: (entry.supplementHashes || []).filter(hash => hash !== record.hash) } });
 try { ports.saveRecords(ports.getRecords().map(item => item.hash === record.hash ? next : item)); }
 catch (error) { if (entry) ports.saveLedger(ledger); throw error; }
}
export function visibleInvoiceSupplements<T extends {hash?:string}>(supplements: T[], ledgerKey: string, records: InvoiceSupplement[]) {
 const hidden = new Set(records.filter(record => !supplementLedgerKeys(record).includes(ledgerKey) && record.previousLedgerKeys?.includes(ledgerKey)).map(record => record.hash));
 return supplements.filter(supplement => !supplement.hash || !hidden.has(supplement.hash));
}
export function uniqueSupplementMatch(doc: SupplementInput, ledger: Ledger) {
 const candidates=supplementInvoiceCandidates(doc,ledger);
 const strong=candidates.filter(candidate=>candidate.strong);
 return strong.length===1 && !candidates.some(candidate=>candidate.conflict) ? strong[0] : null;
}
export async function reconcileInvoiceSupplements(ports: SupplementPorts) {
 let linked=0,failed=0;
 for(const record of [...ports.getRecords()].filter(r=>!r.ledgerKey&&!r.manualUnlinked)){
  const ledger=ports.getLedger();
  const match=uniqueSupplementMatch(record,ports.getMatchLedger?.() || ledger);
  if(!match || !ledger[match.entry.key])continue;
  try{await linkInvoiceSupplement({...record,matchedBy:match.hint},match.entry.key,ports);linked++;}catch{failed++;}
 }
 return {linked,failed,pending:ports.getRecords().filter(r=>!r.ledgerKey).length};
}
export async function saveInvoiceSupplement(doc: SupplementInput,ports: SupplementPorts,{reconcile=true}={}) {
 if(!doc.file)throw new Error('缺少附件原件');
 if(!supplementType(doc.fields))throw new Error('请确认附件类型');
 const hash=await ports.hashFile(doc.file);let record=ports.getRecords().find(r=>r.hash===hash);
 if(!record){
  await ports.saveOriginal('supplement:'+hash,doc.file);
  record=ports.getRecords().find(r=>r.hash===hash);
  if(!record){record={hash,name:doc.name||doc.file.name||'票据附件',relativePath:doc.file.webkitRelativePath||doc.file.name,fields:{...doc.fields},rawText:doc.rawText||'',ledgerKey:'',savedAt:new Date().toISOString()};ports.saveRecords([...ports.getRecords(),record]);}
 }else if(!record.ledgerKey){
  const updated={...record,fields:{...record.fields,...doc.fields},rawText:doc.rawText||record.rawText};ports.saveRecords(ports.getRecords().map(r=>r.hash===hash?updated:r));
 }
 if(reconcile) await reconcileInvoiceSupplements(ports);
 record=ports.getRecords().find(r=>r.hash===hash);
 if (!record) throw Error('附件记录已经移除');
 return {record,candidates:supplementInvoiceCandidates(record,ports.getLedger())};
}
