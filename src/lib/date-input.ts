const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

export interface ParsedDate {
  iso: string;
  year: number;
  month: number;
  day: number;
  weekday: string;
}

function validYmd(year: number, month: number, day: number): ParsedDate | null {
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(year, month - 1, day);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null;
  const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { iso, year, month, day, weekday: WEEKDAYS[d.getDay()]! };
}

/**
 * 解析常见快捷日期输入：
 * - YYYY-MM-DD / YYYY/M/D / YYYY.M.D
 * - YYYYMMDD (8 位)
 * - MMDD (4 位，默认参考年份)
 * - M.D / M-D / M/D (默认参考年份)
 */
export function parseFlexibleDate(raw: string, refDate: Date = new Date()): ParsedDate | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  const refYear = refDate.getFullYear();

  const fullSep = s.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/);
  if (fullSep) {
    return validYmd(Number(fullSep[1]), Number(fullSep[2]), Number(fullSep[3]));
  }

  const fullCompact = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (fullCompact) {
    return validYmd(Number(fullCompact[1]), Number(fullCompact[2]), Number(fullCompact[3]));
  }

  const mdCompact = s.match(/^(\d{2})(\d{2})$/);
  if (mdCompact) {
    return validYmd(refYear, Number(mdCompact[1]), Number(mdCompact[2]));
  }

  const mdSep = s.match(/^(\d{1,2})[-./](\d{1,2})$/);
  if (mdSep) {
    return validYmd(refYear, Number(mdSep[1]), Number(mdSep[2]));
  }

  return null;
}

export function formatIsoDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function offsetIsoDate(daysOffset: number, refDate: Date = new Date()): string {
  const d = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate() + daysOffset);
  return formatIsoDate(d);
}

export function calendarGrid(year: number, month: number): { iso: string; day: number; outside: boolean }[] {
  const first = new Date(year, month - 1, 1);
  // Monday = 0 ... Sunday = 6
  const startDow = (first.getDay() + 6) % 7;
  const daysInMonth = new Date(year, month, 0).getDate();
  const prevDays = new Date(year, month - 1, 0).getDate();
  const cells: { iso: string; day: number; outside: boolean }[] = [];

  for (let i = startDow - 1; i >= 0; i--) {
    const day = prevDays - i;
    const d = new Date(year, month - 2, day);
    cells.push({ iso: formatIsoDate(d), day, outside: true });
  }
  for (let day = 1; day <= daysInMonth; day++) {
    const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    cells.push({ iso, day, outside: false });
  }
  const trailing = (7 - (cells.length % 7)) % 7;
  for (let day = 1; day <= trailing; day++) {
    const d = new Date(year, month, day);
    cells.push({ iso: formatIsoDate(d), day, outside: true });
  }
  return cells;
}
