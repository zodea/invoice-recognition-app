// 文件名 / 工作表名命名规则（与命令行版 送货单整理工具 保持一致）。

const illegalFilenameChars = /[<>:"/\\|?*\u0000-\u001f]/g
const fullwidth: Readonly<Record<string, string>> = {
  ':': '：', '/': '／', '\\': '＼', '*': '＊', '?': '？', '"': '＂', '<': '＜', '>': '＞', '|': '｜',
}
export function sanitizeFilenamePart(value: unknown, style: 'delivery' | 'invoice' | 'reimbursement', fallback = '未识别'): string {
  if (style === 'invoice') {
    const text = String(value || '').trim() || fallback
    return text.replace(illegalFilenameChars, char => fullwidth[char] ?? '')
      .replace(/\s+/g, '').replace(/\.+$/, '').slice(0, 120).trim() || fallback
  }
  const text = String(value).replace(illegalFilenameChars, '_')
  if (style === 'delivery') return text.replace(/\s+/g, ' ').trim().slice(0, 120)
  const trimmed = text.trim().replace(/[ .]+$/g, '')
  return !trimmed || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(trimmed) ? '_'+trimmed : trimmed
}

export function sanitize(value: unknown) { return sanitizeFilenamePart(value, 'delivery') }

export function endRangeDate(date: string) {
  return String(date).slice(5);
}

// 一组日期 -> 标签：同一天 2026-05-10 / 跨天 2026-03-26~03-28 /
// 全未知 日期待复核 / 部分未知 ..._及日期待复核
export function dateRangeLabel(dates: readonly (string | null | undefined)[]) {
  const known = dates.filter((date): date is string => !!date).slice().sort();
  const hasUnknown = dates.some((d) => !d);
  if (known.length === 0) return "日期待复核";
  const min = known[0]!;
  const max = known[known.length - 1]!;
  let label = min === max ? min : `${min}~${endRangeDate(max)}`;
  if (hasUnknown) label += "_及日期待复核";
  return label;
}

export function safeSheetName(name: string) {
  return String(name)
    .replace(/[\[\]:*?/\\]/g, "_")
    .slice(0, 31);
}

export function compareDocs(a: {date?: string | null, id?: string}, b: {date?: string | null, id?: string}) {
  return (
    String(a.date || "9999-99-99").localeCompare(String(b.date || "9999-99-99")) ||
    String(a.id || "").localeCompare(String(b.id || ""))
  );
}

// 公司 + 日期数组 + 张数 -> 归档文件名（不含扩展名）
export function archiveBaseName(company: string, dates: readonly (string | null | undefined)[], count: number, noun = "送货单") {
  const label = dateRangeLabel(dates);
  return sanitize(`${company}-${label}-${noun}${count}张`);
}
