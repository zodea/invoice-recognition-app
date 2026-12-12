import * as XLSX from 'xlsx'
import { expect, test } from './browser'

test('付款清单批量导入后可翻页核对，所有记录仍可选择入库', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('tab', { name: '工程付款管理' }).click()
  await page.getByRole('tab', { name: '导入清单与配图核对' }).click()
  const workspace = page.getByRole('region', { name: '导入清单与配图核对工作台' })
  const workbook = XLSX.utils.book_new()
  const records = [
    ['付款日期','收款人','金额'],
    ...Array.from({length: 65}, (_, index) => ['2026-11-10', `测试商户${index + 1}`, 100 + index]),
  ]
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(records), '合成清单')
  await workspace.locator('input[type=file]').first().setInputFiles({
    name:'合成清单.xlsx',
    mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer:Buffer.from(XLSX.write(workbook, {type:'buffer',bookType:'xlsx'})),
  })
  const rows = workspace.getByRole('article')
  await expect(rows).toHaveCount(30)
  await expect(workspace.getByRole('button', { name: '确认入库保存 (65 笔)' })).toBeEnabled()
  const pager = workspace.getByRole('navigation', { name:'导入款项分页' })
  await pager.getByRole('button', {name:'下一页'}).click()
  await pager.getByRole('button', {name:'下一页'}).click()
  await expect(rows).toHaveCount(5)
  const last = rows.filter({hasText:'测试商户65'})
  await last.getByRole('button', { name:'补全/调整' }).click()
  await expect(last.getByLabel('收款方')).toHaveValue('测试商户65')
  await last.getByRole('checkbox', {name:'勾选入库'}).uncheck()
  await expect(workspace.getByRole('button', {name:'确认入库保存 (64 笔)'})).toBeEnabled()
})
