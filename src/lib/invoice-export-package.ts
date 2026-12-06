import type { InvoiceDocument, InvoiceFact } from './invoice-domain.ts'
type NamingInput = { fields: InvoiceFact; name?: string; blob?: Pick<Blob, 'type'> }
export const DEFAULT_INVOICE_TEMPLATE = '{销售方}：{日期}={金额}元'
interface PackageOptions {excelBytes?:ArrayBuffer|Uint8Array<ArrayBuffer>; dims?:string[];groupByBuyer?:boolean; filenameTemplate?:string}
import { standaloneDocumentType } from "./document-kind.ts";
import { isTauri as canUseTauriExport, invokeTauri } from './platform.ts';
import { bytesToBase64 } from './file-utils.ts';

import { sanitizeFilenamePart } from './naming.ts';
export { canUseTauriExport };
export function sanitizeFilePart(value:unknown, fallback = '未识别') {
  return sanitizeFilenamePart(value,'invoice',fallback);
}

function moneyText(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(2) : "0.00";
}

function invoiceExtension(inv: NamingInput) {
  const name = inv?.name || "";
  const ext = (name.match(/\.[a-z0-9]+$/i)?.[0] || "").toLowerCase();
  if (ext) return ext;
  const type = inv?.blob?.type || "";
  if (type.includes("png")) return ".png";
  if (type.includes("jpeg") || type.includes("jpg")) return ".jpg";
  if (type.includes("webp")) return ".webp";
  return ".pdf";
}

export function invoiceExportFileName(inv: NamingInput, template = DEFAULT_INVOICE_TEMPLATE) {
  const fields = inv?.fields || {};
  const seller = sanitizeFilePart(fields.seller, "未识别销售方");
  const date = sanitizeFilePart(fields.date || fields.dateText, "无日期");
  const total = moneyText(fields.total);
  const values:Record<string,string> = { 销售方: seller, 日期: date, 金额: total, 购买方: sanitizeFilePart(fields.buyer, "未识别购买方"), 发票号码: sanitizeFilePart(fields.number, "无号码"), 工地: sanitizeFilePart(fields.project, "未指定工地") };
  const stem = String(template || DEFAULT_INVOICE_TEMPLATE).replace(/\{(销售方|日期|金额|购买方|发票号码|工地)\}/g, (token, key:string) => values[key] ?? token);
  return `${sanitizeFilePart(stem, "发票")}${invoiceExtension(inv)}`;
}

function dateRange(invoices: InvoiceDocument[]) {
  const dates = invoices
    .map((inv) => inv?.fields?.date || inv?.fields?.dateText || "")
    .filter(Boolean)
    .sort();
  return dates.length ? [dates[0], dates[dates.length - 1]] : [];
}

export function exportWorkbookName(invoices: InvoiceDocument[]) {
  const r = dateRange(invoices);
  if (!r.length) return "发票统计.xlsx";
  return `发票统计_${r[0]}至${r[1]}.xlsx`;
}

// 待优化#2：把整批导出物收进一个父文件夹，按开票日期区间命名
export function exportParentFolderName(invoices: InvoiceDocument[]) {
  const r = dateRange(invoices);
  if (!r.length) return "发票整理";
  return `发票整理_${r[0]}至${r[1]}`;
}

// 待优化#3：分目录维度。专票/普票从 type 推断，行程单/货运凭证用 docType。
function invoiceTypePart(inv: NamingInput) {
  const f = inv?.fields || {};
  if (f.taxKind) return f.taxKind; // 专用发票 / 普通发票（最可靠，来自票面括注/全称）
  const t = String(f.type || "");
  const d = String(f.docType || "");
  if (/专用/.test(t)) return "专用发票";
  if (/普通/.test(t)) return "普通发票";
  if (d && d !== "增值税发票") return d; // 行程单 / 货物运输凭证
  return t || d || "";
}
const DIMENSION_PART:Record<string,(inv:NamingInput)=>string> = {
  project: (inv) => sanitizeFilePart(inv.fields.project, "未指定工地"),
  buyer: (inv) => sanitizeFilePart(inv?.fields?.buyer, "未识别购买方"),
  seller: (inv) => sanitizeFilePart(inv?.fields?.seller, "未识别销售方"),
  date: (inv) => sanitizeFilePart(inv?.fields?.date || inv?.fields?.dateText, "无日期"),
  type: (inv) => sanitizeFilePart(invoiceTypePart(inv), "未识别类型"),
};
// 供 UI 选择的维度清单（顺序即默认展示顺序；实际嵌套顺序由用户勾选先后决定）
export const GROUP_DIMENSIONS = [
  { key: "project", label: "工地" },
  { key: "buyer", label: "购买方" },
  { key: "seller", label: "销售方" },
  { key: "date", label: "日期" },
  { key: "type", label: "发票类型(专票/普票)" },
];

// 按所选维度(保持传入顺序)返回该发票的嵌套文件夹路径数组
export function invoiceFolderParts(inv: NamingInput, dims: string[] = []) {
  const standaloneType = standaloneDocumentType(inv?.fields);
  if (standaloneType) return [standaloneType];
  const parts = [];
  for (const key of dims) {
    const fn = DIMENSION_PART[key];
    if (Object.hasOwn(DIMENSION_PART, key) && fn) parts.push(fn(inv));
  }
  return parts;
}

async function exists(directoryHandle: FileSystemDirectoryHandle, name: string) {
  try {
    await directoryHandle.getFileHandle(name, { create: false });
    return true;
  } catch {
    return false;
  }
}

async function uniqueFileName(directoryHandle: FileSystemDirectoryHandle, preferredName: string) {
  if (!(await exists(directoryHandle, preferredName))) return preferredName;
  const ext = preferredName.match(/\.[^.]+$/)?.[0] || "";
  const stem = ext ? preferredName.slice(0, -ext.length) : preferredName;
  let i = 2;
  while (await exists(directoryHandle, `${stem}(${i})${ext}`)) i++;
  return `${stem}(${i})${ext}`;
}

async function writeBytes(directoryHandle: FileSystemDirectoryHandle, name: string, bytes: ArrayBuffer | Uint8Array<ArrayBuffer>) {
  const safeName = await uniqueFileName(directoryHandle, name);
  const fileHandle = await directoryHandle.getFileHandle(safeName, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(bytes);
  await writable.close();
  return safeName;
}

// 兼容旧的 groupByBuyer 布尔：没传 dims 时，true 等价于按购买方分目录
function normalizeDims({ dims, groupByBuyer }: PackageOptions) {
  if (Array.isArray(dims) && dims.length) return dims;
  return groupByBuyer ? ["buyer"] : [];
}

// 依次进入/创建多级子目录（File System Access API）
async function resolveDir(rootHandle: FileSystemDirectoryHandle, parts: string[]) {
  let dir = rootHandle;
  for (const p of parts) {
    if (!p) continue;
    dir = await dir.getDirectoryHandle(p, { create: true });
  }
  return dir;
}

export async function writeInvoiceExportPackage(invoices: InvoiceDocument[], rootHandle: FileSystemDirectoryHandle, { excelBytes, dims, groupByBuyer = false, filenameTemplate }: PackageOptions = {}) {
  if (!rootHandle || typeof rootHandle.getFileHandle !== "function") {
    throw new Error("当前环境不支持目录写入。");
  }

  const useDims = normalizeDims({ dims, groupByBuyer });
  const parent = exportParentFolderName(invoices);
  const parentDir = await resolveDir(rootHandle, [parent]); // 待优化#2：统一收进父文件夹
  const result = { excelName: "", fileCount: 0, parent, dims: useDims };

  if (excelBytes) {
    result.excelName = await writeBytes(parentDir, exportWorkbookName(invoices), excelBytes);
  }

  for (const inv of invoices) {
    if (!inv?.blob) continue;
    const dir = await resolveDir(parentDir, invoiceFolderParts(inv, useDims)); // 待优化#3：按维度嵌套
    const name = await uniqueFileName(dir, invoiceExportFileName(inv, filenameTemplate));
    const fileHandle = await dir.getFileHandle(name, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(inv.blob);
    await writable.close();
    result.fileCount++;
  }

  return result;
}

// 让用户选目录后把单个文件（PDF / Excel）写进去，与“整理导出”一致的保存体验。
// 返回 { saved } / { canceled } / { fallbackDownload }（调用方在不支持选目录时回退浏览器下载）。
export async function saveBytesToChosenDir(bytes: ArrayBuffer | Uint8Array<ArrayBuffer>, fileName: string) {
  if (canUseTauriExport()) {
    const dir = await pickTauriExportDir();
    if (!dir) return { canceled: true };
    const saved = await writeTauriFile(dir, [], fileName, bytes);
    return { saved };
  }
  if (typeof window !== "undefined" && typeof window.showDirectoryPicker === "function") {
    let dir;
    try {
      dir = await window.showDirectoryPicker({ mode: "readwrite" });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return { canceled: true };
      throw error;
    }
    const saved = await writeBytes(dir, fileName, bytes);
    return { saved };
  }
  return { fallbackDownload: true };
}

async function writeTauriFile(root: string, parts: string[], fileName: string, bytes: ArrayBuffer | Uint8Array<ArrayBuffer>) {
  return invokeTauri<string>("write_export_file", {
    root,
    parts,
    fileName,
    dataBase64: bytesToBase64(bytes),
  });
}

export async function pickTauriExportDir() {
  return invokeTauri<string|null>("pick_export_dir");
}

export async function writeInvoiceExportPackageTauri(invoices: InvoiceDocument[], root: string, { excelBytes, dims, groupByBuyer = false, filenameTemplate }: PackageOptions = {}) {
  if (!root) throw new Error("未选择保存目录。");

  const useDims = normalizeDims({ dims, groupByBuyer });
  const parent = exportParentFolderName(invoices); // 待优化#2：父文件夹
  const result = { excelName: "", fileCount: 0, parent, dims: useDims };

  if (excelBytes) {
    result.excelName = await writeTauriFile(root, [parent], exportWorkbookName(invoices), excelBytes);
  }

  for (const inv of invoices) {
    if (!inv?.blob) continue;
    const parts = [parent, ...invoiceFolderParts(inv, useDims)]; // 待优化#3：父/维度1/维度2…
    const bytes = await inv.blob.arrayBuffer();
    await writeTauriFile(root, parts, invoiceExportFileName(inv, filenameTemplate), bytes);
    result.fileCount++;
  }

  return result;
}
