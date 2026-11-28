import { sanitizeFilenamePart } from '../naming.ts'
import { formatMoney } from '../format.ts'
import { bigCategory, classifyReimburseKind } from './classification.ts'
import { invoiceProblems } from '../invoice-review.ts'
import { projectAllocationState } from '../invoice-allocation.ts'
import { fields, supplementary } from './template.ts'
import type { Column, Field, Kind, Layout, ReimbursementTemplate, Typography } from './template.ts'

export type Values = Partial<Record<Field, string | number>>
export type BusinessInput = Record<string, unknown>
export interface BatchItem {
  kind: Kind
  values: Values
  files: File[]
  variant: string
  month: string
  dayFolder: string
  lines: Values[]
  exempt: boolean
  category: string
  invoiceKind: string
}
export interface Detail { values: Values, links: string[], flagged: Field[], height: number }
export interface Sheet {
  name: string
  title: string
  kind: Kind
  layout: Layout
  columns: Column[]
  page: Typography
  rows: Detail[]
  merge: number
  sumFields: Field[]
  signature: boolean
}
export interface Book { name: string, sheets: Sheet[] }

function record(v: unknown): BusinessInput {
  return v && typeof v === 'object' && !Array.isArray(v) ? v as BusinessInput : {}
}
const scalar = (v: unknown) => typeof v === 'string' || typeof v === 'number' ? v : ''
const text = (v: unknown) => String(scalar(v)).trim()
function selectedValues(r: BusinessInput): Values {
  return Object.fromEntries(fields.map(key => [key, scalar(r[key])]))
}
function validDate(v: string) {
  const d = new Date(v+'T00:00:00Z')
  return /^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(d.getTime()) && d.toISOString().startsWith(v)
}
function status(r:BusinessInput, date:string, source:string) {
  const confirmed = [r.reimbursement,r.originalStatus].map(text).find(v => ['已报销','未报销','待报销','部分报销','无需报销'].includes(v))
  if (confirmed) return confirmed
  if (validDate(date)) return date < '2026-09-01' ? '已报销' : '待确认'
  return /(?:^|[^\d])202[45](?:年|[\/\\])/.test(source) ? '已报销' : '待确认'
}
const excludedSheetNames = ['未对应截图','收款待核','附属资料','最新重复已剔除','原表扣减']
function variant(r: BusinessInput, kind: Kind) {
  if (r.direction === 'inflow' || r.entryCategory === 'inflow' || r.direction === 'income') return '收款待核'
  if (r.duplicateOf) return '最新重复已剔除'
  if (r.linkedLedgerKey || r.supplementOnly || r.supplementHash || r.paymentId || r.attachmentType ||
      ['行程单','快递邮寄明细','邮寄明细','寄件明细','快递明细','行程及费用明细'].includes(text(r.docType))) return '附属资料'
  return text(r.sheet || r.sheetName || (kind==='payment' && r.sourceSheet))
}
export function batchItem(kind: Kind, input: BusinessInput, files: File[]): BatchItem {
  const history = record(input.history)
  const r = { ...record(history.entry), ...input, ...record(input.fields), ...record(input.assignmentDraft) }
  const v = selectedValues(r)
  v.type = text(r.taxKind || r.type || r.docType)
  v.note = text(r.note || r.remark)
  v.purpose = text(r.purpose || r.service || r.category)
  v.source = text(r.source || r.sourcePath || r.sourceName || r.sourceFile || files[0]?.name)
  const invoiceKind = classifyReimburseKind({ fields: r })
  const medical = kind==='invoice' && invoiceKind==='医疗门诊'
  const reasons = new Set<string>()
  for (const raw of [r.issue,r.issueNote,r.duplicateReason,r.warnings,r.sourceIssues,r.importWarnings]) {
    for (const s of Array.isArray(raw) ? raw : [raw]) if (text(s)) reasons.add(text(s))
  }
  const date = text(v.date || r.dateText)
  v.date = date
  v.status = status(r,date,text(v.source))
  const sheet = variant(r,kind)
  if (medical) {
    v.project = '赵东个人费用'
    v.payer = text(r.payer) || '赵东'
    if (r.buyer) v.note = [v.note, '票面付款人／患者：'+text(r.buyer)].filter(Boolean).join('；')
  } else if (r.allocation === '多工地分配') {
    const rows = Array.isArray(r.projectAllocations) ? r.projectAllocations.map(record) : []
    const allocation = projectAllocationState(r,rows)
    for (const s of allocation.errors) reasons.add(s)
    if (allocation.remaining !== null && allocation.remaining !== 0) reasons.add('剩余 '+(allocation.remaining/100).toFixed(2)+' 元待分配')
    v.project = rows.map(i=>text(i.project)+' '+text(i.total)+'元').join('\n')
  } else if (!v.project && ['公司开支','个人费用'].includes(text(r.allocation))) {
    v.project = text(r.expenseOwner || r.allocation)
  }
  if (kind === 'invoice') {
    for (const s of invoiceProblems({...r, buyer:text(v.buyer), seller:text(v.seller), number:text(v.number)})) {
      if (medical && s === '发票号码格式不正确') continue
      reasons.add(s)
    }
    if (history.needsReview) reasons.add('与历史台账票号信息冲突，请核对原件')
    if (!files.some(f=>f.type==='application/pdf' || /\.pdf$/i.test(f.name))) reasons.add('未提供对应 PDF 原件')
  } else if (!(r.cashWithoutEvidence || r.recordType==='现金无凭证')) {
    if (!files.length) reasons.add(v.status==='已报销'?'未提供对应付款截图（历史已报销，仅补档）':'缺少付款凭证')
    else if (r.evidenceConfirmed !== true) reasons.add('付款凭证尚未确认唯一对应关系')
  }
  if (!date) reasons.add('缺少日期')
  else if (!validDate(date)) reasons.add('日期格式或日历日期无效')
  if (!v.seller) reasons.add('缺少收款方或销售方')
  if (!v.project) reasons.add('待补工地或费用归属')
  if (!v.payer || /^(已付|待付|已付款|未付)$/.test(text(v.payer))) reasons.add('待补实际付款人或付款账户')
  if (!v.purpose) reasons.add('待补费用用途')
  if (!text(v.total) || !Number.isFinite(Number(v.total))) reasons.add('金额待核')
  if (v.status==='待确认') reasons.add('报销状态待确认')
  if (sheet==='送礼金额') v.note = [v.note,v.project && '工地：'+v.project,v.payer && '付款人：'+v.payer].filter(Boolean).join('；')
  const exempt = excludedSheetNames.includes(sheet)
  if (sheet==='收款待核') v.status='不适用（收款）'
  if (sheet==='附属资料') v.status='附属件不单独报销'
  if (exempt) reasons.add(sheet+'不计入费用'+(r.duplicateOf?'；保留记录 '+text(r.duplicateOf):''))
  v.issue = [...reasons].join('；')
  const folders = text(r.originalPath || r.sourceFile || r.sourcePath).replaceAll('\\','/').split('/').slice(0,-1)
  return {
    kind, values:v, files, variant:sheet, exempt, category:bigCategory({fields:r}), invoiceKind,
    month:text(r.originalMonth) || folders.find(p=>/^(?:\d{4}年)?(?:\d{1,2}|[一二三四五六七八九十]+)月$/.test(p)) || '',
    dayFolder:text(r.originalDayFolder) || folders.find(p=>/^\d{1,2}[.月]\d{1,2}日?$/.test(p)) || '',
    lines:Array.isArray(r.lines)?r.lines.map(line=>selectedValues(record(line))):[]
  }
}
export function safePart(text:string) { return sanitizeFilenamePart(text,'reimbursement') }
export function attachmentPath(t: ReimbursementTemplate, item: BatchItem, file: File, index: number) {
  const v = item.values
  const amount = text(v.total) && Number.isFinite(Number(v.total)) ? Number(v.total).toFixed(2) : '金额待确认'
  const tokens: Record<string,string> = {
    日期:text(v.date) || '日期待确认', 购买方:text(v.buyer) || '购买方待确认', 销售方:text(v.seller) || '收款方待确认',
    收款方:text(v.seller) || '收款方待确认', 金额:amount, 票号:text(v.number) || '票号待确认',
    原月份:item.month, 原日期目录:item.dayFolder
  }
  const fill=(s:string)=>s.replace(/\{([^}]+)\}/g,(_,key:string)=>tokens[key] || '')
  const dirs=(item.kind==='invoice'?t.archive.invoiceDirs:t.archive.paymentDirs).split('/').map(fill).filter(Boolean).map(safePart)
  const ext=file.name.match(/\.[a-z\d]{1,12}$/i)?.[0] || ''
  return [...dirs,index ? safePart(file.name) : safePart(fill(t.archive.filename))+ext].join('/')
}
export function columnPixels(wch: number) { return Math.round(wch*7+5) }
export function rowHeight(cols: Column[], v: Values, p: Typography) {
  if (!p.wrap) return p.baseHeight
  const lines = Math.max(1,...cols.map(c=>String(v[c.field] ?? '').split('\n').reduce((n,line)=>{
    const points = Array.from(line).reduce((w,ch)=>w+(ch.charCodeAt(0)>255?1:0.55)*p.size*96/72,0)
    return n+Math.max(1,Math.ceil(points/Math.max(1,columnPixels(c.wch)-8)))
  },0)))
  return Math.min(p.maxHeight,Math.max(p.baseHeight,Math.ceil(lines*p.size*1.35+6)))
}
const companies: Record<string,string> = {广东瑞航建设工程有限公司:'瑞航',广州市百信装饰工程有限公司:'百信',广州力沣建筑劳务有限公司:'力沣'}
const kinds: Record<string,Layout> = {专用发票:'special',普通发票:'ordinary',医疗门诊:'medicalSign',其他:'other'}
const signNames: Partial<Record<Layout,string>> = {special:'专票',ordinary:'普票',medicalSign:'医疗门诊',other:'其他'}

function uniqueSheetName(label:string,book:Book) {
  const stem = label.replace(/[\\/?*\[\]:]/g,'_').replace(/^'+|'+$/g,'').slice(0,31) || '明细'
  let name=stem, n=1
  while (book.sheets.some(s=>s.name.toLowerCase()===name.toLowerCase()) || name.toLowerCase()==='history') {
    const suffix='('+ ++n +')'
    name=stem.slice(0,31-suffix.length)+suffix
  }
  return name
}
function cents(value: string | number | undefined) { return Math.round((Number(value) || 0)*100) }
export function planBooks(t: ReimbursementTemplate, items: readonly BatchItem[], baseName: string, paths?: ReadonlyMap<BatchItem,string[]>): Book[] {
  const books = new Map<string,Book>()
  const indexes = new Map<Book,Map<string,Sheet>>()
  const summary = new Map<Sheet,Map<string,Values>>()
  const details = new Map<Sheet,Map<string,Detail[]>>()
  function sheet(book:Book, label:string, title:string, kind:Kind, layout:Layout, exempt=false) {
    const index = indexes.get(book)!
    const key = JSON.stringify([label,layout,exempt])
    const existing = index.get(key)
    if (existing) return existing
    const columns = t.columns[layout].filter(c=>c.visible)
    const firstExtra = columns.findIndex(c=>supplementary.has(c.field))
    const tab:Sheet={
      name:uniqueSheetName(label,book),title,kind,layout,page:t.page[kind],columns,
      merge:Math.max(1,firstExtra<0?columns.length:firstExtra),rows:[],
      sumFields:exempt?[]:kind==='payment'?['lineAmount','total','refund']:['total'],signature:layout==='handover'
    }
    book.sheets.push(tab)
    index.set(key,tab)
    return tab
  }
  function detail(tab:Sheet,values:Values,links:string[]):Detail {
    return {values, links, flagged:values.issue?['issue']:[], height:rowHeight(tab.columns,values,tab.page)}
  }
  for (const item of items) {
    const v = {...item.values}, kind=item.kind, finance=t.archive.mode==='handover' && kind==='invoice'
    const buyer=text(v.buyer) || '购买方待确认', company=companies[buyer] ?? buyer
    const suffix=t.archive.split?(v.issue?'（需要调整）':'（可直接上传）'):''
    const base=safePart(baseName.replace(/(?:（可直接上传）|（需要调整）|\.xlsx)+$/gi,'') || (kind==='invoice'?'发票':'垫资清单'))
    const name=(finance?safePart(company)+'-':'')+base+suffix+'.xlsx'
    let book=books.get(name)
    if (!book) {
      book={ name, sheets:[] }
      books.set(name,book)
      indexes.set(book,new Map())
    }
    const medical=item.invoiceKind==='医疗门诊'
    let layout:Layout = kind==='payment'?(item.variant==='送礼金额'?'gift':item.variant==='柯光鹏'?'simplePayment':'payment'):medical?'medical':company==='力沣'?'lifeng':'invoice'
    let label = item.variant || (kind==='payment'?'垫资清单':medical?'医疗':company)
    if (finance && !item.exempt) {
      const hand = sheet(book,'交接单',buyer+'费用报销登记表',kind,'handover')
      const groups = summary.get(hand) ?? new Map<string,Values>()
      summary.set(hand,groups)
      const key = JSON.stringify([item.invoiceKind,item.category])
      const g = groups.get(key) ?? {seq:groups.size+1,purpose:item.category,type:item.invoiceKind,total:0,count:0}
      g.total=(cents(g.total)+cents(v.total))/100
      g.count=Number(g.count)+1
      groups.set(key,g)
      layout=kinds[item.invoiceKind] ?? 'other'
      label=signNames[layout] ?? '其他'
    }
    const title=item.exempt?label+'（不计入费用）':finance?buyer+label+'费用报销':kind==='payment'?base:'费用报销发票'
    const tab=sheet(book,label,title,kind,layout,item.exempt)
    const links=paths?.get(item) ?? item.files.map((f,i)=>attachmentPath(t,item,f,i))
    v.attachment=links.map(p=>p.split('/').at(-1)).join('\n')
    const lines=kind==='payment' && item.lines.length?item.lines:[{}]
    lines.forEach((line,i)=>{
      const values:Values={...v,seq:tab.rows.length+1}
      for (const k of ['purpose','unit','quantity','unitPrice','lineAmount'] as const) if (text(line[k])) values[k]=line[k]
      if (i) { values.total=''; values.refund=''; values.attachment='' }
      const row=detail(tab,values,i?[]:links)
      tab.rows.push(row)
      if (finance && !item.exempt) {
        const groups=details.get(tab) ?? new Map<string,Detail[]>()
        const key=medical?'医疗':item.category
        const rows=groups.get(key) ?? []
        rows.push(row)
        groups.set(key,rows)
        details.set(tab,groups)
      }
    })
  }
  for (const [tab,groups] of summary) {
    for (const values of groups.values()) tab.rows.push(detail(tab,values,[]))
  }
  for (const [tab,groups] of details) {
    tab.rows=[]
    for (const rows of groups.values()) {
      rows[0]!.values.subtotal=rows.reduce((sum,row)=>sum+cents(row.values.total),0)/100
      for (const row of rows) {
        row.values.seq=tab.rows.length+1
        row.height=rowHeight(tab.columns,row.values,tab.page)
        tab.rows.push(row)
      }
    }
  }
  for (const book of books.values()) book.sheets.sort((a,b)=>Number(!a.signature)-Number(!b.signature) || Number(!a.sumFields.length)-Number(!b.sumFields.length))
  return [...books.values()]
}

export function typedValue(value: string | number | undefined, col: Column): string | number | Date | null {
  if (value===undefined || value==='') return null
  if (col.format==='@') return String(value)
  if (col.format==='yyyy-mm-dd') {
    const text=String(value), d=new Date(text+'T00:00:00Z')
    return /^\d{4}-\d\d-\d\d$/.test(text) && Number.isFinite(d.getTime()) && d.toISOString().startsWith(text)?d:text
  }
  if (typeof value==='number' || /^[-+]?\d+(\.\d+)?$/.test(value)) return Number(value)
  return value
}
export function displayValue(value: string | number | undefined,col: Column) {
  const v=typedValue(value,col)
  if (v instanceof Date) return v.toISOString().slice(0,10)
  if (typeof v==='number' && col.format==='#,##0.00') return formatMoney(v)
  return String(v ?? '')
}
export function total(sheet:Sheet,col:Column) {
  return sheet.rows.reduce((sum,row)=>sum+Math.round((Number(row.values[col.field]) || 0)*100),0)/100
}
