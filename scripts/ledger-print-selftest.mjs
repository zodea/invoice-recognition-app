import assert from 'node:assert/strict';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { buildPrintLayout } from '../src/lib/invoice-layout.js';
import { extractText } from './lib/pdf-text.mjs';

const original = await PDFDocument.create();
const page = original.addPage([595, 842]);
// The invoice occupies the upper half of the underlying page. Its crop
// extends a few points beyond the MediaBox, as some invoice PDFs do.
page.setCropBox(0, 430, 610, 434);
page.drawText('Invoice content', { x: 35, y: 760, font: await original.embedFont(StandardFonts.Helvetica) });
const bytes = await original.save();
const file = new Blob([bytes], { type: 'application/pdf' });
const merged = await buildPrintLayout([{ name: 'invoice.pdf', blob: file }], { perPage: 2 });
const result = await PDFDocument.load(merged);
const embedded = result.context.enumerateIndirectObjects()
  .map(([, object]) => object.dict)
  .find(dict => dict?.get(PDFName.of('Subtype'))?.toString() === '/Form');
assert.ok(embedded, '排版应直接嵌入 PDF 页面');
assert.equal(embedded.get(PDFName.of('BBox')).toString(), '[ 0 430 595 842 ]', '排版应使用原件的可见区域');
assert.equal(embedded.get(PDFName.of('Matrix')).toString(), '[ 1 0 0 1 0 -430 ]', '应把票面移到排版槽位内');
assert.equal((await extractText(merged)).trim(), 'Invoice content', '导出应保留可以选取的原件文字');
assert.deepEqual(new Uint8Array(await file.arrayBuffer()), bytes, '排版不得改动原件');
console.log('合并 PDF 使用票面可见区域，保留文字和原件');
