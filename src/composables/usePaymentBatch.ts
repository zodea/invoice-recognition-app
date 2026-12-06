import {computed,ref,shallowReactive,shallowRef,watch} from 'vue';
import {recognizePaymentEvidenceFile} from '../lib/payment-evidence-import.ts';
import {paymentFilenameDraft} from '../lib/invoice-filename.ts';
import {hasFastOcr,yieldToBackground} from '../lib/ocr.ts';
import {moneyCents} from '../lib/invoice-allocation.ts';
import {fileHash} from '../lib/file-utils.ts';
import {reviewPaymentImport,createPaymentEvidenceMatcher} from '../lib/payment-reconciliation.ts';
import {planPaymentAttachments} from '../lib/payment-batch-matching.ts';
import {suggestedEvidenceKind} from '../lib/payment-attachments.ts';
import {checkReimbursementEligibility} from '../lib/bookkeeping.ts';

import type { EvidenceFields, PaymentCandidate, PaymentRow } from '../lib/payment-types.ts'

export interface BatchEvidence extends PaymentCandidate {
  fields: EvidenceFields & Pick<PaymentRow, 'payer' | 'paymentMethod' | 'purpose'>, paths: string[], hash: string, warnings: string[], duplicateHint?: string
  filenameDraft?: NonNullable<ReturnType<typeof paymentFilenameDraft>>
}
interface SourceFile { file: File, path: string }
interface Task extends SourceFile { state: string, detail: string }
interface Job { task: Task, index: number }
export interface EvidenceChoice { index: number, kind: string, omit: number[], reason?: string, manual?: Record<number,boolean> }
export interface PaymentBatchEntry {
  existing: boolean, record: PaymentRow, attachments: {candidate: BatchEvidence, kind: string, omit: number[]}[]
}
interface BatchEmit {
  (event: 'evidence', value: BatchEvidence[]): void
  (event: 'error', message: string): void
  (event: 'commit', value: PaymentBatchEntry[]): void
}

function evidenceDraft(item: BatchEvidence): PaymentRow {
 const { fields, filenameDraft } = item;
 return {
  id: 'evidence:' + item.hash, date: fields.date || filenameDraft?.date || '',
  seller: fields.seller || filenameDraft?.seller || '',
  total: fields.total === '' || fields.total == null ? filenameDraft?.total ?? '' : fields.total,
  payer: fields.payer || '', paymentMethod: fields.paymentMethod || '银行转账', project: '',
  purpose: fields.purpose || item.file.name.replace(/\.[^.]+$/, ''), source: item.file.name,
  recordType: '凭证直传', reimbursement: '未报销', evidenceConfirmed: false,
 };
}

function evidenceKindFor(rowId: string, item: PaymentCandidate) {
 const kind = suggestedEvidenceKind(item);
 if (rowId === 'evidence:' + item.hash && kind === '其他附件' && item.fields?.direction !== 'income' && !['failed','pending'].includes(item.fields?.paymentStatus || ''))
  return '付款凭证';
 return kind;
}

export function usePaymentBatch(props: { existingRows: PaymentRow[], period: string, saving: boolean },emit: BatchEmit){
 const records=ref<PaymentRow[]>([]),evidence=shallowRef<BatchEvidence[]>([]),queue=ref<Task[]>([]),recognitionIssues=shallowRef<string[]>([]),loaded=ref(false);
 const stage=shallowRef<'idle'|'reading'|'recognizing'|'paused'>('idle');
 const pauseRequested=shallowRef(false);
 const busy=computed(()=>stage.value==='reading'||stage.value==='recognizing');
 const waiting:Job[]=[];
 let flushPending: (() => void) | undefined;
 const progress=shallowReactive({text:''});
 const selections=ref<Record<string, EvidenceChoice[]>>({}),excluded=ref<string[]>([]),confirmed=ref<string[]>([]),manualTarget=ref('');
 const sheetReview=computed(()=>reviewPaymentImport(records.value,props.existingRows,evidence.value,props.period,{confirmed:confirmed.value,excluded:excluded.value}));
 const matching=computed(()=>{
  const all=new Map(props.existingRows.map(r=>[r.id,r]));
  for(const item of sheetReview.value)all.set(item.record.id,{...all.get(item.record.id),...item.record});
  const claimed = new Set<number>();
  const plan = planPaymentAttachments([...all.values()],evidence.value,props.existingRows, {
   onClaims: claims => { for (const index of claims.keys()) claimed.add(index); },
  });
  return { plan, claimed };
 });
 const plan = computed(() => matching.value.plan);
 const standaloneRows = ref(new Map<string, PaymentRow>());
 watch(evidence, (items, previous) => {
  for (const [index, item] of items.entries()) {
   const prior = previous[index];
   if (item === prior) continue;
   const next = evidenceDraft(item);
   const row = standaloneRows.value.get(item.hash);
   if (!row || !prior) standaloneRows.value.set(item.hash, next);
   else {
    const before = evidenceDraft(prior);
    // 后台 OCR 分批返回，只填充仍保留原草稿值的字段。
    for (const key of ['date','seller','payer','paymentMethod','purpose'] as const)
     if (row[key] === before[key]) row[key] = next[key] || '';
    if (!row.manualTotal && row.total === before.total) row.total = next.total;
   }
  }
 }, { flush: 'sync' });
 const evidenceIndex = computed(() => new Map(evidence.value.map((item, index) => [item.hash, index])));
 const directIndex = (id: string) => id.startsWith('evidence:') ? evidenceIndex.value.get(id.slice('evidence:'.length)) : undefined;
 const pendingChoices = computed(() => {
  const rows = new Map<string, EvidenceChoice[]>();
  for (const row of props.existingRows) {
   const choices = [];
   for (const copy of row.pendingCopies || []) {
    const index = evidenceIndex.value.get(copy.hash);
    if (index !== undefined) choices.push({ index, kind: copy.kind || suggestedEvidenceKind(evidence.value[index]!), omit: copy.omit || [] });
   }
   if (choices.length) rows.set(row.id, choices);
  }
  return rows;
 });
 const savedFiles=computed(()=>new Map(props.existingRows.map(r=>{
  const pending=new Set((r.pendingCopies||[]).map(p=>p.hash));
  const saved=[r.evidenceHash,r.evidenceOriginalHash,...(r.evidenceSelection||[]).map(p=>p.hash)].filter(h=>h&&!pending.has(h));
  return [r.id,new Set(saved)];
 })));
 function selectedFor(id: string): EvidenceChoice[] {
  let choices = selections.value[id];
  if (!choices) {
   const planned = plan.value.get(id)?.choices ?? [];
   const pending = pendingChoices.value.get(id) ?? [];
   choices = pending.length ? [...pending, ...planned.filter(c => !pending.some(p => p.index === c.index))] : planned;
   const index = directIndex(id);
   if (!choices.length && index !== undefined) choices = [{ index, kind: evidenceKindFor(id, evidence.value[index]!), omit: [] }];
  }
  return choices.filter(choice => {
   const file = evidence.value[choice.index];
   return !!file && !savedFiles.value.get(id)?.has(file.hash);
  });
 }
 const reviewed=computed(()=>{
  const ids=new Set(records.value.map(r=>r.id));
  type Review = Omit<typeof sheetReview.value[number], 'record'> & { record: PaymentRow, sourceRecord?: PaymentRow, existing: boolean }
  const reserved = new Set(matching.value.claimed);
  const fileIndices = new Map(evidence.value.map((item, index) => [item.file, index]));
  function reserveCandidates(candidates: Review['candidates']) {
   for (const {file} of candidates) reserved.add(fileIndices.get(file.file)!);
  }
  const result: Review[]=sheetReview.value.map((item,index)=>{
   reserveCandidates(item.candidates);
   const existing=item.status==='来源已存在'&&!item.record.linkedLedgerKey&&!item.record.supplementOnly&&!item.record.duplicateOf;
   const proposed=selectedFor(item.record.id);
   const issues=proposed.length?item.issues.filter(note=>!note.startsWith('暂无匹配凭证')):item.issues;
   return {...item,issues,existing,sourceRecord:records.value[index],canImport:item.canImport||existing};
  });
  if(evidence.value.length&&props.existingRows.length){
   const matchCandidates=createPaymentEvidenceMatcher(evidence.value);
   for(const record of props.existingRows){
    if(ids.has(record.id))continue;
    ids.add(record.id);
    const candidates=matchCandidates(record);
    reserveCandidates(candidates);
    if(record.linkedLedgerKey||record.supplementOnly||record.duplicateOf)continue;
    if(record.id!==manualTarget.value&&!selectedFor(record.id).length&&!candidates.length)continue;
    result.push({record,status:'已有付款 · 补附件',issues:[],candidates,canImport:true,existing:true});
   }
  }
  const saved = new Set([...savedFiles.value.values()].flatMap(hashes => [...hashes]));
  for (const item of result) for (const choice of selectedFor(item.record.id)) reserved.add(choice.index);
  for (const choices of pendingChoices.value.values()) for (const choice of choices) reserved.add(choice.index);
  for (const [owner, choices] of Object.entries(selections.value)) {
   const ownIndex = directIndex(owner);
   if (ownIndex === undefined || ids.has(owner) || reserved.has(ownIndex) || saved.has(evidence.value[ownIndex]!.hash)) continue;
   for (const choice of choices) if (ownIndex !== choice.index) reserved.add(choice.index);
  }
  for (const [index, item] of evidence.value.entries()) {
   const row = standaloneRows.value.get(item.hash);
   if (!row || ids.has(row.id) || reserved.has(index) || saved.has(item.hash)) continue;
   const issues = [];
   if ((moneyCents(row.total) ?? 0) <= 0) issues.push('请补全有效的实付金额');
   if (!row.date && !row.seller.trim()) issues.push('请填写付款日期或收款方');
   const canImport = !issues.length;
   if (item.duplicateHint) issues.push(item.duplicateHint);
   result.push({ record: row, sourceRecord: row, existing: false, canImport, issues,
    status: '凭证直传', candidates: [{ file: item, sameSeller: false, score: 0, hint: '用于建单的原始凭证' }] });
  }
  return result;
 });
 const importable=computed(()=>reviewed.value.filter(i=>i.canImport&&!excluded.value.includes(i.record.id)&&(!i.existing||selectedFor(i.record.id).length)));
 function reset(){
  if(busy.value)return;
  waiting.length=0;
  standaloneRows.value.clear();
  stage.value='idle';
  records.value=[];evidence.value=[];queue.value=[];recognitionIssues.value=[];loaded.value=false;excluded.value=[];confirmed.value=[];selections.value={};manualTarget.value='';emit('evidence',[]);
 }
 function publish(nextEvidence:BatchEvidence[],issues:string[]){
  evidence.value=nextEvidence.slice();
  recognitionIssues.value=issues.slice();
  emit('evidence',evidence.value);
 }
 async function prepare(files: readonly File[], { deferMatchedNamed = true } = {}){
  if(!files.length||busy.value||props.saving)return;
  stage.value='reading';loaded.value=true;
  const nextEvidence=[...evidence.value],nextIssues=[...recognitionIssues.value];
  const indicesByHash=new Map(nextEvidence.map((item,index)=>[item.hash,index]));
  try{
   const pending: SourceFile[]=[],ids=new Set(records.value.map(r=>r.id));
   for(const file of files.filter(f=>/\.xlsx?$/i.test(f.name)&&!f.name.startsWith('~$'))){
    const source=file.webkitRelativePath||file.name;
    try{
     const { readPaymentBatch } = await import('../lib/payment-records.ts');
     const batch=readPaymentBatch(await file.arrayBuffer(),source);
     pending.push(...batch.embedded);
     if(!batch.records.length)nextIssues.push(source+'：未找到付款清单表头');
     for(const r of batch.records)if(!ids.has(r.id)){records.value.push(r);ids.add(r.id);}
    }catch(error){nextIssues.push(source+'：'+(error instanceof Error ? error.message : String(error)));}
   }
   pending.push(...files.filter(f=>/\.(pdf|png|jpe?g|webp|bmp|gif|tiff?)$/i.test(f.name)).map(file=>({file,path:file.webkitRelativePath||file.name})));
   const offset=queue.value.length;
   queue.value.push(...pending.map(p=>({...p,state:'等待读取',detail:''})));
   for(const [i,{file,path}] of pending.entries()){
    if(i>0&&i%16===0)await yieldToBackground();
    const task=queue.value[offset+i]!;
    try{
     const hash=await fileHash(file), index=indicesByHash.get(hash);
     if(index!==undefined){
      const copy=nextEvidence[index]!;
      nextEvidence[index]={...copy,paths:[...new Set([...copy.paths,path])]};
      task.state='重复副本';task.detail=copy.file.name;continue;
     }
     indicesByHash.set(hash,nextEvidence.length);
     waiting.push({task,index:nextEvidence.length});
     nextEvidence.push({file,paths:[path],hash,fields:{},warnings:[],filenameDraft:paymentFilenameDraft(file.name)??undefined});
     task.state='等待识别';
    }catch(error){task.state='读取失败';task.detail=(error instanceof Error ? error.message : String(error));}
   }
  }catch(error){emit('error',(error instanceof Error ? error.message : String(error)));}
  finally{
   if(deferMatchedNamed && waiting.length>1 && waiting.some(job=>nextEvidence[job.index]?.filenameDraft)){
    // Only change scheduling. A filename match never supplies recognized fields or payment status.
    const identity=(date:string,seller:string,total:unknown)=>JSON.stringify([date,seller.trim(),moneyCents(total)]);
    const matches=new Map<string,Set<string>>();
    for(const row of [...props.existingRows,...records.value]){
     if(!row.date||!row.seller||moneyCents(row.total)===null)continue;
     const key=identity(row.date,row.seller,row.total);
     if(!matches.has(key))matches.set(key,new Set());
     matches.get(key)!.add(row.id);
    }
    const priority: Job[]=[], deferred: Job[]=[];
    for(const job of waiting){
     const draft=nextEvidence[job.index]?.filenameDraft;
     const matched=draft && matches.get(identity(draft.date,draft.seller,draft.total))?.size===1;
     (matched?deferred:priority).push(job);
    }
    waiting.splice(0,waiting.length,...priority,...deferred);
   }
   stage.value=waiting.length?'paused':'idle';
   publish(nextEvidence,nextIssues);
  }
  await resume();
 }
 function pause(){
  if(stage.value==='recognizing'){pauseRequested.value=true;flushPending?.();}
 }
 async function resume(){
  if(stage.value!=='paused'||props.saving)return;
  stage.value='recognizing';pauseRequested.value=false;
  const nextEvidence=[...evidence.value],nextIssues=[...recognitionIssues.value];
  const byText=new Map<string,number[]>();
  nextEvidence.forEach((item,i)=>{
   if(!item.normalized)return;
   if(!byText.has(item.normalized))byText.set(item.normalized,[]);
   byText.get(item.normalized)!.push(i);
  });
  let cursor=0,completed=0,dirtyCount=0,lastFlushAt=Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  function flush(){
   clearTimeout(timer);timer=undefined;
   if(!dirtyCount)return;
   dirtyCount=0;lastFlushAt=Date.now();
   publish(nextEvidence,nextIssues);
  }
  flushPending=flush;
  const fast=()=>typeof hasFastOcr==='function'&&hasFastOcr();
  async function run(lane:number){
   while(cursor<waiting.length){
    await yieldToBackground();
    if(pauseRequested.value||cursor>=waiting.length||(lane>0&&!fast()))return;
    const {task,index}=waiting[cursor++]!;
    const {file}=task;
    const source=nextEvidence[index]!;
    task.state='识别中';progress.text=file.name;
    try{
     let c: PaymentCandidate & {fields: EvidenceFields, warnings: string[]};
     try{c=await recognizePaymentEvidenceFile(file,{sha256:source.hash,onProgress:(info: string)=>{task.detail=info;progress.text=file.name+' · '+info;}});}
     catch(error){c={file,fields:{},warnings:['识别失败，可查看原件：'+(error instanceof Error ? error.message : String(error))]};}
     const normalized=c.pages?.map(p=>p.text.replace(/\s/g,'')).join('\n');
     nextEvidence[index]={...source,...c,normalized,duplicateHint:''};
     if(normalized){
      const group=byText.get(normalized)??[];
      const first=group[0];
      // The earliest imported copy stays the reference even when workers finish out of order.
      if(first===undefined||index<first){
       const hint='与 '+file.name+' 识别文字相同';
       for(const i of group)nextEvidence[i]={...nextEvidence[i]!,duplicateHint:hint};
       group.unshift(index);
      }else{
       nextEvidence[index]!.duplicateHint='与 '+nextEvidence[first]!.file.name+' 识别文字相同';
       group.push(index);
      }
      byText.set(normalized,group);
     }
     task.state=c.fields?.date||c.fields?.seller||c.fields?.kind==='order'?'已识别':'待核对';
     task.detail=[c.fields?.date,c.fields?.seller,c.fields?.total!==''&&c.fields?.total!=null?c.fields.total+' 元':''].filter(Boolean).join(' · ')||c.warnings?.[0]||'查看原件核对';
     for(const warning of c.warnings||[])nextIssues.push(file.name+'：'+warning);
    }catch(error){task.state='读取失败';task.detail=(error instanceof Error ? error.message : String(error));}
    completed++;dirtyCount++;
    const remaining=400-(Date.now()-lastFlushAt);
    if(dirtyCount>=12||remaining<=0||(completed===1&&waiting.length<=4))flush();
    else timer??=setTimeout(flush,remaining);
   }
  }
  try{
   const lanes=Math.min(waiting.length,fast()?4:1);
   const finished=await Promise.allSettled(Array.from({length:lanes},(_,lane)=>run(lane)));
   const failure=finished.find(result=>result.status==='rejected');
   if(failure?.status==='rejected')emit('error',String(failure.reason));
  }finally{
   waiting.splice(0,cursor);
   flushPending=undefined;
   stage.value=waiting.length?'paused':'idle';
   pauseRequested.value=false;
   progress.text='';
   flush();
  }
 }
 function commit(batchStatus: string){
  if(props.saving||busy.value)return;
  const owners=new Map<string, string>();
  for(const r of props.existingRows)for(const hash of [r.evidenceHash,r.evidenceOriginalHash,...(r.evidenceSelection||[]).map(p=>p.hash)].filter((h): h is string => !!h))owners.set(hash,r.id);
  const entries=[];
  for(const {record,existing} of importable.value){
   const attachments=[];
   for(const {index,kind,omit} of selectedFor(record.id)){
    const candidate=evidence.value[index];
    if (!candidate) { emit('error','凭证列表已更改，请重新核对'); return; }
    if(owners.has(candidate.hash)&&owners.get(candidate.hash)!==record.id){emit('error',candidate.file.name+' 已分配到其他付款，请只保留一处');return;}
    owners.set(candidate.hash,record.id);attachments.push({candidate,kind,omit:[...omit]});
   }
   const cash = record.cashWithoutEvidence || record.recordType === '现金无凭证';
   const candidate = { ...record, paymentMethod: record.paymentMethod || (cash ? '现金' : ''),
    reimbursementPeriod: props.period, evidenceConfirmed: attachments.some(a => a.kind === '付款凭证') };
   let reimbursement = batchStatus === '沿用清单' ? record.originalStatus || record.reimbursement || '未报销' : batchStatus;
   if (reimbursement === '已报销' && !checkReimbursementEligibility(candidate).ok) reimbursement = '未报销';
   entries.push({existing,record:{...candidate,reimbursement},attachments});
  }
  if(entries.length)emit('commit',entries);
 }
 return {queue,records,evidence,recognitionIssues,busy,stage,loaded,progress,pauseRequested,pause,resume,selections,excluded,confirmed,manualTarget,reviewed,importable,plan,selectedFor,evidenceKindFor,reset,prepare,commit};
}
