import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { groupPdfTextLines } from '../../src/lib/pdf-lines.ts';

const require = createRequire(import.meta.url);
const pdfjsRoot = path.dirname(require.resolve('pdfjs-dist/package.json'));
const assetDir = name => path.join(pdfjsRoot, name).split(path.sep).join('/') + '/';

// 手动批处理和回归脚本共用同一套中文字体映射、分行及资源回收逻辑。
export async function extractText(fileOrBytes) {
  const data = new Uint8Array(typeof fileOrBytes === 'string' ? fs.readFileSync(fileOrBytes) : fileOrBytes);
  const task = pdfjs.getDocument({ data, useSystemFonts: true, verbosity: 0,
    cMapUrl: assetDir('cmaps'), standardFontDataUrl: assetDir('standard_fonts'),
    wasmUrl: assetDir('wasm'), iccUrl: assetDir('iccs'), useWorkerFetch: false });
  try {
    const pdf = await task.promise;
    const out = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      try { out.push(...groupPdfTextLines((await page.getTextContent()).items).map(line => line.text)); }
      finally { page.cleanup(); }
    }
    return out.join('\n');
  } finally { await task.destroy(); }
}
