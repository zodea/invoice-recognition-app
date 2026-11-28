import {computed,ref,shallowReactive,shallowRef} from 'vue';
import {recognizePaymentEvidenceFile} from '../lib/payment-evidence-import.ts';
import {paymentScreenshotDraft} from '../lib/invoice-filename.ts';
import {yieldToBackground} from '../lib/ocr.ts';
import {fileHash} from '../lib/file-utils.ts';
import {reviewPaymentImport,createPaymentEvidenceMatcher} from '../lib/payment-reconciliation.ts';
import {planPaymentAttachments} from '../lib/payment-batch-matching.ts';

import type { EvidenceFields, PaymentCandidate, PaymentRow } from '../lib/payment-types.ts'

export interface BatchEvidence extends PaymentCandidate {
  fields: EvidenceFields, paths: string[], hash: string, warnings: string[], duplicateHint?: string
}
interface SourceFile { file: File, path: string }
interface Task extends SourceFile { state: string, detail: string, filenameDraft?: boolean, fields?: EvidenceFields }
interface Job extends SourceFile { task: Task, draft: ReturnType<typeof paymentScreenshotDraft>, index?: number, hash?: string }
export interface EvidenceChoice { index: number, kind: string, omit: number[], reason?: string, manual?: Record<number,boolean> }
export interface PaymentBatchEntry {
  existing: boolean, record: PaymentRow, attachments: {candidate: BatchEvidence, kind: string, omit: number[]}[]
}
interface BatchEmit {
  (event: 'evidence', value: BatchEvidence[]): void
  (event: 'error', message: string): void
  (event: 'commit', value: PaymentBatchEntry[]): void
}
export function usePaymentBatch(props: { existingRows: PaymentRow[], period: string, saving: boolean },emit: BatchEmit){
 const records=ref<PaymentRow[]>([]),evidence=shallowRef<BatchEvidence[]>([]),queue=ref<Task[]>([]),recognitionIssues=shallowRef<string[]>([]),busy=ref(false),loaded=ref(false);
 const progress=shallowReactive({text:''});
 const selections=ref<Record<string, EvidenceChoice[]>>({}),excluded=ref<string[]>([]),confirmed=ref<string[]>([]),manualTarget=ref('');
 const sheetReview=computed(()=>reviewPaymentImport(records.value,props.existingRows,evidence.value,props.period,{confirmed:confirmed.value,excluded:excluded.value}));
 const plan=computed(()=>{
  const all=new Map(props.existingRows.map(r=>[r.id,r]));
  for(const item of sheetReview.value)all.set(item.record.id,{...all.get(item.record.id),...item.record});
  return planPaymentAttachments([...all.values()],evidence.value,props.existingRows);
 });
 const savedFiles=computed(()=>new Map(props.existingRows.map(r=>{
  const pending=new Set((r.pendingCopies||[]).map(p=>p.hash));
  const saved=[r.evidenceHash,r.evidenceOriginalHash,...(r.evidenceSelection||[]).map(p=>p.hash)].filter(h=>h&&!pending.has(h));
  return [r.id,new Set(saved)];
 })));
 const selectedFor=(id: string): EvidenceChoice[]=>(selections.value[id]??plan.value.get(id)?.choices??[]).filter((choice: EvidenceChoice)=>{const file = evidence.value[choice.index]; return !!file && !savedFiles.value.get(id)?.has(file.hash)});
 const reviewed=computed(()=>{
  const ids=new Set(records.value.map(r=>r.id));
  type Review = Omit<typeof sheetReview.value[number], 'record'> & { record: PaymentRow, existing: boolean }
  const result: Review[]=sheetReview.value.map(item=>{
   const existing=item.status==='来源已存在'&&!item.record.linkedLedgerKey&&!item.record.supplementOnly&&!item.record.duplicateOf;
   const proposed=selectedFor(item.record.id);
   const issues=proposed.length?item.issues.filter(note=>!note.startsWith('暂无匹配凭证')):item.issues;
   return {...item,issues,existing,canImport:item.canImport||existing};
  });
  if(evidence.value.length&&props.existingRows.length){
   const matchCandidates=createPaymentEvidenceMatcher(evidence.value);
   for(const record of props.existingRows){
    if(ids.has(record.id)||record.linkedLedgerKey||record.supplementOnly||record.duplicateOf)continue;
    const candidates=matchCandidates(record);
    if(record.id!==manualTarget.value&&!selectedFor(record.id).length&&!candidates.length)continue;
    result.push({record,status:'已有付款 · 补附件',issues:[],candidates,canImport:true,existing:true});
   }
  }
  return result;
 });
 const importable=computed(()=>reviewed.value.filter(i=>i.canImport&&!excluded.value.includes(i.record.id)&&(!i.existing||selectedFor(i.record.id).length)));
 function reset(){
  records.value=[];evidence.value=[];queue.value=[];recognitionIssues.value=[];loaded.value=false;excluded.value=[];confirmed.value=[];selections.value={};manualTarget.value='';emit('evidence',[]);
 }
 async function prepare(files: readonly File[]){
  if(!files.length||busy.value||props.saving)return;
  busy.value=true;loaded.value=true;
  // 普通批次统一发布；规范命名的截图可先核对文件名草稿。
  const nextEvidence=[...evidence.value],nextIssues=[...recognitionIssues.value];
  const indicesByHash=new Map(nextEvidence.map((item,index)=>[item.hash,index]));
  const firstByText=new Map<string, BatchEvidence>();
  for(const item of nextEvidence)if(item.normalized&&!firstByText.has(item.normalized))firstByText.set(item.normalized,item);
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
   const jobs: Job[]=pending.map((source,i)=>({ ...source,task:queue.value[offset+i]!,draft:paymentScreenshotDraft(source.file.name) }));
   // 先发布可核对的文件名草稿。后续替换同一索引，保留用户正在调整的凭证选择。
   const enrichment: Job[]=[];
   for(const job of jobs.filter(job=>job.draft)){
    const {file,path,task,draft}=job;
    if (!draft) continue;
    task.filenameDraft=true;
    task.fields=draft;
    task.detail='文件名草稿，可先核对；后台补识别交易单号';
    try{
     const hash=await fileHash(file), index=indicesByHash.get(hash);
     if(index!==undefined){
      const copy=nextEvidence[index]!;
      nextEvidence[index]={...copy,paths:[...new Set([...copy.paths,path])]};
      task.state='重复副本';task.detail=copy.file.name;continue;
     }
     indicesByHash.set(hash,nextEvidence.length);
     enrichment.push({...job,hash,index:nextEvidence.length});
     nextEvidence.push({file,paths:[path],hash,fields:draft,pages:[],transactions:[],warnings:[]});
    }catch(error){task.state='读取失败';task.detail=(error instanceof Error ? error.message : String(error));}
   }
   if(enrichment.length){
    evidence.value=nextEvidence.slice();
    emit('evidence',evidence.value);
   }
   for(const job of [...jobs.filter(job=>!job.draft),...enrichment]){
    const {file,path,task,draft}=job;
    if(draft)await yieldToBackground();
    task.state='识别中';progress.text=file.name;
    try{
     const hash=job.hash||await fileHash(file),copyIndex=indicesByHash.get(hash);
     if(job.index===undefined&&copyIndex!==undefined){
      const copy=nextEvidence[copyIndex]!;
      nextEvidence[copyIndex]={...copy,paths:[...new Set([...copy.paths,path])]};
      task.fields=copy.fields;
      task.state='重复副本';task.detail=copy.file.name;continue;
     }
     let c: PaymentCandidate & {fields: EvidenceFields, warnings: string[]};
     try{c=await recognizePaymentEvidenceFile(file,{sha256:hash,onProgress:(info: string)=>{task.detail=info;progress.text=file.name+' · '+info;}});}
     catch(error){c={file,fields:{},warnings:['识别失败，可查看原件：'+(error instanceof Error ? error.message : String(error))]};}
     const normalized=c.pages?.map(p=>p.text.replace(/\s/g,'')).join('\n');
     const same=normalized&&firstByText.get(normalized);
     const item={...c,paths:[path],hash,normalized,duplicateHint:same?'与 '+same.file.name+' 识别文字相同':''};
     if(draft && (c.transactions?.length ?? 0) <= 1){
      if (!c.fields.date) c.fields.date = draft.date
      if (!c.fields.seller) c.fields.seller = draft.seller
      if (c.fields.total === '' || c.fields.total == null) c.fields.total = draft.total
     }
     if(normalized&&!same)firstByText.set(normalized,item);
     if(job.index===undefined){
      indicesByHash.set(hash,nextEvidence.length);
      nextEvidence.push(item);
     }else{
      item.paths=nextEvidence[job.index]!.paths;
      nextEvidence[job.index]=item;
      evidence.value=nextEvidence.slice();
     }
     task.fields=c.fields;
     task.state=c.fields?.date||c.fields?.seller||c.fields?.kind==='order'?'已识别':'待核对';
     task.detail=[c.fields?.date,c.fields?.seller,c.fields?.total!==''&&c.fields?.total!=null?c.fields.total+' 元':''].filter(Boolean).join(' · ')||c.warnings?.[0]||'查看原件核对';
     for(const warning of c.warnings||[])nextIssues.push(file.name+'：'+warning);
    }catch(error){task.state='读取失败';task.detail=(error instanceof Error ? error.message : String(error));}
   }
  }catch(error){emit('error',(error instanceof Error ? error.message : String(error)));}
  finally{
   evidence.value=nextEvidence;
   recognitionIssues.value=nextIssues;
   busy.value=false;
   progress.text='';
   emit('evidence',nextEvidence);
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
   entries.push({existing:!!existing,record:{...record,reimbursement:batchStatus==='沿用清单'?('originalStatus' in record && typeof record.originalStatus === 'string' ? record.originalStatus : '')||'未核对':batchStatus},attachments});
  }
  if(entries.length)emit('commit',entries);
 }
 return {queue,records,evidence,recognitionIssues,busy,loaded,progress,selections,excluded,confirmed,manualTarget,reviewed,importable,plan,selectedFor,reset,prepare,commit};
}
