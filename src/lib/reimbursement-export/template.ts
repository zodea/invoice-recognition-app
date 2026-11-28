import { layouts, fields } from '../../types/reimbursement.ts'
import type { Column, Field, Typography, ReimbursementTemplate } from '../../types/reimbursement.ts'
export * from '../../types/reimbursement.ts'
export const supplementary = new Set<Field>(['status','issue','source','attachment'])
const commonLabels: Record<Field, string> = {
  date:'发票日期', paymentDate:'支付日期', buyer:'购买方', seller:'公司名称', purpose:'费用名称', number:'发票号码',
  total:'金额', project:'使用工地', payer:'付款账户', type:'发票类型', note:'备注', status:'报销状态', issue:'需要调整的问题',
  source:'原清单位置', attachment:'附件', paid:'实付', team:'使用班组/单位', deliveryNumber:'送货单编号',
  unit:'单位',quantity:'数量',unitPrice:'单价',lineAmount:'金额（元）',refund:'退回金额',seq:'序号',position:'职位',
  amount:'不含税金额',tax:'税额',rate:'税率',subtotal:'价税分类小计',count:'张数',receiver:'接收人',signer:'签收人',
}
const widths: Record<Field, number> = { date:16,paymentDate:16,buyer:38,seller:38,purpose:29,number:28,total:14,project:39,payer:16,type:15,note:36,status:15,issue:65,source:63,attachment:65,paid:14,team:18,deliveryNumber:18,unit:10,quantity:10,unitPrice:13,lineAmount:14,refund:14,seq:10,position:18,amount:14,tax:14,rate:10,subtotal:16,count:10,receiver:16,signer:16 }
const money = new Set<Field>(['total','amount','tax','unitPrice','lineAmount','refund','paid','subtotal'])
const extras: Field[] = ['status','issue','source','attachment']
function columns(keys: Field[], labels: Partial<Record<Field,string>> = {}, sizes: Partial<Record<Field,number>> = {}): Column[] {
  return keys.map(field => {
    const date = field === 'date' || field === 'paymentDate'
    return { field, label: labels[field] ?? commonLabels[field], wch: sizes[field] ?? widths[field], visible:true,
      align: date ? 'center' : money.has(field) ? 'right' : 'left',
      format: date ? 'yyyy-mm-dd' : money.has(field) ? '#,##0.00' : ['quantity','seq','count'].includes(field) ? 'General' : '@' }
  })
}
function page(font: string, size: number, titleSize: number, baseHeight: number): Typography {
  return { font, size, titleFont:font, titleSize,titleBold:true,titleHeight:30,headerHeight:36,baseHeight,maxHeight:350,totalHeight:30,wrap:true,freezeRows:2,freezeCols:0 }
}
export function preset(id: 'batch' | 'finance'): ReimbursementTemplate {
  return { schemaVersion:1,id,name:id === 'batch' ? '批次核对归档规范（默认）' : '财务签字交接报销单',
    page:{ invoice:page('等线',14,16,46), payment:page('宋体',11,13,34) },
    colors:{border:'#707070',header:'#FFFFFF',extra:'#F2F2F2',problem:'#FFF2CC',link:'#0563C1'},borderStyle:'thin',underline:true,
    columns:{
      invoice:columns(['date','paymentDate','seller','purpose','number','total','project','payer','type','note',...extras]),
      lifeng:columns(['date','seller','purpose','number','total','project','payer','type','paid',...extras]),
      medical:columns(['date','seller','purpose','number','total','project','payer','type','note',...extras]),
      payment:columns(['date','payer','seller','project','team','deliveryNumber','purpose','unit','quantity','unitPrice','lineAmount','total','refund','note',...extras],
        { date:'下单日期',payer:'付款名称',seller:'收款名称',project:'使用项目',purpose:'材料或费用名称',total:'实付合计' },{payer:18,purpose:30}),
      simplePayment:columns(['date','payer','seller','project','purpose','unit','quantity','unitPrice','lineAmount','total',...extras],
        { date:'下单日期',payer:'付款名称',seller:'收款名称',project:'使用项目',purpose:'材料或费用名称',total:'实付合计' },{payer:18,purpose:30}),
      gift:columns(['seq','date','seller','position','total','note',...extras],{date:'日期',seller:'名字'},{seller:18}),
      handover:columns(['seq','purpose','total','count','receiver','type','signer'],{purpose:'费用报销内容',total:'发票金额'},
        {seq:5,purpose:28,total:13,count:6,receiver:10,type:14,signer:10}),
      special:columns(['date','number','seller','purpose','amount','rate','tax','total','subtotal','note'],{date:'开票日期',seller:'开票单位',purpose:'劳务、服务名称',total:'价税合计'},
        {date:11,number:22,seller:26,purpose:24,amount:11,rate:9,tax:10,total:11,subtotal:13,note:18}),
      ordinary:columns(['seq','date','number','seller','purpose','total','subtotal','note'],{date:'开票日期',seller:'开票单位',purpose:'劳务、服务名称',total:'价税合计'},
        {seq:5,date:11,number:22,seller:26,purpose:24,total:11,subtotal:13,note:18}),
      medicalSign:columns(['seq','date','payer','seller','total','number','subtotal'],{date:'开票日期',payer:'付款名称',seller:'收款名称',total:'金额（元）',subtotal:'价税合计'},
        {seq:5,date:11,payer:14,seller:26,total:12,number:18,subtotal:12}),
      other:columns(['seq','date','number','seller','purpose','total','subtotal','type','note'],{date:'开票日期',total:'价税合计'},
        {seq:5,date:11,number:22,seller:26,purpose:24,total:11,subtotal:12,type:12,note:16}),
    },
    archive:{mode:id === 'batch' ? 'buyer' : 'handover',split:id === 'batch',invoiceDirs:'发票/{购买方}',paymentDirs:'{原月份}/付款凭证/{原日期目录}',filename:'{日期}-{销售方}-{金额}元'},
  }
}

type Dict = Record<string, unknown>
function dict(v: unknown): Dict {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('模板应为 JSON 对象')
  return v as Dict
}
function str(v: unknown,max=100) {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw Error('模板文字为空或过长')
  return v.trim()
}
function choice<const T extends string>(v: unknown, choices: readonly T[]): T {
  const match = choices.find(x => x === v)
  if (match === undefined) throw Error('模板选项无效：' + String(v))
  return match
}
function num(v: unknown, min: number, max: number) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw Error(`数值须介于 ${min} 和 ${max} 之间`)
  return v
}
function bool(v: unknown) { if (typeof v !== 'boolean') throw Error('模板开关无效'); return v }
function parsePage(v: unknown): Typography {
  const p=dict(v), baseHeight=num(p.baseHeight,8,409)
  return {font:str(p.font),size:num(p.size,6,72),titleFont:str(p.titleFont),titleSize:num(p.titleSize,6,72),
    titleBold:bool(p.titleBold),titleHeight:num(p.titleHeight,8,409),headerHeight:num(p.headerHeight,8,409),
    baseHeight,maxHeight:num(p.maxHeight,baseHeight,409),totalHeight:num(p.totalHeight,8,409),
    wrap:bool(p.wrap),freezeRows:integer(p.freezeRows,0,20),freezeCols:integer(p.freezeCols,0,32)}
}
function integer(v: unknown,min: number,max: number) {
  const n=num(v,min,max); if (!Number.isInteger(n)) throw Error('冻结数必须是整数'); return n
}
function pattern(v: unknown, directory: boolean) {
  const s=str(v,200)
  if (/^[\\/]|[\\:*?"<>|\u0000-\u001f]/.test(s) || (!directory && s.includes('/')) || s.split('/').some(p=>!p || p==='.' || p==='..')) throw Error('归档路径或命名模板无效')
  if (/[{}]/.test(s.replace(/\{(日期|销售方|收款方|金额|购买方|票号|原月份|原日期目录)\}/g,''))) throw Error('未知的文件名占位符')
  return s
}
export function parseTemplate(input: unknown): ReimbursementTemplate {
  const t=dict(input), pages=dict(t.page), c=dict(t.colors), a=dict(t.archive), defs=dict(t.columns)
  if (t.schemaVersion !== 1) throw Error('不支持的模板版本')
  const id=str(t.id); if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw Error('模板标识无效')
  const color=(key:string) => { const s=str(c[key]); if (!/^#[\da-f]{6}$/i.test(s)) throw Error('颜色格式应为 #RRGGBB'); return s }
  const parsed=preset('batch').columns
  for (const layout of layouts) {
    const list=defs[layout]
    if (!Array.isArray(list) || !list.length || list.length>fields.length) throw Error('模板列清单无效')
    const cols=list.map((raw: unknown): Column => {const col=dict(raw); return {
      field:choice(col.field,fields),label:str(col.label),wch:num(col.wch,3,255),visible:bool(col.visible),
      align:choice(col.align,['left','center','right']),format:choice(col.format,['@','#,##0.00','yyyy-mm-dd','General'])} })
    if (!cols.some(col=>col.visible) || new Set(cols.map(c=>c.field)).size!==cols.length) throw Error('每页须有可见列，映射字段不能重复')
    parsed[layout]=cols
  }
  return {schemaVersion:1,id,name:str(t.name),page:{invoice:parsePage(pages.invoice),payment:parsePage(pages.payment)},
    colors:{header:color('header'),extra:color('extra'),border:color('border'),problem:color('problem'),link:color('link')},
    borderStyle:choice(t.borderStyle,['thin','medium','dashed','dotted']),underline:bool(t.underline),columns:parsed,
    archive:{mode:choice(a.mode,['buyer','handover']),split:bool(a.split),invoiceDirs:pattern(a.invoiceDirs,true),paymentDirs:pattern(a.paymentDirs,true),filename:pattern(a.filename,false)}}
}
