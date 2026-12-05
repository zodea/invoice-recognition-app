import { expect, test } from './browser'
import { PDFDocument } from 'pdf-lib'

test('发票筛选可用键盘打开和取消，保持当前工作台', async ({page}) => {
  await page.goto('/')
  const workspace = page.getByRole('tab', {name:'发票工作台'})
  await workspace.click()
  const filters = page.getByRole('button',{name:'筛选与入账',exact:true})
  await filters.focus()
  await filters.press('Enter')
  const intake = page.getByRole('combobox',{name:'入账检查',exact:true})
  await expect(intake).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(intake).toBeHidden()
  await expect(filters).toBeFocused()
  await expect(workspace).toHaveAttribute('aria-selected','true')
  const shortcutsHandled = () => page.evaluate(() => !window.dispatchEvent(new KeyboardEvent('keydown',{
    altKey:true,key:'Enter',cancelable:true,
  })))
  expect(await shortcutsHandled()).toBe(true)
  await page.getByRole('tab',{name:'每日记账'}).click()
  expect(await shortcutsHandled()).toBe(false)
  await workspace.click()
  expect(await shortcutsHandled()).toBe(true)
})

test('按当前搜索结果移除发票，接着核对下一张或紧邻的上一张', async ({page}) => {
  await page.goto('/')
  await page.getByRole('tab', {name:'发票工作台'}).click()
  const files = []
  for (const [index, name] of ['组合首张','隐藏发票','组合中间','组合末张'].entries()) {
    const pdf = await PDFDocument.create()
    pdf.addPage().drawText(`Invoice fixture 2026-11-${10 + index}`)
    files.push({name:name+'.pdf',mimeType:'application/pdf',buffer:Buffer.from(await pdf.save())})
  }
  await page.locator('.invoice-upload-actions input[type=file]').first().setInputFiles(files)
  const list = page.getByRole('complementary', {name:'票据列表'})
  await expect(list.getByText('4 张', {exact:true})).toBeVisible()
  const search = page.getByRole('searchbox', {name:'搜索发票'})
  await search.fill('组合')
  await search.press('Enter')
  await expect(list.getByText('3 张', {exact:true})).toBeVisible()
  const selected = (name:string) => expect(list.getByRole('button', {name:new RegExp(name)})).toHaveAttribute('aria-pressed', 'true')
  await list.getByRole('button', {name:/组合中间/}).click()
  const remove = page.getByRole('region', {name:'票面核心信息'}).getByRole('button', {name:'移除',exact:true})
  await remove.click()
  await selected('组合末张')
  await remove.click()
  await selected('组合首张')
})
