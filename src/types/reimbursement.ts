export const layouts = ['invoice', 'lifeng', 'medical', 'payment', 'gift', 'simplePayment', 'handover', 'special', 'ordinary', 'medicalSign', 'other'] as const
export type Layout = typeof layouts[number]
export type Kind = 'invoice' | 'payment'
export const layoutLabels: Record<Layout, string> = { invoice: '通用发票', lifeng: '力沣发票', medical: '医疗发票', payment: '通用付款', gift: '送礼金额', simplePayment: '柯光鹏', handover: '交接单', special: '专票', ordinary: '普票', medicalSign: '医疗门诊签收', other: '其他票据' }
export const fields = ['date','paymentDate','buyer','seller','purpose','number','total','project','payer','type','note','status','issue','source','attachment','paid','team','deliveryNumber','unit','quantity','unitPrice','lineAmount','refund','seq','position','amount','tax','rate','subtotal','count','receiver','signer'] as const
export type Field = typeof fields[number]
export interface Column {
  field: Field
  label: string
  wch: number
  visible: boolean
  align: 'left' | 'center' | 'right'
  format: '@' | '#,##0.00' | 'yyyy-mm-dd' | 'General'
}
export interface Typography {
  font: string
  size: number
  titleFont: string
  titleSize: number
  titleBold: boolean
  titleHeight: number
  headerHeight: number
  baseHeight: number
  maxHeight: number
  totalHeight: number
  wrap: boolean
  freezeRows: number
  freezeCols: number
}
export interface ReimbursementTemplate {
  schemaVersion: 1
  id: string
  name: string
  page: Record<Kind, Typography>
  colors: { border: string, header: string, extra: string, problem: string, link: string }
  borderStyle: 'thin' | 'medium' | 'dashed' | 'dotted'
  underline: boolean
  columns: Record<Layout, Column[]>
  archive: { mode: 'buyer' | 'handover', split: boolean, invoiceDirs: string, paymentDirs: string, filename: string }
}
