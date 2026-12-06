// 打印排版的“唯一几何来源”：预览（HTML 百分比）和导出（pdf-lib 点）都用它，
// 保证“所见即所得”——左侧预览的排版与导出的 PDF 完全一致。

export const A4 = { w: 595.28, h: 841.89 }; // pt
export const A4_RATIO = A4.h / A4.w; // 高/宽，预览容器按此比例

// 原件阅读器的自动转向不是用户指定的整票打印方向。
export function basePrintRotation(source: { rotation?: number; rotationAuto?: boolean }) {
  return source.rotationAuto ? 0 : source.rotation ?? 0;
}

export function chooseAutoRotation(pageW: number, pageH: number, slotW: number, slotH: number, minGain = 1.15): 0 | 90 {
  if (![pageW, pageH, slotW, slotH].every(n => Number.isFinite(n) && n > 0)) return 0;
  const scale0 = Math.min(slotW / pageW, slotH / pageH);
  const scale90 = Math.min(slotW / pageH, slotH / pageW);
  return scale90 > scale0 * minGain ? 90 : 0;
}

export function resolvePageRotation(pageW: number, pageH: number, slotW: number, slotH: number,
  opts: { baseRotation?: number; pageRotation?: number; autoRotate?: boolean; minGain?: number } = {}) {
  const manual = opts.pageRotation ?? opts.baseRotation ?? 0;
  if (opts.pageRotation !== undefined || manual) {
    const turns = Number.isFinite(manual) ? Math.round(manual / 90) : 0;
    return { rotation: ((turns % 4 + 4) % 4) * 90, autoRotated: false };
  }
  const rotation = opts.autoRotate === false ? 0 : chooseAutoRotation(pageW, pageH, slotW, slotH, opts.minGain);
  return { rotation, autoRotated: rotation !== 0 };
}

export function gridFor(perPage:number) {
  return { cols: perPage === 4 ? 2 : 1, rows: perPage === 1 ? 1 : 2 };
}

// 返回一页内每个槽位的几何（pdf 点坐标 + html 百分比坐标）。
// pdf 原点在左下；html 原点在左上。
export function planSlots(perPage:number, { margin = 18, gap = 12 } = {}) {
  const { cols, rows } = gridFor(perPage);
  const slotW = (A4.w - margin * 2 - gap * (cols - 1)) / cols;
  const slotH = (A4.h - margin * 2 - gap * (rows - 1)) / rows;
  const slots = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const xPt = margin + c * (slotW + gap);
      const topPt = A4.h - margin - r * (slotH + gap); // 槽位上边（pdf 坐标）
      const yPt = topPt - slotH; // 槽位下边（pdf 坐标）
      slots.push({
        xPt,
        yPt,
        wPt: slotW,
        hPt: slotH,
        xPct: (xPt / A4.w) * 100,
        yPct: ((A4.h - topPt) / A4.h) * 100,
        wPct: (slotW / A4.w) * 100,
        hPct: (slotH / A4.h) * 100,
      });
    }
  }
  return slots;
}

export function perPageCount(perPage:number) {
  const { cols, rows } = gridFor(perPage);
  return cols * rows;
}
