import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { PDFDocument } from 'pdf-lib'
import * as XLSX from 'xlsx'
import { expect, test } from './browser'

test('送货单文件夹匹配分供方，核对明细后分别导出可读取的 PDF 和 Excel', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: undefined })
    localStorage.setItem('supplierDb.v1', JSON.stringify([{
      id: 'fixture', name: '合成材料供应公司', aliases: ['合成建材'], purchases: [], payments: [],
    }]))
  })
  await page.goto('/')
  await page.getByRole('tab', { name: '送货单整理' }).click()
  const area = page.getByRole('region', {name:'送货单整理', exact:true})
  const manage = area.getByRole('button', {name:'管理工地'})
  await manage.click()
  await expect(page.getByRole('dialog', {name:'管理项目分区'})).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(manage).toBeFocused()

  const root = testInfo.outputPath('甲工地')
  const supplier = path.join(root, '合成建材')
  await mkdir(supplier, { recursive: true })
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 1000
    canvas.height = 600
    const context = canvas.getContext('2d')
    if (!context) throw new Error('浏览器不支持合成票面')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.fillStyle = '#111'
    context.fillText('2026-06-08 delivery', 60, 45)
    return canvas.toDataURL('image/png').slice('data:image/png;base64,'.length)
  })
  await writeFile(path.join(supplier, '2026-06-08-送货单.png'), Buffer.from(data, 'base64'))
  await area.locator('input[webkitdirectory]').first().setInputFiles(root)
  await expect(area.getByRole('heading', { name: /整理树/ })).toBeVisible()
  await expect(area.locator('input[list="supplier-name-list"]')).toHaveValue('合成材料供应公司')
  await area.getByRole('button', { name: /确认导入/ }).click()
  await expect(area.getByPlaceholder('按红章核对')).toHaveValue('合成材料供应公司')
  await expect(area.getByPlaceholder('YYYY-MM-DD')).toHaveValue('2026-06-08')
  await area.getByRole('combobox', {name:'筛选供应商'}).click()
  await area.getByRole('option', {name:'合成材料供应公司'}).click()
  await area.getByLabel('第 1 行材料名称').fill('细石粉')
  await area.getByLabel('第 1 行数量').fill('3')
  await area.getByLabel('第 1 行单价').fill('8.50')
  await area.getByPlaceholder('核对原图').fill('25.5')
  await expect(area.getByLabel('第 1 行总价')).toHaveValue('25.5')
  await expect(area.getByText('平账', {exact:true})).toBeVisible()
  await area.getByRole('button', {name:'放大送货单'}).click()
  await expect(area.getByRole('button', {name:'重置送货单缩放'})).toHaveText('125%')
  await area.getByRole('button', {name:'重置送货单缩放'}).click()
  await expect(area.getByRole('button', {name:'重置送货单缩放'})).toHaveText('100%')

  const [pdf, excel] = await Promise.all([
    page.waitForEvent('download', item => item.suggestedFilename().endsWith('.pdf')),
    page.waitForEvent('download', item => item.suggestedFilename().endsWith('.xlsx')),
    area.getByRole('button', {name:'导出到文件夹'}).click(),
  ])
  const pdfPath = await pdf.path(), excelPath = await excel.path()
  if (!pdfPath || !excelPath) throw new Error('导出文件缺失')
  expect((await PDFDocument.load(await readFile(pdfPath))).getPageCount()).toBe(1)
  const book = XLSX.read(await readFile(excelPath))
  const sheet = book.Sheets['合成材料供应公司']
  expect(sheet?.C2?.v).toBe('细石粉')
  expect(sheet?.F2?.v).toBe(25.5)
  expect(sheet?.I2?.v).toContain('.pdf')
})
