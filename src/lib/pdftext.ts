// 电子发票多是“文字型 PDF”，直接抽文字最准（不经过 OCR）。
// 同时提供按需高清渲染；worker 和中文字体映射使用本地静态文件。
import { groupPdfTextLines } from './pdf-lines.ts';
import { pdfRenderScale } from './pdf-preview.ts';
import { pdfTextRegions } from './recognition-regions.ts';

const baseUrl = import.meta.env?.BASE_URL || '/';
// Extraction, preview and OCR all create PDF.js workers. Hold the slot until
// destruction finishes, including when opening the document itself fails.
type PdfDocument = import('pdfjs-dist').PDFDocumentProxy;
interface ReadOptions { maxPages?:number; signal?:AbortSignal }
interface RenderOptions extends ReadOptions { scale?:number; firstPage?:number; timeoutMs?:number; rotation?:number; targetWidth?:number; maxPixels?:number }
const maxDocuments = 2;
const waiting: (()=>void)[] = [];
let activeDocuments = 0;
async function withPdfDocument<T>(file:Blob, signal: AbortSignal | undefined, read:(document:PdfDocument)=>Promise<T>) {
  signal?.throwIfAborted();
  if (activeDocuments < maxDocuments) activeDocuments++;
  else await new Promise<void>(resolve => waiting.push(resolve));
  try {
    signal?.throwIfAborted();
    const [pdfjs, buffer] = await Promise.all([import('pdfjs-dist'), file.arrayBuffer()]);
    signal?.throwIfAborted();
    pdfjs.GlobalWorkerOptions.workerSrc = `${baseUrl}pdf.worker.min.mjs`;
    const task = pdfjs.getDocument({
      data: new Uint8Array(buffer), cMapUrl: `${baseUrl}cmaps/`, cMapPacked: true,
      standardFontDataUrl: `${baseUrl}standard_fonts/`, wasmUrl: `${baseUrl}wasm/`, iccUrl: `${baseUrl}iccs/`,
    });
    try {
      const pdf = await task.promise;
      signal?.throwIfAborted();
      return await read(pdf);
    } finally {
      await task.destroy();
    }
  } finally {
    const next = waiting.shift();
    if (next) next();
    else activeDocuments--;
  }
}

// 返回纯文本、分行结果及归一化文字坐标，区域开关直接复用坐标。
export async function extractPdfText(file: Blob, { maxPages = 10, signal }:ReadOptions = {}) {
  return withPdfDocument(file, signal, async pdf => {
    const pages = [];
    const all = [];
    const regions = [];
    const numPages = pdf.numPages; // 供调用方复用，省一次 pdf-lib 解析
    for (let i = 1; i <= Math.min(numPages, maxPages); i++) {
      signal?.throwIfAborted();
      const page = await pdf.getPage(i);
      try {
        const content = await page.getTextContent();
        const lines = groupPdfTextLines(content.items);
        regions.push(...pdfTextRegions(content, page.getViewport({ scale: 1, rotation: 0 }), i - 1));
        pages.push({ lines });
        all.push(lines.map(line => line.text).join('\n'));
      } finally {
        page.cleanup();
      }
    }
    return { text: all.join('\n'), pages, numPages, regions };
  });
}

// 把 PDF 每页渲染成图片 dataURL，用于左侧"打印排版"预览——效果与导出的打印 PDF 一致。
// 历史上本环境对"合成 PNG-PDF"的 render 会卡死，但真实电子发票可正常渲染；这里每页加
// 超时兜底（卡住则 cancel 该页并占位），失败页返回 null，调用方据此回退到信息卡片。
// 批量预览、高清查看和 OCR 分别传入所需分辨率；导出打印 PDF 仍使用原文件。
// canvas → 对象 URL（比 toDataURL 的 base64 编码更快、内存更省）。失败回退 null。
function canvasToObjectURL(canvas:HTMLCanvasElement) {
  return new Promise<string|null>((resolve) => {
    canvas.toBlob((blob) => resolve(blob ? URL.createObjectURL(blob) : null), 'image/png');
  });
}

export async function renderPdfPages(file:Blob, { scale = 2, firstPage = 1, maxPages = 10, timeoutMs = 12000, rotation = 0, targetWidth = 0, maxPixels = 16000000, signal }:RenderOptions = {}) {
  const out: (string|null)[] = [];
  return withPdfDocument(file, signal, async pdf => {
    const start = Math.max(1, Math.floor(firstPage));
    for (let i = start; i <= Math.min(pdf.numPages, start + maxPages - 1); i++) {
      signal?.throwIfAborted();
      let page, canvas, timer;
      try {
        page = await pdf.getPage(i);
        const base = page.getViewport({ scale: 1, rotation });
        const viewport = page.getViewport({ scale: pdfRenderScale(base.width, base.height, { scale, targetWidth, maxPixels }), rotation });
        canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const task = page.render({ canvas, viewport });
        await Promise.race([
          task.promise,
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              try { task.cancel(); } catch { /* 已结束的渲染无需取消 */ }
              reject(new Error('render timeout'));
            }, timeoutMs);
          }),
        ]);
        out.push(await canvasToObjectURL(canvas));
      } catch {
        out.push(null);
      } finally {
        clearTimeout(timer);
        page?.cleanup();
        if (canvas) { canvas.width = 0; canvas.height = 0; }
      }
    }
    signal?.throwIfAborted();
    return out;
  }).catch(error => {
    for (const url of out) if (url) URL.revokeObjectURL(url);
    throw error;
  });
}
