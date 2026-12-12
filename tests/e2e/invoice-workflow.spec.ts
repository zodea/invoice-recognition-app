import { readFile } from 'node:fs/promises'
import { expect, test } from './browser'
import { PDFDocument } from 'pdf-lib'
import * as XLSX from 'xlsx'

test('导入文字 PDF，复核并匹配分供方，保存原件，导出后重新打开台账', async ({ page, context }) => {
  const number = '26123456789012345678'
  const seller = '合成样例建材有限公司'
  const buyer = '合成样例采购有限公司'
  const sheet = await context.newPage()
  await sheet.setContent(`<meta charset="utf-8"><h1>电子发票（普通发票）</h1>
    <p>发票号码：${number}</p><p>开票日期：2026年11月10日</p>
    <p>购买方名称：${buyer}</p><p>销售方名称：样例建材</p>
    <p>价税合计（小写）￥106.00</p>`)
  const pdf = await sheet.pdf({ format: 'A4', displayHeaderFooter: false })
  await sheet.close()

  // Preload the new repository in an isolated origin before the application boots.
  await page.route('**/setup-profile',route=>route.fulfill({contentType:'text/html',body:'<title>合成档案</title>'}))
  await page.goto('/setup-profile')
  await page.evaluate(({buyer,seller})=>new Promise<void>((resolve,reject)=>{
    const open=indexedDB.open('songhuodan-local-data',1)
    open.onupgradeneeded=()=>open.result.createObjectStore('state')
    open.onerror=()=>reject(open.error)
    open.onsuccess=()=>{
      const db=open.result,tx=db.transaction('state','readwrite')
      tx.objectStore('state').put({revision:1,values:{
        'expenseDirectory.v1': JSON.stringify({buyers:[buyer]}),
        'supplierDb.v1': JSON.stringify([{id:'s1',name:seller,aliases:['样例建材']}])
      }},'current')
      tx.oncomplete=()=>{db.close();resolve()}
      tx.onabort=()=>reject(tx.error)
    }
  }),{buyer,seller})
  await page.addInitScript(()=>Object.defineProperty(window,'showDirectoryPicker',{configurable:true,value:undefined}))
  await page.goto('/')
  await page.getByRole('tab', { name: '发票工作台' }).click()
  await page.locator('.invoice-upload-actions input[type=file]').first().setInputFiles({
    name: '合成发票.pdf', mimeType: 'application/pdf', buffer: pdf,
  })
  const fields = page.getByRole('region', { name: '票面核心信息' })
  await expect(fields.getByLabel('发票号码')).toHaveValue(number, {timeout:20_000})
  await expect(page.locator('.review-workspace')).toContainText('106.00')
  // 对照原件补全开户名称，检查匹配结果，再明确保存。
  await fields.getByRole('textbox', { name: /^销售方/ }).fill(seller)
  await expect(fields.getByText('已匹配分供方：' + seller, { exact: false })).toBeVisible()
  await fields.getByRole('combobox', { name: '购买方' }).fill(buyer)
  await fields.getByRole('combobox', { name: '购买方' }).press('Enter')
  await page.getByRole('button', { name: '确认保存', exact: true }).click()
  await expect(page.getByRole('button', { name: '确认保存', exact: true })).toHaveCount(0)
  await page.getByRole('checkbox', { name: '选择 合成发票.pdf 用于打印' }).check()
  await page.getByRole('button', { name: '打印与导出', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '打印排版与批量导出' })
  const slot = dialog.locator('button.print-slot').first()
  await slot.click({button:'right'})
  const enlarge = page.getByRole('menuitem',{name:/放大/})
  await expect(enlarge).toBeVisible()
  await enlarge.focus()
  await enlarge.press('Enter')
  const exitZoom = dialog.getByRole('button',{name:/退出/})
  await expect(exitZoom).toBeFocused()
  await page.keyboard.press('=')
  await expect(dialog.getByRole('slider',{name:'打印预览缩放比例'})).toHaveValue('125')
  await page.keyboard.press('Escape')
  await expect(slot).toBeFocused()
  await dialog.getByRole('button',{name:'报销表与模板'}).click()
  const editor=page.getByRole('dialog',{name:'报销模板与排版'})
  await expect(editor.getByRole('table').last()).toContainText(seller)
  await editor.getByLabel('正文字号').fill('17')
  await editor.getByLabel('模板名称').fill('合成报销规范')
  await editor.getByRole('button',{name:'另存为新模板'}).click()
  await expect(editor.getByRole('status')).toContainText('已保存')
  await editor.getByLabel('正文字号').fill('19')
  await editor.getByRole('button',{name:'保存更新'}).click()
  await editor.getByRole('button',{name:'关闭',exact:true}).click()
  await dialog.getByRole('button',{name:'报销表与模板'}).click()
  await expect(editor.getByLabel('正文字号')).toHaveValue('19')
  const archivePending=page.waitForEvent('download')
  await editor.getByRole('button',{name:'导出报销包'}).click()
  const zipFile=await archivePending
  const zipPath=await zipFile.path()
  if(!zipPath) throw Error('缺少报销 ZIP')
  const zip=await readFile(zipPath)
  expect(zip.includes(Buffer.from('发票报销表'))).toBe(true)
  const contents=XLSX.CFB.read(zip,{type:'buffer'})
  const entry=contents.FileIndex.find((f:{name:string})=>f.name.endsWith('.xlsx'))
  if(!entry?.content) throw Error('压缩包缺少报销工作簿')
  const bookData=XLSX.read(entry.content,{type:'array'})
  expect(bookData.SheetNames.length).toBeGreaterThan(0)
  await editor.getByRole('button',{name:'关闭',exact:true}).click()
  async function download(label: string) {
    const pending = page.waitForEvent('download')
    await dialog.getByRole('button', { name: label, exact: true }).click()
    const path = await (await pending).path()
    if (!path) throw new Error('缺少下载文件：' + label)
    return readFile(path)
  }
  const book = XLSX.read(await download('导出 Excel'), { type: 'buffer' })
  const detail = book.Sheets['开票明细']
  if (!detail) throw new Error('缺少开票明细')
  expect(XLSX.utils.sheet_to_json(detail)).toContainEqual(expect.objectContaining({
    发票号码: number, 销售方: seller, 价税合计: 106,
  }))
  expect((await PDFDocument.load(await download('打印版 PDF'))).getPageCount()).toBe(1)

  await page.reload()
  await page.getByRole('tab', { name: /历史进项台账/ }).click()
  await page.getByRole('button', { name: '查看全部发票清单' }).click()
  const row = page.getByRole('row').filter({ has: page.getByRole('checkbox', { name: '选择发票 ' + number }) })
  await expect(row).toContainText(seller)
  await expect(row).toContainText('106')
  await expect(row).toContainText('已关联')
  await row.getByRole('button', { name: '编辑', exact: true }).click()
  const review = page.getByRole('region', { name: '编辑与复核发票' })
  for (const viewport of [{width:1440,height:900},{width:620,height:900}]) {
    await page.setViewportSize(viewport)
    const form = await review.boundingBox()
    const buyer = await review.getByRole('combobox', { name: '购买方' }).boundingBox()
    const heading = await review.getByRole('heading', { name: '编辑与复核' }).boundingBox()
    expect(buyer!.width).toBeGreaterThan(form!.width * .75)
    expect(buyer!.y).toBeGreaterThan(heading!.y + heading!.height)
  }
  await page.getByRole('dialog', { name: '发票详情' }).getByRole('button', {name:'关闭详情',exact:true}).click()
  await page.setViewportSize({width:1440,height:900})
  const remove = row.getByRole('button', { name: '删除', exact: true })
  await remove.click()
  const confirm = page.getByRole('alertdialog', { name: '删除 1 张发票' })
  await expect(confirm.getByRole('button', { name: '取消' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(confirm).toHaveCount(0)
  await expect(remove).toBeFocused()
  await expect(row).toBeVisible()
})
