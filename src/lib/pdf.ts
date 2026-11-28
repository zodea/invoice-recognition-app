// PDF / 图片处理。
//
// 关键设计：扫描仪（Sharp 等）输出的是“图片型 PDF”，每页就是一张内嵌 JPEG。
// 直接抽出原始 JPEG，供送货单预览及识别使用，也作为发票整页渲染失败时的兜底。
// 发票正常预览和整页 OCR 使用 pdftext.js，以保留页面布局和一致的框线坐标。
// 导出 / 批量打印用 pdf-lib 把原件页/图片重新封装、合并、排版。
import { isPdf } from './file-utils.ts';

function blobToDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => typeof fr.result === "string" ? resolve(fr.result) : reject(new Error("无法读取图像"));
    fr.onerror = reject;
    fr.readAsDataURL(blob);
  });
}

function imageDims(src: string) {
  return new Promise<{w: number, h: number}>((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => resolve({ w: 0, h: 0 });
    img.src = src;
  });
}

// —— 在 PDF 二进制里查找内嵌 JPEG 流（移植自命令行版 extract_pdf_images）——
const enc = new TextEncoder();
const STREAM = enc.encode("stream");
const ENDSTREAM = enc.encode("endstream");

function indexOf(buf: Uint8Array, pat: Uint8Array, from = 0) {
  outer: for (let i = from; i <= buf.length - pat.length; i++) {
    for (let j = 0; j < pat.length; j++) if (buf[i + j] !== pat[j]) continue outer;
    return i;
  }
  return -1;
}

// FlateDecode = zlib（RFC1950），用浏览器自带 DecompressionStream 解压。
async function inflateMaybe(bytes: Uint8Array<ArrayBuffer>) {
  for (const fmt of ["deflate", "deflate-raw"] as const) {
    try {
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(fmt));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch {
      /* 换一种格式再试 */
    }
  }
  return null;
}

export async function extractJpegStreams(buf: Uint8Array<ArrayBuffer>) {
  const jpegs = [];
  const dec = new TextDecoder("latin1");
  let pos = 0;
  while ((pos = indexOf(buf, STREAM, pos)) !== -1) {
    const pre = dec.decode(buf.subarray(Math.max(0, pos - 1500), pos));
    let start = pos + 6;
    if (buf[start] === 13 && buf[start + 1] === 10) start += 2;
    else if (buf[start] === 10 || buf[start] === 13) start += 1;

    const end = indexOf(buf, ENDSTREAM, start);
    if (end < 0) break;

    let data = buf.subarray(start, end);
    while (data.length && (data[data.length - 1] === 10 || data[data.length - 1] === 13)) {
      data = data.subarray(0, data.length - 1);
    }

    const looksJpeg = data[0] === 0xff && data[1] === 0xd8;
    if (pre.includes("/DCTDecode") || looksJpeg) {
      if (pre.includes("/FlateDecode") && !looksJpeg) {
        const inflated = await inflateMaybe(data);
        if (inflated) data = inflated;
      }
      if (data[0] === 0xff && data[1] === 0xd8) jpegs.push(data.slice());
    }
    pos = end + 9;
  }
  return jpegs;
}

// 把一个 PDF 或图片渲染成页图数组：[{ dataUrl, width, height }]。
// PDF 走“抽内嵌 JPEG”；抽不到（文字型/非扫描件）则 pages 为空、unsupported=true。
export async function renderFileToPages(file: File, { maxPages = 60, useObjectUrl = false } = {}) {
  if (isPdf(file)) {
    const buf = new Uint8Array(await file.arrayBuffer());
    const jpegs = (await extractJpegStreams(buf)).slice(0, maxPages);
    const pages = [];
    for (const j of jpegs) {
      const url = URL.createObjectURL(new Blob([j], { type: "image/jpeg" }));
      const dim = await imageDims(url);
      pages.push({ dataUrl: url, width: dim.w, height: dim.h });
    }
    return { kind: "pdf", pages, unsupported: pages.length === 0 };
  }
  const dataUrl = useObjectUrl ? URL.createObjectURL(file) : await blobToDataUrl(file);
  const dim = await imageDims(dataUrl);
  return { kind: "image", pages: [{ dataUrl, width: dim.w, height: dim.h }] };
}

async function dataUrlToPngBytes(dataUrl: string) {
  const img = await new Promise<HTMLImageElement>((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = rej;
    im.src = dataUrl;
  });
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建图像画布");
  ctx.drawImage(img, 0, 0);
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error("无法编码 PNG")), "image/png"));
  canvas.width = canvas.height = 0;
  return new Uint8Array(await blob.arrayBuffer());
}

// 把若干文件（保持原件）拼成一个 PDF；多份即“合并”。返回 Uint8Array。
export async function buildPdfFromFiles(files: readonly {name: string, blob: Blob, pages: readonly {dataUrl: string}[]}[]) {
  const { PDFDocument } = await import("pdf-lib");
  const out = await PDFDocument.create();
  for (const f of files) {
    const blob = f.blob;
    const type = blob.type || "";
    if (isPdf(f)) {
      const src = await PDFDocument.load(await blob.arrayBuffer());
      const copied = await out.copyPages(src, src.getPageIndices());
      copied.forEach((p) => out.addPage(p));
    } else if (/png/i.test(type)) {
      const img = await out.embedPng(await blob.arrayBuffer());
      const page = out.addPage([img.width, img.height]);
      page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
    } else if (/jpe?g/i.test(type)) {
      const img = await out.embedJpg(await blob.arrayBuffer());
      const page = out.addPage([img.width, img.height]);
      page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
    } else {
      const first = f.pages[0];
      if (!first) throw new Error(f.name + " 缺少可导出的图片");
      const png = await dataUrlToPngBytes(first.dataUrl);
      const img = await out.embedPng(png);
      const page = out.addPage([img.width, img.height]);
      page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
    }
  }
  return await out.save();
}
