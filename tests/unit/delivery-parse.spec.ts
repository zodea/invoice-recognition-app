import { expect, it } from 'vitest'
import { utils, read } from 'xlsx'
import { parseDoc } from '../../src/lib/parse.ts'
import { parseVlToDocs } from '../../src/lib/vl-parse.ts'
import { buildWorkbookBytes } from '../../src/lib/excel.ts'
import { buildTree, flattenForApply, promoteGroupToSite } from '../../src/lib/delivery-tree.ts'
import { sanitizeFilenamePart } from '../../src/lib/naming.ts'
import type { DeliveryFile } from '../../src/store.ts'

it('保留前导零单号、解析散行金额、忽略表头并去重', () => {
  const result = parseDoc(['测试建材经营部', '日期 2026.8.6', '单号：00012345', '品名 数量 金额',
    '碎石 袋 3 2.5 7.5', '碎石 袋 3 2.5 7.5', '跑腿费 13元', '合计 ￥20.50'])
  expect(result).toMatchObject({company: '测试建材经营部', date: '2026-08-06', orderNo: '00012345', statedTotal: 20.5})
  expect(result.items.map(it => [it.name, it.quantity, it.total])).toEqual([['碎石',3,7.5],['跑腿费',1,13]])
})

it('多页云识别按表拆单并给出金额不符的复核原因', () => {
  const body = (date: string, cost: string) => [
    '测试建材经营部', date, '<table><tr><th>材料名称</th><th>数量</th><th>单价</th><th>金额</th></tr>'+
    '<tr><td>碎石</td><td>3</td><td>4</td><td>'+cost+'</td></tr></table>',
  ].join('\n')
  const { docs } = parseVlToDocs([body('2026-08-02','18'), body('2026-08-09','12')])
  expect(docs.map(d=>d.date)).toEqual(['2026-08-02','2026-08-09'])
  expect(docs.map(d=>d.note)).toEqual([expect.stringContaining('待复核'), ''])
  expect(docs[0]?.items[0]).toMatchObject({quantity:3,unitPrice:4,total:18})
})

it('整理树保留原始文件与日期，升为工地后能按真实路径导出', () => {
  const file = new File(['test'], '2026.8.6.pdf')
  const tree = buildTree([{file,relPath:'测试工地/建材供应/2026.8.6.pdf'}])
  const group = tree.sites[0]?.groups[0]
  if (!group) throw Error('缺少整理组')
  promoteGroupToSite(tree,group.key)
  expect(flattenForApply(tree)).toMatchObject([{file,siteName:'建材供应',dateGuess:'2026-08-06',origin:'测试工地/建材供应/2026.8.6.pdf'}])
})

it('金额生成数字单元格、长单号保留文本和原件索引', () => {
  const source: Pick<DeliveryFile,'company'|'note'|'docs'> = {
    company:'测试材料厂',note:'',docs:[{id:'D',date:'2026-08-06',dateText:'2026-08-06',orderNo:'00001728239921',statedTotal:'7.5',
      _source:'测试材料厂/送货单.pdf',items:[{id:'I',name:'碎石',specification:'',unit:'袋',quantity:3,unitPrice:'2.50',total:7.5}]}],
  }
  const book = read(buildWorkbookBytes([source]),{type:'array'})
  const sheet = book.Sheets['测试材料厂']
  if (!sheet) throw Error('缺少公司工作表')
  expect(utils.sheet_to_json(sheet)).toMatchObject([{单号:'00001728239921',材料名称:'碎石',单价:2.5,总价:7.5,来源档案:'测试材料厂/送货单.pdf'}])
})

it('三种历史命名规则保留各自的标点、空格、尾点与设备名约定', () => {
  const name=' 甲  方:材料/6.0... '
  expect(sanitizeFilenamePart(name,'delivery')).toBe('甲 方_材料_6.0...')
  expect(sanitizeFilenamePart(name,'invoice')).toBe('甲方：材料／6.0')
  expect(sanitizeFilenamePart(name,'reimbursement')).toBe('甲  方_材料_6.0')
  expect(sanitizeFilenamePart('CON.pdf','reimbursement')).toBe('_CON.pdf')
  expect(sanitizeFilenamePart(' ','invoice','票据')).toBe('票据')
})
