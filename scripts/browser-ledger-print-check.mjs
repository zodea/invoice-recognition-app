import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const { chromium } = await import(process.env.BROWSER_TEST_PLAYWRIGHT || 'playwright');
const pdf = await PDFDocument.create();
const original = pdf.addPage([595, 842]);
original.setCropBox(0, 430, 595, 412);
original.drawText('Synthetic invoice', { x: 35, y: 760, font: await pdf.embedFont(StandardFonts.Helvetica) });
const bytes = [...await pdf.save()];
const browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_TEST_EXECUTABLE });
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 1000 }, deviceScaleFactor: 1.5 });
  await page.goto(process.env.BROWSER_TEST_URL || 'http://127.0.0.1:5173');
  await page.getByRole('tab', { name: '历史进项台账' }).click();
  await page.getByLabel('全选当前页', { exact: true }).waitFor();
  await page.waitForFunction(() => window.__inv?.invoiceStore);
  await page.evaluate(async bytes => {
    const { saveLedgerAttachment } = await import('/src/lib/ledger-attachments.js');
    const store = window.__inv.invoiceStore;
    store.perPage = 2;
    const entries = Array.from({ length: 20 }, (_, index) => {
      const number = `269900000000000${String(index).padStart(5, '0')}`;
      return { key: number, number, date: '2026-11-09', buyer: '测试购买方', seller: '测试销售方', total: 106 };
    });
    const file = new File([new Uint8Array(bytes)], 'fixture.pdf', { type: 'application/pdf' });
    await Promise.all(entries.map(entry => saveLedgerAttachment(entry.key, file)));
    store.ledger = Object.fromEntries(entries.map(entry => [entry.key, entry]));
  }, bytes);
  await page.getByLabel('全选当前页', { exact: true }).check();
  await page.getByRole('button', { name: '批量打印排版预览' }).click();
  const print = page.getByRole('dialog', { name: '所选发票打印预览' });
  const firstPage = print.getByRole('img', { name: '打印排版第 1 页' });
  await firstPage.evaluate(image => image.decode());
  const dimensions = await firstPage.evaluate(image => ({
    pixels: image.naturalWidth,
    displayPixels: Math.floor(image.getBoundingClientRect().width * devicePixelRatio),
  }));

  const exportButton = print.getByRole('button', { name: '导出合并 PDF' });
  const [download] = await Promise.all([page.waitForEvent('download'), exportButton.click()]);
  assert.match(download.suggestedFilename(), /\.pdf$/);

  await page.evaluate(() => {
    const commands = [];
    window.printExportTest = { commands, result: 'save' };
    window.__TAURI_INTERNALS__ = { async invoke(command, args) {
      commands.push({ command, args });
      if (command === 'pick_export_dir') return window.printExportTest.result === 'cancel' ? null : 'C:/test-export';
      if (command === 'write_export_file') {
        if (window.printExportTest.result === 'fail') throw new Error('写入失败');
        return args.fileName;
      }
      throw new Error(`Unexpected command ${command}`);
    } };
  });
  await exportButton.click();
  await exportButton.waitFor();
  const calls = await page.evaluate(() => window.printExportTest.commands);
  const problems = [];
  if (dimensions.pixels < dimensions.displayPixels) problems.push(`预览图只有 ${dimensions.pixels}px，屏幕需要 ${dimensions.displayPixels}px`);
  if (calls.length !== 2) problems.push(`桌面版导出只调用了 ${calls.length} 次保存命令`);
  assert.deepEqual(problems, []);
  assert.deepEqual(calls.map(call => call.command), ['pick_export_dir', 'write_export_file']);
  assert.equal(calls[1].args.root, 'C:/test-export');
  assert.match(calls[1].args.fileName, /\.pdf$/);
  const merged = await PDFDocument.load(Buffer.from(calls[1].args.dataBase64, 'base64'));
  assert.equal(merged.getPageCount(), 10);
  await print.getByText(/已保存/).waitFor();

  await page.evaluate(() => { window.printExportTest.result = 'cancel'; });
  await exportButton.click();
  await exportButton.waitFor();
  assert.equal(await page.evaluate(() => window.printExportTest.commands.length), 3);

  await page.evaluate(() => { window.printExportTest.result = 'fail'; });
  await exportButton.click();
  await print.getByText(/导出失败.*写入失败/).waitFor();
  assert.equal(await exportButton.isEnabled(), true);

  await print.getByRole('button', { name: '下一页' }).click();
  await print.getByRole('img', { name: '打印排版第 2 页' }).evaluate(image => image.decode());
  console.log('20 张发票浏览器下载、桌面导出保存/取消/失败、高清预览与翻页验证通过');
} finally {
  await browser.close();
}
