import { expect, test } from './browser'
import * as XLSX from 'xlsx'

test('单价表按供应商显示报价，勾选、并组、拆分及列宽调整', async ({ page }) => {
  const book = XLSX.utils.book_new()
  for (const [name, cost] of [['合成甲', 6], ['合成乙', 9]] as const) {
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
      ['材料', '单位', '单价'], ['石粉', '袋', cost], ['细石粉', '袋', cost + 1],
    ]), name)
  }
  await page.goto('/')
  await page.getByRole('tab', { name: '单价对比' }).click()
  await page.getByRole('button', { name: '矩阵表' }).click()
  const table = page.getByRole('table', { name: '材料单价对比' })
  await expect(table).toContainText('还没有可对比的明细')
  await page.getByRole('button', { name: '导入历史 Excel' }).click()
  await page.getByRole('dialog').locator('input[type=file]').setInputFiles({
    name: '送货单整理汇总.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }),
  })
  await expect(table.getByRole('columnheader', { name: '合成乙' })).toBeVisible()
  const first = table.locator('tbody tr').first()
  await expect(first).toContainText('合成甲')
  await table.getByRole('checkbox', { name: '选择第 1 行' }).click()
  const all = table.getByRole('checkbox', { name: '全选当前表格' })
  await expect(all).toHaveAttribute('aria-checked', 'mixed')
  await all.click()
  await expect(all).toBeChecked()
  await page.getByRole('button', { name: '并组所选' }).click()
  await expect(table.locator('tbody tr')).toHaveCount(1)
  await table.getByRole('button', { name: '拆分' }).click()
  await expect(table.locator('tbody tr')).toHaveCount(2)
  const handle = table.getByRole('separator', { name: '调整单位列宽' })
  const oldWidth = Number(await handle.getAttribute('aria-valuenow'))
  await handle.focus()
  await page.keyboard.press('ArrowRight')
  await expect(handle).toHaveAttribute('aria-valuenow', String(oldWidth + 8))
  const bounds = await handle.boundingBox()
  if (!bounds) throw new Error('列宽调整柄缺失')
  const x = bounds.x + bounds.width / 2
  const y = bounds.y + bounds.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 36, y)
  await page.mouse.up()
  await expect(handle).toHaveAttribute('aria-valuenow', String(oldWidth + 44))
})

test('分供方列表按行打开对应详情，采购和支付保留独立的删除操作', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('supplierDb.v1', JSON.stringify([{ id: 'supplier', name: '合成建材公司', aliases: ['建材'],
      purchases: [{ id: 'purchase', item: '试验材料', total: 30 }],
      payments: [{ id: 'payment', amount: 10, note: '试验付款' }] }]))
  })
  await page.goto('/')
  await page.getByRole('tab', { name: '分供方库' }).click()
  await page.getByRole('button', { name: /合成建材公司/ }).click()
  await page.getByRole('button', { name: '完整往来与附件' }).click()
  const dialog = page.getByRole('dialog', { name: '合成建材公司' })
  await dialog.getByRole('tab', { name: '送货与物资' }).click()
  const purchases = dialog.getByRole('table', { name: '采购记录' })
  await expect(purchases).toContainText('试验材料')
  await purchases.getByRole('button', { name: '删除', exact: true }).click()
  await expect(purchases).toHaveCount(0)
  await dialog.getByRole('tab', { name: '付款管理' }).click()
  const payments = dialog.getByRole('table', { name: '支付记录' })
  await expect(payments).toContainText('试验付款')
})
