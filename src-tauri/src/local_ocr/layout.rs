use image::{imageops::FilterType, RgbImage};
use serde::{Deserialize, Serialize};

use crate::local_ocr::postprocess::Quad;
use crate::local_ocr::preprocess::map_box_from_rotated;

pub const LOW_CONFIDENCE_THRESHOLD: f32 = 0.85;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrRegion {
    pub text: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub score: f32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub block_id: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub table_id: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub col: Option<usize>,
    pub low_confidence: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrFrame {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    /// "table" | "document" | "box"
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrTableCell {
    pub row: usize,
    pub col: usize,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub text: String,
    pub score: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrTable {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub rows: Vec<Vec<String>>,
    pub cells: Vec<OcrTableCell>,
}

#[derive(Debug, Clone)]
pub struct RawTextBox {
    pub text: String,
    pub score: f32,
    pub quad: Quad,
}

#[derive(Debug, Clone)]
struct HLine {
    y: f32,
    x1: f32,
    x2: f32,
}

#[derive(Debug, Clone)]
struct VLine {
    x: f32,
    y1: f32,
    y2: f32,
}

#[derive(Debug, Clone)]
pub struct TableGrid {
    pub x1: f32,
    pub y1: f32,
    pub x2: f32,
    pub y2: f32,
    pub row_ys: Vec<f32>,
    pub col_xs: Vec<f32>,
}

pub struct LayoutOutput {
    pub lines: Vec<String>,
    pub regions: Vec<OcrRegion>,
    pub frames: Vec<OcrFrame>,
    pub tables: Vec<OcrTable>,
}

/// Fast pure-CV morphological / run-length detector for horizontal & vertical lines,
/// table grids, and outer rectangular frames/borders (~5ms on 1000px working copy).
pub fn detect_frames_and_tables(img: &RgbImage) -> (Vec<OcrFrame>, Vec<TableGrid>) {
    let (orig_w, orig_h) = img.dimensions();
    if orig_w < 64 || orig_h < 64 {
        return (Vec::new(), Vec::new());
    }
    let max_work = 960u32;
    let scale = if orig_w.max(orig_h) > max_work {
        max_work as f32 / orig_w.max(orig_h) as f32
    } else {
        1.0
    };
    let work = if scale < 1.0 {
        let nw = ((orig_w as f32 * scale).round() as u32).max(32);
        let nh = ((orig_h as f32 * scale).round() as u32).max(32);
        image::imageops::resize(img, nw, nh, FilterType::Triangle)
    } else {
        img.clone()
    };
    let (w, h) = (work.width() as usize, work.height() as usize);

    // Grayscale & Otsu-like adaptive dark mask (lines are darker than local background)
    let mut gray = vec![0u8; w * h];
    let mut sum = 0u64;
    for (x, y, p) in work.enumerate_pixels() {
        let lum = ((77 * p[0] as u32 + 150 * p[1] as u32 + 29 * p[2] as u32) >> 8) as u8;
        gray[y as usize * w + x as usize] = lum;
        sum += lum as u64;
    }
    let mean_lum = (sum / (w * h).max(1) as u64) as u8;
    let dark_thresh = mean_lum.saturating_sub(28).clamp(80, 215);
    let dark: Vec<bool> = gray.iter().map(|&v| v < dark_thresh).collect();

    let min_h_len = ((w as f32 * 0.08).round() as usize).max(48);
    let min_v_len = ((h as f32 * 0.05).round() as usize).max(32);
    let max_gap = 3usize;

    // 1. Extract horizontal line segments
    let mut raw_h = Vec::<HLine>::new();
    for y in 0..h {
        let row = y * w;
        let mut x = 0usize;
        while x < w {
            if !dark[row + x] {
                x += 1;
                continue;
            }
            let start = x;
            let mut end = x;
            let mut gap = 0usize;
            while x < w {
                if dark[row + x] {
                    end = x;
                    gap = 0;
                } else {
                    gap += 1;
                    if gap > max_gap {
                        break;
                    }
                }
                x += 1;
            }
            if end + 1 - start >= min_h_len {
                raw_h.push(HLine {
                    y: y as f32 / h as f32,
                    x1: start as f32 / w as f32,
                    x2: (end + 1) as f32 / w as f32,
                });
            }
        }
    }

    // 2. Extract vertical line segments
    let mut raw_v = Vec::<VLine>::new();
    for x in 0..w {
        let mut y = 0usize;
        while y < h {
            if !dark[y * w + x] {
                y += 1;
                continue;
            }
            let start = y;
            let mut end = y;
            let mut gap = 0usize;
            while y < h {
                if dark[y * w + x] {
                    end = y;
                    gap = 0;
                } else {
                    gap += 1;
                    if gap > max_gap {
                        break;
                    }
                }
                y += 1;
            }
            if end + 1 - start >= min_v_len {
                raw_v.push(VLine {
                    x: x as f32 / w as f32,
                    y1: start as f32 / h as f32,
                    y2: (end + 1) as f32 / h as f32,
                });
            }
        }
    }

    let h_lines = merge_h_lines(raw_h, 4.0 / h as f32);
    let v_lines = merge_v_lines(raw_v, 4.0 / w as f32);

    // 3. Build connected components of intersecting H and V lines
    let nh = h_lines.len();
    let nv = v_lines.len();
    let tol = 0.012f32;
    let mut visited_h = vec![false; nh];
    let mut visited_v = vec![false; nv];

    let mut frames = Vec::<OcrFrame>::new();
    let mut grids = Vec::<TableGrid>::new();

    for i in 0..nh {
        if visited_h[i] {
            continue;
        }
        let mut comp_h = Vec::new();
        let mut comp_v = Vec::new();
        let mut stack_h = vec![i];
        visited_h[i] = true;

        while let Some(hi) = stack_h.pop() {
            comp_h.push(hi);
            let hl = &h_lines[hi];
            for vi in 0..nv {
                if visited_v[vi] {
                    continue;
                }
                let vl = &v_lines[vi];
                if vl.x >= hl.x1 - tol
                    && vl.x <= hl.x2 + tol
                    && hl.y >= vl.y1 - tol
                    && hl.y <= vl.y2 + tol
                {
                    visited_v[vi] = true;
                    comp_v.push(vi);
                    for hj in 0..nh {
                        if visited_h[hj] {
                            continue;
                        }
                        let hl2 = &h_lines[hj];
                        if vl.x >= hl2.x1 - tol
                            && vl.x <= hl2.x2 + tol
                            && hl2.y >= vl.y1 - tol
                            && hl2.y <= vl.y2 + tol
                        {
                            visited_h[hj] = true;
                            stack_h.push(hj);
                        }
                    }
                }
            }
        }

        if comp_h.len() < 2 || comp_v.len() < 2 {
            continue;
        }
        let mut ys = cluster_coords(comp_h.iter().map(|&idx| h_lines[idx].y).collect(), 0.012);
        let mut xs = cluster_coords(comp_v.iter().map(|&idx| v_lines[idx].x).collect(), 0.012);
        if ys.len() < 2 || xs.len() < 2 {
            continue;
        }
        let x1 = *xs.first().unwrap();
        let x2 = *xs.last().unwrap();
        let y1 = *ys.first().unwrap();
        let y2 = *ys.last().unwrap();
        let fw = x2 - x1;
        let fh = y2 - y1;
        if fw < 0.08 || fh < 0.04 {
            continue;
        }

        let is_table = (ys.len() >= 3 && xs.len() >= 2) || (ys.len() >= 2 && xs.len() >= 3);
        let kind = if is_table {
            "table"
        } else if fw * fh >= 0.15 {
            "document"
        } else {
            "box"
        };
        frames.push(OcrFrame {
            x: x1,
            y: y1,
            width: fw,
            height: fh,
            kind: kind.to_string(),
        });
        if is_table {
            ys.sort_by(|a, b| a.total_cmp(b));
            xs.sort_by(|a, b| a.total_cmp(b));
            grids.push(TableGrid {
                x1,
                y1,
                x2,
                y2,
                row_ys: ys,
                col_xs: xs,
            });
        }
    }

    frames.sort_by(|a, b| a.y.total_cmp(&b.y).then_with(|| a.x.total_cmp(&b.x)));
    grids.sort_by(|a, b| a.y1.total_cmp(&b.y1).then_with(|| a.x1.total_cmp(&b.x1)));
    (frames, grids)
}

fn merge_h_lines(mut lines: Vec<HLine>, y_tol: f32) -> Vec<HLine> {
    lines.sort_by(|a, b| a.y.total_cmp(&b.y).then_with(|| a.x1.total_cmp(&b.x1)));
    let mut out = Vec::<HLine>::new();
    for l in lines {
        if let Some(last) = out.last_mut() {
            if (l.y - last.y).abs() <= y_tol && l.x1 <= last.x2 + 0.015 {
                last.x1 = last.x1.min(l.x1);
                last.x2 = last.x2.max(l.x2);
                last.y = 0.5 * (last.y + l.y);
                continue;
            }
        }
        out.push(l);
    }
    out
}

fn merge_v_lines(mut lines: Vec<VLine>, x_tol: f32) -> Vec<VLine> {
    lines.sort_by(|a, b| a.x.total_cmp(&b.x).then_with(|| a.y1.total_cmp(&b.y1)));
    let mut out = Vec::<VLine>::new();
    for l in lines {
        if let Some(last) = out.last_mut() {
            if (l.x - last.x).abs() <= x_tol && l.y1 <= last.y2 + 0.015 {
                last.y1 = last.y1.min(l.y1);
                last.y2 = last.y2.max(l.y2);
                last.x = 0.5 * (last.x + l.x);
                continue;
            }
        }
        out.push(l);
    }
    out
}

fn cluster_coords(mut vals: Vec<f32>, tol: f32) -> Vec<f32> {
    vals.sort_by(|a, b| a.total_cmp(b));
    let mut out = Vec::<f32>::new();
    let mut sum = 0.0f32;
    let mut cnt = 0usize;
    let mut anchor = 0.0f32;
    for v in vals {
        if cnt == 0 {
            anchor = v;
            sum = v;
            cnt = 1;
        } else if (v - anchor).abs() <= tol {
            sum += v;
            cnt += 1;
        } else {
            out.push(sum / cnt as f32);
            anchor = v;
            sum = v;
            cnt = 1;
        }
    }
    if cnt > 0 {
        out.push(sum / cnt as f32);
    }
    out
}

fn quad_norm_box(quad: &Quad, img_w: u32, img_h: u32) -> Option<(f32, f32, f32, f32)> {
    let w = img_w as f32;
    let h = img_h as f32;
    if w <= 0.0 || h <= 0.0 {
        return None;
    }
    let min_x = quad.iter().map(|p| p[0]).fold(f32::INFINITY, f32::min) / w;
    let max_x = quad.iter().map(|p| p[0]).fold(f32::NEG_INFINITY, f32::max) / w;
    let min_y = quad.iter().map(|p| p[1]).fold(f32::INFINITY, f32::min) / h;
    let max_y = quad.iter().map(|p| p[1]).fold(f32::NEG_INFINITY, f32::max) / h;
    let x = min_x.clamp(0.0, 1.0);
    let y = min_y.clamp(0.0, 1.0);
    let bw = (max_x.clamp(0.0, 1.0) - x).max(0.0);
    let bh = (max_y.clamp(0.0, 1.0) - y).max(0.0);
    if bw > 0.0 && bh > 0.0 {
        Some((x, y, bw, bh))
    } else {
        None
    }
}

fn find_interval(sorted: &[f32], v: f32) -> Option<usize> {
    if sorted.len() < 2 {
        return None;
    }
    for i in 0..(sorted.len() - 1) {
        if v >= sorted[i] - 0.005 && v <= sorted[i + 1] + 0.005 {
            return Some(i);
        }
    }
    None
}

/// Non-destructive column & table-aware reading order:
/// - Keeps every atomic text box in `regions` with its own score & coordinates
/// - Assigns table boxes into `(table_id, row, col)` cells and emits structured `tables`
/// - Splits non-table rows across wide column gaps (`> 2.5 * medianHeight`) so left/right
///   columns (e.g. invoice buyer/seller or two-up slips) never merge into one scrambled line
/// - Maps all coordinates back to original unrotated image space when `rotation_cw != 0`
pub fn build_structured_layout(
    raw_boxes: Vec<RawTextBox>,
    img_w: u32,
    img_h: u32,
    frames_rot: Vec<OcrFrame>,
    grids: Vec<TableGrid>,
    rotation_cw: u16,
) -> LayoutOutput {
    #[derive(Clone)]
    struct Item {
        text: String,
        score: f32,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        table_id: Option<usize>,
        row: Option<usize>,
        col: Option<usize>,
        block_id: usize,
    }

    let mut items = Vec::<Item>::new();
    for b in raw_boxes {
        let text = b.text.trim().to_string();
        if text.is_empty() {
            continue;
        }
        let Some((x, y, w, h)) = quad_norm_box(&b.quad, img_w, img_h) else {
            continue;
        };
        let cx = x + w * 0.5;
        let cy = y + h * 0.5;
        let mut table_id = None;
        let mut row = None;
        let mut col = None;
        for (ti, g) in grids.iter().enumerate() {
            if cx >= g.x1 - 0.005 && cx <= g.x2 + 0.005 && cy >= g.y1 - 0.005 && cy <= g.y2 + 0.005 {
                if let (Some(r), Some(c)) = (find_interval(&g.row_ys, cy), find_interval(&g.col_xs, cx)) {
                    table_id = Some(ti);
                    row = Some(r);
                    col = Some(c);
                    break;
                }
            }
        }
        items.push(Item {
            text,
            score: b.score.clamp(0.0, 1.0),
            x,
            y,
            w,
            h,
            table_id,
            row,
            col,
            block_id: 0,
        });
    }

    // Build structured OcrTable objects
    let mut tables = Vec::<OcrTable>::new();
    for (ti, g) in grids.iter().enumerate() {
        let n_rows = g.row_ys.len().saturating_sub(1);
        let n_cols = g.col_xs.len().saturating_sub(1);
        let mut cell_buckets: Vec<Vec<Vec<&Item>>> = vec![vec![Vec::new(); n_cols]; n_rows];
        for it in &items {
            if it.table_id == Some(ti) {
                if let (Some(r), Some(c)) = (it.row, it.col) {
                    if r < n_rows && c < n_cols {
                        cell_buckets[r][c].push(it);
                    }
                }
            }
        }
        let mut rows = Vec::with_capacity(n_rows);
        let mut cells = Vec::new();
        for r in 0..n_rows {
            let mut row_texts = Vec::with_capacity(n_cols);
            for c in 0..n_cols {
                let bucket = &mut cell_buckets[r][c];
                bucket.sort_by(|a, b| {
                    let dy = (a.y + a.h * 0.5) - (b.y + b.h * 0.5);
                    if dy.abs() > a.h.min(b.h) * 0.5 {
                        a.y.total_cmp(&b.y)
                    } else {
                        a.x.total_cmp(&b.x)
                    }
                });
                let text = bucket
                    .iter()
                    .map(|it| it.text.as_str())
                    .collect::<Vec<_>>()
                    .join(" ");
                let score = if bucket.is_empty() {
                    1.0
                } else {
                    bucket.iter().map(|it| it.score).fold(1.0f32, f32::min)
                };
                let (cx, cy, cw, ch) = map_box_from_rotated(
                    g.col_xs[c],
                    g.row_ys[r],
                    g.col_xs[c + 1] - g.col_xs[c],
                    g.row_ys[r + 1] - g.row_ys[r],
                    rotation_cw,
                );
                if !text.is_empty() {
                    cells.push(OcrTableCell {
                        row: r,
                        col: c,
                        x: cx,
                        y: cy,
                        width: cw,
                        height: ch,
                        text: text.clone(),
                        score,
                    });
                }
                row_texts.push(text);
            }
            rows.push(row_texts);
        }
        let (tx, ty, tw, th) =
            map_box_from_rotated(g.x1, g.y1, g.x2 - g.x1, g.y2 - g.y1, rotation_cw);
        tables.push(OcrTable {
            x: tx,
            y: ty,
            width: tw,
            height: th,
            rows,
            cells,
        });
    }

    // Median line height for column-gap detection
    let mut heights: Vec<f32> = items.iter().map(|it| it.h).collect();
    heights.sort_by(|a, b| a.total_cmp(b));
    let median_h = heights.get(heights.len() / 2).copied().unwrap_or(0.02).max(0.008);
    let y_tol = median_h * 0.55;
    let col_gap_thresh = (median_h * 2.5).max(0.045);

    // Group items into visual rows, then split rows by wide column gaps or table boundaries
    items.sort_by(|a, b| a.y.total_cmp(&b.y).then_with(|| a.x.total_cmp(&b.x)));
    let mut visual_rows: Vec<Vec<usize>> = Vec::new();
    for idx in 0..items.len() {
        let mid_y = items[idx].y + items[idx].h * 0.5;
        let found = visual_rows.iter_mut().find(|row| {
            let first = &items[row[0]];
            let first_mid = first.y + first.h * 0.5;
            first.table_id == items[idx].table_id && (first_mid - mid_y).abs() < y_tol
        });
        if let Some(row) = found {
            row.push(idx);
        } else {
            visual_rows.push(vec![idx]);
        }
    }

    let mut lines = Vec::<String>::new();
    let mut next_block = 1usize;

    for row in &mut visual_rows {
        row.sort_by(|&a, &b| items[a].x.total_cmp(&items[b].x));
        let in_table = items[row[0]].table_id.is_some();
        if in_table {
            // Preserve cell boundaries using double space / tab separation without scrambling
            let mut segments = Vec::<String>::new();
            let mut cur_col = items[row[0]].col;
            let mut cur_text = String::new();
            for &idx in row.iter() {
                items[idx].block_id = items[idx].table_id.unwrap_or(0) + 1;
                if items[idx].col != cur_col {
                    if !cur_text.is_empty() {
                        segments.push(std::mem::take(&mut cur_text));
                    }
                    cur_col = items[idx].col;
                }
                if !cur_text.is_empty() {
                    cur_text.push(' ');
                }
                cur_text.push_str(&items[idx].text);
            }
            if !cur_text.is_empty() {
                segments.push(cur_text);
            }
            if !segments.is_empty() {
                lines.push(segments.join("  "));
            }
        } else {
            // Split non-table row across wide column gaps so left/right columns stay separate
            let mut chunks: Vec<Vec<usize>> = Vec::new();
            for &idx in row.iter() {
                if let Some(last_chunk) = chunks.last_mut() {
                    let prev = &items[*last_chunk.last().unwrap()];
                    let gap = items[idx].x - (prev.x + prev.w);
                    if gap > col_gap_thresh {
                        chunks.push(vec![idx]);
                    } else {
                        last_chunk.push(idx);
                    }
                } else {
                    chunks.push(vec![idx]);
                }
            }
            for chunk in chunks {
                let bid = next_block;
                next_block += 1;
                let mut text = String::new();
                for &idx in &chunk {
                    items[idx].block_id = bid;
                    if !text.is_empty() {
                        text.push(' ');
                    }
                    text.push_str(&items[idx].text);
                }
                if !text.is_empty() {
                    lines.push(text);
                }
            }
        }
    }

    // Emit atomic regions mapped back to original unrotated image coordinates
    let regions: Vec<OcrRegion> = items
        .into_iter()
        .map(|it| {
            let (rx, ry, rw, rh) = map_box_from_rotated(it.x, it.y, it.w, it.h, rotation_cw);
            OcrRegion {
                text: it.text,
                x: rx,
                y: ry,
                width: rw,
                height: rh,
                score: it.score,
                block_id: Some(it.block_id),
                table_id: it.table_id,
                row: it.row,
                col: it.col,
                low_confidence: it.score < LOW_CONFIDENCE_THRESHOLD,
            }
        })
        .collect();

    let frames: Vec<OcrFrame> = frames_rot
        .into_iter()
        .map(|f| {
            let (fx, fy, fw, fh) = map_box_from_rotated(f.x, f.y, f.width, f.height, rotation_cw);
            OcrFrame {
                x: fx,
                y: fy,
                width: fw,
                height: fh,
                kind: f.kind,
            }
        })
        .collect();

    LayoutOutput {
        lines,
        regions,
        frames,
        tables,
    }
}
