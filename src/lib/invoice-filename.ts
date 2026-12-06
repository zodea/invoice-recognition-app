import type { InvoiceFact } from './invoice-domain.ts'
function pad2(n: string | number) {
  return String(n).padStart(2, "0");
}

export function parseInvoiceFilename(name: string) {
  const base = String(name || "").replace(/\.(?:pdf|png|jpe?g|bmp|webp|gif|tiff?)$/i, "");
  const organized = base.match(/^(\d{4}-\d{2}-\d{2})-(.+)-(\d+\.\d{2})元(?:-(行程单|快递邮寄明细|邮寄明细|行程及费用明细|医疗票据))?(?:-\d+)?$/);
  if (organized) return {date:organized[1],seller:organized[2],total:organized[3],number:'',type:organized[4]||'',source:'filename',hasSellerTruth:true};

  // 明确标明医院、日期和金额的文件名可作为待核对的兜底；未写年份时不猜年份。
  const medical = base.match(/^(.{2,60}医院)[：:]\s*(?:(\d{2}|\d{4})-)?(\d{1,2})-(\d{1,2})\s*=\s*(\d+(?:\.\d{1,2})?)元?$/);
  if (medical) {
    let date = "";
    if (medical[2]) {
      const year = medical[2].length === 2 ? 2000 + Number(medical[2]) : Number(medical[2]);
      const month = Number(medical[3]), day = Number(medical[4]);
      const parsed = new Date(Date.UTC(year, month - 1, day));
      if (year >= 1900 && year <= 2100 && parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day) date = `${year}-${pad2(month)}-${pad2(day)}`;
    }
    return { date, total: medical[5], seller: medical[1], number: "", type: "医疗票据", source: "filename", hasSellerTruth: true };
  }

  let m = base.match(/^(\d{2})(\d{2})(\d{2})_([0-9]+(?:\.[0-9]+)?)_(.+)$/);
  if (m) {
    const tail = m[5]!;
    return {
      date: `20${m[1]}-${m[2]}-${m[3]}`,
      total: m[4],
      seller: tail.replace(/_行程单$/, ""),
      number: "",
      type: /行程单/.test(tail) ? "行程单" : "",
      source: "filename",
      hasSellerTruth: true,
    };
  }

  m = base.match(/^dzfp_(\d+)_(.+?)_\d{8,}$/);
  if (m) {
    return {
      date: "",
      total: "",
      seller: m[2],
      number: m[1],
      type: "",
      source: "filename",
      hasSellerTruth: true,
    };
  }

  m = base.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[：:：_\- ]+([0-9]+(?:\.[0-9]+)?)/);
  if (m) {
    return {
      date: `${m[1]}-${pad2(Number(m[2]))}-${pad2(Number(m[3]))}`,
      total: m[4],
      seller: "",
      number: "",
      type: "",
      source: "filename",
      hasSellerTruth: false,
    };
  }

  return { date: "", total: "", seller: "", number: "", type: "", source: "", hasSellerTruth: false };
}

export function applyInvoiceFilenameFallback(fields: InvoiceFact, name: string) {
  const fallback = parseInvoiceFilename(name);
  const filled = [];

  const fill = <K extends keyof InvoiceFact>(key:K, value:InvoiceFact[K]) => {
    if ((fields[key] === "" || fields[key] == null) && value !== "" && value != null) {
      fields[key] = value;
      filled.push(key);
    }
  };

  fill("date", fallback.date);
  if (fallback.date) fill("dateText", fields.date);
  fill("total", fallback.total);
  fill("seller", fallback.seller);
  fill("number", fallback.number);
  if (fallback.type === "医疗票据" && (!fields.docType || fields.docType === "未识别")) {
    fields.docType = fallback.type;
    filled.push("docType");
  }
  if (fallback.type !== "医疗票据" || fields.docType === "医疗票据") fill("type", fallback.type);

  return { fallback, filled };
}

// 同一命名格式也用于发票原件，只提供待核对的字段，不据此判断付款状态。
export function paymentScreenshotDraft(name: string) {
  return /\.pdf$/i.test(name) ? null : paymentFilenameDraft(name);
}

export function paymentFilenameDraft(name: string) {
  if (!/^\d{4}-\d{2}-\d{2}-.+-\d+\.\d{2}元(?:-\d+)?\.(?:pdf|png|jpe?g|webp|bmp|gif|tiff?)$/i.test(name)) return null;
  const { date, seller, total } = parseInvoiceFilename(name);
  const parsed = new Date(date + 'T00:00:00Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date || !seller) return null;
  return { date, seller, total };
}
