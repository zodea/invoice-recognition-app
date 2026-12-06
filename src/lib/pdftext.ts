// 电子发票多是“文字型 PDF”，直接抽文字最准（不经过 OCR）。
// 同时提供按需高清渲染；worker 和中文字体映射使用本地静态文件。
import { groupPdfTextLines } from './pdf-lines.ts';
import { pdfRenderScale } from './pdf-preview.ts';
import { pdfTextRegions } from './recognition-regions.ts';

const baseUrl = import.meta.env?.BASE_URL || '/';
type PdfDocument = import('pdfjs-dist').PDFDocumentProxy;
type Worker = InstanceType<typeof import('pdfjs-dist').PDFWorker>;
interface ReadOptions { maxPages?:number; signal?:AbortSignal }
interface RenderOptions extends ReadOptions { scale?:number; firstPage?:number; timeoutMs?:number; rotation?:number; targetWidth?:number; maxPixels?:number; maxEdge?:number }

function slots(limit: number) {
  let available = limit;
  const waiting: (() => void)[] = [];
  return async function run<T>(operation: () => Promise<T>) {
    if (available) available--;
    else await new Promise<void>(resolve => waiting.push(resolve));
    try { return await operation(); }
    finally {
      const next = waiting.shift();
      if (next) next();
      else available++;
    }
  };
}
const documentSlots = slots(4);
const renderSlots = slots(2);
const unmanagedSlots = slots(2);
const workers: Worker[] = [];

async function withPdfDocument<T>(file: Blob, signal: AbortSignal | undefined, read: (document: PdfDocument) => Promise<T>, textOnly = false) {
  signal?.throwIfAborted();
  const pdfjs = await import('pdfjs-dist');
  return (pdfjs.PDFWorker ? documentSlots : unmanagedSlots)(async () => {
    signal?.throwIfAborted();
    const buffer = await file.arrayBuffer();
    signal?.throwIfAborted();
    pdfjs.GlobalWorkerOptions.workerSrc = `${baseUrl}pdf.worker.min.mjs`;
    const worker = pdfjs.PDFWorker ? workers.pop() ?? new pdfjs.PDFWorker() : undefined;
    try {
      await worker?.promise;
      const task = pdfjs.getDocument({
        worker, disableWorkerRendering: textOnly, data: new Uint8Array(buffer), cMapUrl: `${baseUrl}cmaps/`, cMapPacked: true,
        standardFontDataUrl: `${baseUrl}standard_fonts/`, wasmUrl: `${baseUrl}wasm/`, iccUrl: `${baseUrl}iccs/`,
      });
      try {
        const pdf = await task.promise;
        signal?.throwIfAborted();
        return await read(pdf);
      } finally { await task.destroy(); }
    } catch (error) {
      // A malformed or password-protected file does not invalidate the worker port.
      const documentError = error instanceof Error && ['InvalidPDFException', 'PasswordException', 'ResponseException', 'AbortError'].includes(error.name);
      if (!documentError) worker?.destroy();
      throw error;
    } finally {
      if (worker && !worker.destroyed) workers.push(worker);
    }
  });
}

// 返回纯文本、分行结果及归一化文字坐标，区域开关直接复用坐标。
export async function extractPdfText(file: Blob, { maxPages = 10, signal }:ReadOptions = {}) {
  return withPdfDocument(file, signal, async pdf => {
    const pages = [];
    const all = [];
    const regions = [];
    let firstPageSize: { width: number, height: number } | undefined;
    const numPages = pdf.numPages; // 供调用方复用，省一次 pdf-lib 解析
    for (let i = 1; i <= Math.min(numPages, maxPages); i++) {
      signal?.throwIfAborted();
      const page = await pdf.getPage(i);
      try {
        const content = await page.getTextContent();
        const lines = groupPdfTextLines(content.items);
        const viewport = page.getViewport({ scale: 1, rotation: 0 });
        if (i === 1) firstPageSize = { width: viewport.width, height: viewport.height };
        regions.push(...pdfTextRegions(content, viewport, i - 1));
        pages.push({ lines });
        all.push(lines.map(line => line.text).join('\n'));
      } finally {
        page.cleanup();
      }
    }
    return { text: all.join('\n'), pages, numPages, regions, firstPageSize };
  }, true);
}

// 把 PDF 每页渲染成图片 dataURL，用于左侧"打印排版"预览——效果与导出的打印 PDF 一致。
// 历史上本环境对"合成 PNG-PDF"的 render 会卡死，但真实电子发票可正常渲染；这里每页加
// 超时兜底（卡住则 cancel 该页并占位），失败页返回 null，调用方据此回退到信息卡片。
// 批量预览、高清查看和 OCR 分别传入所需分辨率；导出打印 PDF 仍使用原文件。
// canvas → 对象 URL（比 toDataURL 的 base64 编码更快、内存更省）。失败回退 null。
async function canvasToObjectURL(canvas: HTMLCanvasElement, thumbnail: boolean) {
  const encode = (type: string) => new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, 0.85));
  const webp = thumbnail ? await encode('image/webp').catch(() => null) : null;
  const blob = webp ?? await encode('image/png');
  return blob ? URL.createObjectURL(blob) : null;
}

async function drawPage(pdf: PdfDocument, number: number, options: RenderOptions) {
  const { rotation = 0, timeoutMs = 12000, maxEdge = 8192, signal } = options;
  signal?.throwIfAborted();
  const page = await pdf.getPage(number);
  let canvas: HTMLCanvasElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const base = page.getViewport({ scale: 1, rotation });
    const scale = Math.min(pdfRenderScale(base.width, base.height, options), maxEdge / Math.max(base.width, base.height));
    const viewport = page.getViewport({ scale, rotation });
    canvas = document.createElement('canvas');
    canvas.width = Math.min(maxEdge, Math.ceil(viewport.width));
    canvas.height = Math.min(maxEdge, Math.ceil(viewport.height));
    const task = page.render({ canvas, viewport });
    await Promise.race([task.promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        try { task.cancel(); } catch { /* already settled */ }
        reject(new Error('render timeout'));
      }, timeoutMs);
    })]);
    signal?.throwIfAborted();
    return canvas;
  } catch (error) {
    if (canvas) canvas.width = canvas.height = 0;
    throw error;
  } finally {
    clearTimeout(timer);
    page.cleanup();
  }
}

export async function renderPdfPageToCanvas(file: Blob, pageNumber: number, options: RenderOptions = {}) {
  return renderSlots(() => withPdfDocument(file, options.signal, async pdf => {
    const canvas = await drawPage(pdf, pageNumber, options);
    return { canvas, width: canvas.width, height: canvas.height };
  })).catch(() => { options.signal?.throwIfAborted(); return null; });
}

export async function renderPdfPages(file: Blob, options: RenderOptions = {}) {
  const { firstPage = 1, maxPages = 10, signal } = options;
  const out: (string|null)[] = [];
  return renderSlots(() => withPdfDocument(file, signal, async pdf => {
    const start = Math.max(1, Math.floor(firstPage));
    for (let i = start; i <= Math.min(pdf.numPages, start + maxPages - 1); i++) {
      signal?.throwIfAborted();
      let canvas;
      try {
        canvas = await drawPage(pdf, i, options);
        out.push(await canvasToObjectURL(canvas, (options.maxPixels ?? Infinity) <= 360000));
      } catch { out.push(null); }
      finally { if (canvas) canvas.width = canvas.height = 0; }
    }
    signal?.throwIfAborted();
    return out;
  })).catch(error => {
    for (const url of out) if (url) URL.revokeObjectURL(url);
    throw error;
  });
}
