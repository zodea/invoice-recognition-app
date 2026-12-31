// 本地 OCR 统一入口：
// 1. Tauri 桌面端优先调用 Rust 原生 PP-OCRv5 黄金混合引擎（DirectML GPU / CPU 自适应 + 图框/表格线解析）；
// 2. 网页同步模式优先调用本机服务端 POST /api/v1/ocr（共享同一套 PP-OCRv5 模型与预处理）；
// 3. 仅当原生/服务端均不可用时，最后兜底回退到浏览器内置 @paddlejs-models/ocr。

import { ocrTextRegions } from './recognition-regions.ts';
import { remoteAttachments } from './local-data.ts';
import { isTauri, invokeTauri } from './platform.ts';
import { bytesToBase64 } from './file-utils.ts';

export type OcrEnhanceMode = 'none' | 'red_stamp_suppress' | 'contrast_upscale';
export interface OcrPage { dataUrl:string, pageIndex?:number, canvas?:HTMLCanvasElement }
export interface OcrFrame { x: number, y: number, width: number, height: number, kind: 'table' | 'document' | 'box' | string }
export interface OcrTableCell { row: number, col: number, x: number, y: number, width: number, height: number, text: string, score: number }
export interface OcrTable { x: number, y: number, width: number, height: number, rows: string[][], cells: OcrTableCell[] }
export interface OcrLayoutMeta { frames: OcrFrame[], tables: OcrTable[], rotation: number, provider?: string, engine?: string, page: number }

export type OcrRegion = ReturnType<typeof ocrTextRegions>[number] & {
  score?: number;
  blockId?: number;
  tableId?: number;
  row?: number;
  col?: number;
  lowConfidence?: boolean;
};
type OnRegions = (regions: OcrRegion[]) => void;
type OnLayout = (layout: OcrLayoutMeta) => void;
type OcrResult = Awaited<ReturnType<typeof import('@paddlejs-models/ocr').recognize>>;

interface FastOcrOptions {
  enhance?: OcrEnhanceMode;
  autoRotate?: boolean;
  detectFrames?: boolean;
  maxEdge?: number;
  boxThresh?: number;
  unclipRatio?: number;
}

interface FastOcrPayload {
  lines: string[];
  regions: OcrRegion[];
  frames?: OcrFrame[];
  tables?: OcrTable[];
  rotation?: number;
  provider?: string;
  engine?: string;
}

const runtime = globalThis as typeof globalThis & { Module?:object, scheduler?:{ postTask(fn:()=>void,options:{priority:'background'}):Promise<void> } };
let ocrMod: typeof import('@paddlejs-models/ocr') | null = null;
let initPromise: Promise<void> | null = null;
let initialized = false;
let serverOcrDisabled = false;
let tauriOcrDisabled = false;

export function hasFastOcr() {
  return (isTauri() && !tauriOcrDisabled) || (Boolean(remoteAttachments()) && !serverOcrDisabled);
}

const INIT_TIMEOUT_MS = 90000; // 本地模型加载通常 <5s；留余量给低配机器首次编译 WebGL
const RECOGNIZE_TIMEOUT_MS = 90000; // 单页识别上限（大图慢机兜底）

function withTimeout<T>(promise: Promise<T>, ms: number, message: string) {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise.finally?.(() => clearTimeout(timer)) ?? promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]);
}

async function loadLib() {
  if (ocrMod) return ocrMod;
  if (typeof runtime.Module === "undefined") runtime.Module = {};
  ocrMod = await import("@paddlejs-models/ocr");
  return ocrMod;
}

function modelBase() {
  const base = import.meta.env?.BASE_URL || '/';
  return new URL(`${base}ocr-models`, location.href).href;
}

export function initOcr(onProgress?: (message:string)=>void) {
  if (!initPromise) {
    if (onProgress) onProgress("正在加载 OCR 模型（本地内置，无需联网）…");
    initPromise = (async () => {
      const m = await loadLib();
      const base = modelBase();
      // init(det模型路径, rec模型路径)：字符串，须以 model.json 结尾
      await withTimeout(
        m.init(`${base}/det/model.json`, `${base}/rec/model.json`),
        INIT_TIMEOUT_MS,
        "OCR 模型加载超时。请确认应用文件完整（public/ocr-models/），或重启应用后重试。"
      );
      initialized = true;
    })().catch((err) => {
      initPromise = null; // 允许重试
      const msg = String((err && err.message) || err);
      const error = new Error(/超时|timeout/i.test(msg) ? msg : `OCR 模型加载失败：${msg}（模型已内置本地，一般无需联网；若持续失败请重启应用）`);
      error.name = 'OcrInitializationError';
      throw error;
    });
  }
  return initPromise;
}

function loadImage(src:string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("图片加载失败（页图可能已被释放，请重新打开文件）"));
    img.src = src;
  });
}

// 兼容不同返回结构，统一取出文本行数组。
function extractLines(res:OcrResult) {
  if (!res) return [];
  if (Array.isArray(res)) return res.map(String);
  if (Array.isArray(res.text)) return res.text.map(String);
  if (Array.isArray(res.words)) return res.words.map((w) => (typeof w === "string" ? w : w.text || ""));
  return [];
}

export function downscaleImageForOcr(source: HTMLImageElement | HTMLCanvasElement, maxEdge = 1600) {
  const width = ('naturalWidth' in source && source.naturalWidth) || source.width;
  const height = ('naturalHeight' in source && source.naturalHeight) || source.height;
  const ratio = maxEdge / Math.max(width, height);
  if (!width || !height || ratio >= 1) return source;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * ratio));
  canvas.height = Math.max(1, Math.round(height * ratio));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw Error('无法创建 OCR 图像画布');
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

// Paddle 1.2.4 的检测器和 OpenCV 裁剪共用内部画布，所有入口逐次推理。
let inferenceQueue = Promise.resolve();
function infer(source: HTMLCanvasElement | HTMLImageElement, onRegions?: OnRegions) {
  const run = inferenceQueue.then(async () => {
    await initOcr();
    if (source instanceof HTMLCanvasElement) {
      // 检测器按 HTMLImageElement 的尺寸属性将检测框映回输入坐标。
      Object.assign(source, {naturalWidth:source.width, naturalHeight:source.height});
    }
    const result = await withTimeout((await loadLib()).recognize(source), RECOGNIZE_TIMEOUT_MS,
      '单页识别超时（图片过大或显卡过慢）。可压缩/重扫该页后重试。');
    const width = source instanceof HTMLCanvasElement ? source.width : source.naturalWidth;
    const height = source instanceof HTMLCanvasElement ? source.height : source.naturalHeight;
    onRegions?.(Array.isArray(result) ? [] : ocrTextRegions(result, width, height));
    return extractLines(result).filter(line => line && line.trim());
  });
  inferenceQueue = run.then(() => {}, () => {});
  return run;
}

async function pngBlob(source: HTMLCanvasElement | HTMLImageElement) {
  const canvas = source instanceof HTMLCanvasElement ? source : document.createElement('canvas');
  try {
    if (!(source instanceof HTMLCanvasElement)) {
      canvas.width = source.naturalWidth;
      canvas.height = source.naturalHeight;
      const context = canvas.getContext('2d');
      if (!context) throw Error('无法创建 OCR 图像画布');
      context.drawImage(source, 0, 0);
    }
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(
      blob => blob ? resolve(blob) : reject(Error('无法编码 OCR 图片')), 'image/png'));
  } finally {
    if (canvas !== source) canvas.width = canvas.height = 0;
  }
}

async function recognizeViaTauri(source: HTMLCanvasElement | HTMLImageElement, options?: FastOcrOptions): Promise<FastOcrPayload | null> {
  try {
    const blob = await pngBlob(source);
    const imageBase64 = bytesToBase64(await blob.arrayBuffer());
    const result = await withTimeout(
      invokeTauri<FastOcrPayload>('local_ocr_recognize', {
        imageBase64,
        options: {
          maxEdge: options?.maxEdge ?? 2400,
          enhance: options?.enhance ?? 'none',
          autoRotate: options?.autoRotate ?? true,
          detectFrames: options?.detectFrames ?? true,
          ...(typeof options?.boxThresh === 'number' && Number.isFinite(options.boxThresh) ? { boxThresh: options.boxThresh } : {}),
          ...(typeof options?.unclipRatio === 'number' && Number.isFinite(options.unclipRatio) ? { unclipRatio: options.unclipRatio } : {}),
        },
      }),
      RECOGNIZE_TIMEOUT_MS,
      '桌面端原生 OCR 超时'
    );
    if (!Array.isArray(result?.lines) || !Array.isArray(result?.regions)) {
      throw Error('桌面端原生 OCR 响应无效');
    }
    return result;
  } catch (error) {
    const msg = String(error instanceof Error ? error.message : error);
    if (/未找到|onnxruntime|ocr-models-v5/i.test(msg)) {
      tauriOcrDisabled = true;
    }
    console.warn('桌面端原生 OCR 不可用，本页改用回退引擎', error);
    return null;
  }
}

async function recognizeViaServer(source: HTMLCanvasElement | HTMLImageElement, options?: FastOcrOptions): Promise<FastOcrPayload | null> {
  const controller = new AbortController();
  async function request() {
    const blob = await pngBlob(source);
    const headers: Record<string, string> = { 'Content-Type': blob.type };
    if (options?.enhance && options.enhance !== 'none') headers['X-OCR-Enhance'] = options.enhance;
    if (options?.autoRotate === false) headers['X-OCR-Auto-Rotate'] = 'false';
    if (options?.detectFrames === false) headers['X-OCR-Frames'] = 'false';
    if (typeof options?.boxThresh === 'number' && Number.isFinite(options.boxThresh)) {
      headers['X-OCR-Box-Thresh'] = String(options.boxThresh);
    }
    if (typeof options?.unclipRatio === 'number' && Number.isFinite(options.unclipRatio)) {
      headers['X-OCR-Unclip-Ratio'] = String(options.unclipRatio);
    }
    const response = await fetch('/api/v1/ocr', {
      method: 'POST', body: blob, headers, credentials: 'same-origin',
      mode: 'same-origin', redirect: 'error', cache: 'no-store', signal: controller.signal,
    });
    if ([404, 501, 503].includes(response.status)) {
      serverOcrDisabled = true;
      return null;
    }
    if (!response.ok) throw Error('HTTP ' + response.status);
    const result: FastOcrPayload = await response.json();
    if (!Array.isArray(result?.lines) || !result.lines.every(line => typeof line === 'string') ||
        !Array.isArray(result.regions)) throw Error('本机服务端 OCR 响应无效');
    return result;
  }
  try {
    return await withTimeout(request(), RECOGNIZE_TIMEOUT_MS, '本机服务端 OCR 超时');
  } catch (error) {
    console.warn('本机服务端 OCR 请求失败，本页改用浏览器识别', error);
    return null;
  } finally {
    controller.abort();
  }
}

async function recognizeInput(
  input: HTMLCanvasElement | HTMLImageElement,
  onRegions?: OnRegions,
  options?: FastOcrOptions & { onLayout?: OnLayout, pageIndex?: number }
) {
  let result: FastOcrPayload | null = null;
  if (isTauri() && !tauriOcrDisabled) {
    result = await recognizeViaTauri(input, options);
  } else if (Boolean(remoteAttachments()) && !serverOcrDisabled) {
    result = await recognizeViaServer(input, options);
  }
  if (result) {
    const page = options?.pageIndex ?? 0;
    onRegions?.(result.regions.map(region => ({ ...region, page })));
    options?.onLayout?.({
      frames: result.frames ?? [],
      tables: result.tables ?? [],
      rotation: result.rotation ?? 0,
      provider: result.provider,
      engine: result.engine,
      page,
    });
    return result.lines;
  }
  return infer(input, onRegions);
}

export async function recognizeSource(
  source: string | HTMLCanvasElement,
  onRegions?: OnRegions,
  maxEdge?: number,
  options?: FastOcrOptions & { onLayout?: OnLayout, pageIndex?: number }
) {
  const effectiveMaxEdge = maxEdge ?? (hasFastOcr() ? 2400 : 1600);
  const image = typeof source === 'string' ? await loadImage(source) : source;
  const input = downscaleImageForOcr(image, effectiveMaxEdge);
  try {
    return await recognizeInput(input, onRegions, { ...options, maxEdge: effectiveMaxEdge });
  } finally {
    if (input !== image) input.width = input.height = 0;
    if (typeof source === 'string') image.removeAttribute('src');
  }
}

export async function recognizePageRegion(
  page: OcrPage,
  crop: Pick<OcrRegion, 'x' | 'y' | 'width' | 'height'>,
  onPageRegions?: OnRegions,
  options?: { enhance?: OcrEnhanceMode; boxThresh?: number; unclipRatio?: number }
) {
  const image = page.canvas ?? await loadImage(page.dataUrl);
  const w = image instanceof HTMLCanvasElement ? image.width : image.naturalWidth;
  const h = image instanceof HTMLCanvasElement ? image.height : image.naturalHeight;
  const left = Math.max(0, Math.floor(crop.x * w));
  const top = Math.max(0, Math.floor(crop.y * h));
  const width = Math.max(1, Math.min(w - left, Math.ceil((crop.x + crop.width) * w) - left));
  const height = Math.max(1, Math.min(h - top, Math.ceil((crop.y + crop.height) * h) - top));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw Error('无法创建 OCR 裁剪画布');
    context.drawImage(image, left, top, width, height, 0, 0, width, height);
    return await recognizeInput(
      canvas,
      onPageRegions && (regions => onPageRegions(regions.map(region => ({
        ...region,
        x: (left + region.x * width) / w,
        y: (top + region.y * height) / h,
        width: region.width * width / w,
        height: region.height * height / h,
        page: page.pageIndex ?? 0,
      })))),
      {
        enhance: options?.enhance ?? 'none',
        autoRotate: false,
        detectFrames: false,
        pageIndex: page.pageIndex ?? 0,
        boxThresh: options?.boxThresh ?? 0.45,
        unclipRatio: options?.unclipRatio ?? 1.8,
      }
    );
  } finally {
    canvas.width = canvas.height = 0;
    if (!page.canvas) image.removeAttribute('src');
  }
}

// 识别多页，合并所有文本行。单页失败不拖垮整份：记录页号继续，最后统一抛出汇总错误
// （若所有页都失败）或附加警告（部分失败时仍返回已识别文本，并在 warnings 里说明）。
export async function recognizePages(
  pages: OcrPage[],
  onProgress?: (message:string)=>void,
  { onPageRegions, onPageLayout, maxEdge, enhance, autoRotate, detectFrames, boxThresh, unclipRatio }: {
    onPageRegions?: OnRegions;
    onPageLayout?: OnLayout;
    maxEdge?: number;
    enhance?: OcrEnhanceMode;
    autoRotate?: boolean;
    detectFrames?: boolean;
    boxThresh?: number;
    unclipRatio?: number;
  } = {}
) {
  const all = [];
  const failed: {page:number,reason:string}[] = [];
  for (const [i,page] of pages.entries()) {
    if (onProgress) onProgress(`识别第 ${i + 1}/${pages.length} 页…`);
    try {
      const pageIdx = page.pageIndex ?? i;
      const lines = await recognizeSource(
        page.canvas ?? page.dataUrl,
        onPageRegions ? regions => onPageRegions(regions.map(region => ({ ...region, page: pageIdx }))) : undefined,
        maxEdge,
        { enhance, autoRotate, detectFrames, boxThresh, unclipRatio, onLayout: onPageLayout, pageIndex: pageIdx }
      );
      all.push(...lines);
    } catch (e) {
      failed.push({ page: i + 1, reason: String(e instanceof Error ? e.message : e) });
      // 模型没初始化成功时，后续页必然同样失败，直接中断
      if (!initialized && (!hasFastOcr() || (e instanceof Error && e.name === 'OcrInitializationError'))) throw e;
    }
  }
  if (failed.length && all.length === 0) {
    throw new Error(failed.map((f) => `第${f.page}页：${f.reason}`).join("；"));
  }
  recognizePages.lastFailedPages = failed; // 部分失败：调用方可读取并提示
  return all;
}

recognizePages.lastFailedPages = [] as {page:number,reason:string}[];

export function yieldToBackground() {
  if (runtime.scheduler?.postTask) return runtime.scheduler.postTask(() => {}, { priority: 'background' });
  return new Promise<void>(resolve => {
    if (typeof globalThis.requestIdleCallback === 'function') globalThis.requestIdleCallback(() => resolve(), { timeout: 300 });
    else setTimeout(resolve, 0);
  });
}
