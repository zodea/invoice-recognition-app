use image::{Rgb, RgbImage};
use std::collections::VecDeque;

pub type Quad = [[f32; 2]; 4];

fn dist(a: [f32; 2], b: [f32; 2]) -> f32 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

fn cross(o: [f32; 2], a: [f32; 2], b: [f32; 2]) -> f32 {
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
}

fn convex_hull(mut pts: Vec<[f32; 2]>) -> Vec<[f32; 2]> {
    if pts.len() <= 2 {
        return pts;
    }
    pts.sort_by(|a, b| {
        a[0].total_cmp(&b[0])
            .then_with(|| a[1].total_cmp(&b[1]))
    });
    pts.dedup();
    if pts.len() <= 2 {
        return pts;
    }
    let mut lower = Vec::new();
    for &p in &pts {
        while lower.len() >= 2 && cross(lower[lower.len() - 2], lower[lower.len() - 1], p) <= 0.0 {
            lower.pop();
        }
        lower.push(p);
    }
    let mut upper = Vec::new();
    for &p in pts.iter().rev() {
        while upper.len() >= 2 && cross(upper[upper.len() - 2], upper[upper.len() - 1], p) <= 0.0 {
            upper.pop();
        }
        upper.push(p);
    }
    lower.pop();
    upper.pop();
    lower.extend(upper);
    lower
}

/// Computes minimum-area enclosing rectangle of a convex polygon via rotating edges.
fn min_area_rect(hull: &[[f32; 2]]) -> Option<Quad> {
    if hull.len() < 3 {
        return None;
    }
    let mut best_area = f32::INFINITY;
    let mut best_rect = [[0.0f32; 2]; 4];
    for i in 0..hull.len() {
        let p0 = hull[i];
        let p1 = hull[(i + 1) % hull.len()];
        let edge_x = p1[0] - p0[0];
        let edge_y = p1[1] - p0[1];
        let len = edge_x.hypot(edge_y);
        if len < 1e-5 {
            continue;
        }
        let ux = edge_x / len;
        let uy = edge_y / len;
        let vx = -uy;
        let vy = ux;
        let mut min_u = f32::INFINITY;
        let mut max_u = f32::NEG_INFINITY;
        let mut min_v = f32::INFINITY;
        let mut max_v = f32::NEG_INFINITY;
        for &p in hull {
            let u = p[0] * ux + p[1] * uy;
            let v = p[0] * vx + p[1] * vy;
            min_u = min_u.min(u);
            max_u = max_u.max(u);
            min_v = min_v.min(v);
            max_v = max_v.max(v);
        }
        let area = (max_u - min_u) * (max_v - min_v);
        if area < best_area {
            best_area = area;
            best_rect = [
                [min_u * ux + min_v * vx, min_u * uy + min_v * vy],
                [max_u * ux + min_v * vx, max_u * uy + min_v * vy],
                [max_u * ux + max_v * vx, max_u * uy + max_v * vy],
                [min_u * ux + max_v * vx, min_u * uy + max_v * vy],
            ];
        }
    }
    if !best_area.is_finite() {
        return None;
    }
    Some(order_quad(best_rect))
}

pub fn order_quad(mut pts: Quad) -> Quad {
    pts.sort_by(|a, b| a[0].total_cmp(&b[0]));
    let mut left = [pts[0], pts[1]];
    let mut right = [pts[2], pts[3]];
    if left[1][1] < left[0][1] {
        left.swap(0, 1);
    }
    if right[1][1] < right[0][1] {
        right.swap(0, 1);
    }
    [left[0], right[0], right[1], left[1]]
}

/// Expands an oriented rectangle outward by DBNet's unclip distance `area * ratio / perimeter`.
pub fn unclip_rect(rect: Quad, unclip_ratio: f32) -> Quad {
    let w = 0.5 * (dist(rect[0], rect[1]) + dist(rect[3], rect[2]));
    let h = 0.5 * (dist(rect[0], rect[3]) + dist(rect[1], rect[2]));
    if w < 1e-3 || h < 1e-3 {
        return rect;
    }
    let area = w * h;
    let perimeter = 2.0 * (w + h);
    let d = area * unclip_ratio / perimeter;

    let ux = (rect[1][0] - rect[0][0]) / dist(rect[0], rect[1]).max(1e-5);
    let uy = (rect[1][1] - rect[0][1]) / dist(rect[0], rect[1]).max(1e-5);
    let vx = (rect[3][0] - rect[0][0]) / dist(rect[0], rect[3]).max(1e-5);
    let vy = (rect[3][1] - rect[0][1]) / dist(rect[0], rect[3]).max(1e-5);

    [
        [rect[0][0] - d * ux - d * vx, rect[0][1] - d * uy - d * vy],
        [rect[1][0] + d * ux - d * vx, rect[1][1] + d * uy - d * vy],
        [rect[2][0] + d * ux + d * vx, rect[2][1] + d * uy + d * vy],
        [rect[3][0] - d * ux + d * vx, rect[3][1] - d * uy + d * vy],
    ]
}

/// DBNet post-processing: binarization (thresh=0.30), connected components,
/// box_score_fast (>= 0.60), minAreaRect, analytical unclip (1.6), coordinate scaling.
pub fn extract_det_boxes(
    prob_map: &[f32],
    map_w: usize,
    map_h: usize,
    src_w: u32,
    src_h: u32,
    scale_x: f32,
    scale_y: f32,
    thresh: f32,
    box_thresh: f32,
    unclip_ratio: f32,
) -> Vec<Quad> {
    let n = map_w * map_h;
    if prob_map.len() < n || map_w == 0 || map_h == 0 {
        return Vec::new();
    }
    let mut visited = vec![false; n];
    let mut queue = VecDeque::new();
    let mut boxes = Vec::new();

    for sy in 0..map_h {
        for sx in 0..map_w {
            let start = sy * map_w + sx;
            if visited[start] || prob_map[start] <= thresh {
                continue;
            }
            visited[start] = true;
            queue.clear();
            queue.push_back((sx, sy));

            let mut boundary = Vec::new();
            let mut min_x = sx;
            let mut max_x = sx;
            let mut min_y = sy;
            let mut max_y = sy;
            let mut count = 0usize;

            while let Some((x, y)) = queue.pop_front() {
                count += 1;
                min_x = min_x.min(x);
                max_x = max_x.max(x);
                min_y = min_y.min(y);
                max_y = max_y.max(y);

                let mut is_border = false;
                let neighbors = [
                    (x.wrapping_sub(1), y),
                    (x + 1, y),
                    (x, y.wrapping_sub(1)),
                    (x, y + 1),
                ];
                for (nx, ny) in neighbors {
                    if nx >= map_w || ny >= map_h {
                        is_border = true;
                        continue;
                    }
                    let ni = ny * map_w + nx;
                    if prob_map[ni] <= thresh {
                        is_border = true;
                    } else if !visited[ni] {
                        visited[ni] = true;
                        queue.push_back((nx, ny));
                    }
                }
                if is_border {
                    boundary.push([x as f32, y as f32]);
                }
            }

            if count < 9 || (max_x - min_x + 1) < 3 || (max_y - min_y + 1) < 3 {
                continue;
            }

            // box_score_fast: mean probability inside axis-aligned bbox of component
            let mut prob_sum = 0.0f32;
            let mut area_cnt = 0usize;
            for py in min_y..=max_y {
                let row = py * map_w;
                for px in min_x..=max_x {
                    prob_sum += prob_map[row + px];
                    area_cnt += 1;
                }
            }
            if area_cnt == 0 || (prob_sum / area_cnt as f32) < box_thresh {
                continue;
            }

            let hull = convex_hull(boundary);
            let Some(rect) = min_area_rect(&hull) else {
                continue;
            };
            let min_side = dist(rect[0], rect[1]).min(dist(rect[0], rect[3]));
            if min_side < 3.0 {
                continue;
            }
            let expanded = unclip_rect(rect, unclip_ratio);
            let mut scaled = [[0.0f32; 2]; 4];
            for i in 0..4 {
                scaled[i][0] = (expanded[i][0] * scale_x).clamp(0.0, src_w as f32);
                scaled[i][1] = (expanded[i][1] * scale_y).clamp(0.0, src_h as f32);
            }
            let sw = dist(scaled[0], scaled[1]).max(dist(scaled[3], scaled[2]));
            let sh = dist(scaled[0], scaled[3]).max(dist(scaled[1], scaled[2]));
            if sw >= 4.0 && sh >= 4.0 {
                boxes.push(order_quad(scaled));
            }
        }
    }
    boxes
}

fn quad_aabb(q: &Quad) -> (f32, f32, f32, f32) {
    let min_x = q.iter().map(|p| p[0]).fold(f32::INFINITY, f32::min);
    let max_x = q.iter().map(|p| p[0]).fold(f32::NEG_INFINITY, f32::max);
    let min_y = q.iter().map(|p| p[1]).fold(f32::INFINITY, f32::min);
    let max_y = q.iter().map(|p| p[1]).fold(f32::NEG_INFINITY, f32::max);
    (min_x, min_y, max_x, max_y)
}

fn aabb_iou(a: (f32, f32, f32, f32), b: (f32, f32, f32, f32)) -> f32 {
    let ix1 = a.0.max(b.0);
    let iy1 = a.1.max(b.1);
    let ix2 = a.2.min(b.2);
    let iy2 = a.3.min(b.3);
    let iw = (ix2 - ix1).max(0.0);
    let ih = (iy2 - iy1).max(0.0);
    let inter = iw * ih;
    if inter <= 0.0 {
        return 0.0;
    }
    let area_a = (a.2 - a.0).max(0.0) * (a.3 - a.1).max(0.0);
    let area_b = (b.2 - b.0).max(0.0) * (b.3 - b.1).max(0.0);
    let union = (area_a + area_b - inter).max(1e-5);
    let containment = inter / area_a.min(area_b).max(1e-5);
    (inter / union).max(if containment > 0.85 { containment } else { 0.0 })
}

/// Deduplicates overlapping quads from tiled detection (`DetSplit`).
pub fn nms_quads(mut quads: Vec<Quad>, iou_thresh: f32) -> Vec<Quad> {
    if quads.len() <= 1 {
        return quads;
    }
    quads.sort_by(|a, b| {
        let ba = quad_aabb(a);
        let bb = quad_aabb(b);
        let area_a = (ba.2 - ba.0) * (ba.3 - ba.1);
        let area_b = (bb.2 - bb.0) * (bb.3 - bb.1);
        area_b.total_cmp(&area_a)
    });
    let mut kept = Vec::new();
    let mut kept_aabbs = Vec::new();
    for q in quads {
        let aabb = quad_aabb(&q);
        if kept_aabbs.iter().any(|&ka| aabb_iou(ka, aabb) >= iou_thresh) {
            continue;
        }
        kept.push(q);
        kept_aabbs.push(aabb);
    }
    kept
}

/// Solves 8x8 linear system Ax = b with partial pivoting.
fn solve_8x8(mut a: [[f64; 8]; 8], mut b: [f64; 8]) -> Option<[f64; 8]> {
    for col in 0..8 {
        let mut pivot = col;
        let mut max_val = a[col][col].abs();
        for row in (col + 1)..8 {
            let v = a[row][col].abs();
            if v > max_val {
                max_val = v;
                pivot = row;
            }
        }
        if max_val < 1e-12 {
            return None;
        }
        a.swap(col, pivot);
        b.swap(col, pivot);
        let diag = a[col][col];
        for row in (col + 1)..8 {
            let factor = a[row][col] / diag;
            for c in col..8 {
                a[row][c] -= factor * a[col][c];
            }
            b[row] -= factor * b[col];
        }
    }
    let mut x = [0.0f64; 8];
    for row in (0..8).rev() {
        let mut sum = b[row];
        for c in (row + 1)..8 {
            sum -= a[row][c] * x[c];
        }
        x[row] = sum / a[row][row];
    }
    Some(x)
}

/// Perspective-warps a detected quad from `src` into an upright horizontal strip.
pub fn crop_quad(src: &RgbImage, quad: &Quad) -> Option<RgbImage> {
    let w = dist(quad[0], quad[1]).max(dist(quad[3], quad[2])).round() as u32;
    let h = dist(quad[0], quad[3]).max(dist(quad[1], quad[2])).round() as u32;
    if w < 2 || h < 2 {
        return None;
    }
    let dst_pts = [
        [0.0f64, 0.0],
        [w as f64, 0.0],
        [w as f64, h as f64],
        [0.0, h as f64],
    ];
    let mut mat = [[0.0f64; 8]; 8];
    let mut rhs = [0.0f64; 8];
    for i in 0..4 {
        let (x, y) = (dst_pts[i][0], dst_pts[i][1]);
        let (u, v) = (quad[i][0] as f64, quad[i][1] as f64);
        mat[2 * i] = [x, y, 1.0, 0.0, 0.0, 0.0, -u * x, -u * y];
        rhs[2 * i] = u;
        mat[2 * i + 1] = [0.0, 0.0, 0.0, x, y, 1.0, -v * x, -v * y];
        rhs[2 * i + 1] = v;
    }
    let h_mat = solve_8x8(mat, rhs)?;
    let (sw, sh) = (src.width() as i32, src.height() as i32);
    let mut out = RgbImage::new(w, h);

    for oy in 0..h {
        let yf = oy as f64 + 0.5;
        for ox in 0..w {
            let xf = ox as f64 + 0.5;
            let denom = h_mat[6] * xf + h_mat[7] * yf + 1.0;
            let sx = (h_mat[0] * xf + h_mat[1] * yf + h_mat[2]) / denom;
            let sy = (h_mat[3] * xf + h_mat[4] * yf + h_mat[5]) / denom;
            out.put_pixel(ox, oy, sample_bilinear(src, sw, sh, sx as f32, sy as f32));
        }
    }
    if h as f32 / w as f32 >= 1.5 {
        Some(image::imageops::rotate270(&out))
    } else {
        Some(out)
    }
}

fn sample_bilinear(img: &RgbImage, w: i32, h: i32, x: f32, y: f32) -> Rgb<u8> {
    let x = x.clamp(0.0, (w - 1).max(0) as f32);
    let y = y.clamp(0.0, (h - 1).max(0) as f32);
    let x0 = x.floor() as i32;
    let y0 = y.floor() as i32;
    let x1 = (x0 + 1).min(w - 1);
    let y1 = (y0 + 1).min(h - 1);
    let dx = x - x0 as f32;
    let dy = y - y0 as f32;
    let p00 = img.get_pixel(x0 as u32, y0 as u32).0;
    let p10 = img.get_pixel(x1 as u32, y0 as u32).0;
    let p01 = img.get_pixel(x0 as u32, y1 as u32).0;
    let p11 = img.get_pixel(x1 as u32, y1 as u32).0;
    let mut rgb = [0u8; 3];
    for c in 0..3 {
        let top = p00[c] as f32 * (1.0 - dx) + p10[c] as f32 * dx;
        let bot = p01[c] as f32 * (1.0 - dx) + p11[c] as f32 * dx;
        rgb[c] = (top * (1.0 - dy) + bot * dy).round().clamp(0.0, 255.0) as u8;
    }
    Rgb(rgb)
}

/// Greedy CTC decoding for a batch of PP-OCRv5 recognition outputs `[batch, steps, classes]`.
pub fn decode_ctc_batch(
    data: &[f32],
    batch: usize,
    steps: usize,
    classes: usize,
    dict: &[String],
) -> Vec<(String, f32)> {
    let mut results = Vec::with_capacity(batch);
    let stride = steps * classes;
    for b in 0..batch {
        let base = b * stride;
        let mut prev = 0usize;
        let mut text = String::new();
        let mut prob_sum = 0.0f32;
        let mut count = 0usize;
        for t in 0..steps {
            let offset = base + t * classes;
            let mut best_k = 0usize;
            let mut best_v = data[offset];
            for k in 1..classes {
                let v = data[offset + k];
                if v > best_v {
                    best_v = v;
                    best_k = k;
                }
            }
            if best_k != 0 && best_k != prev {
                let idx = best_k - 1;
                if idx < dict.len() {
                    text.push_str(&dict[idx]);
                } else if idx == dict.len() {
                    text.push(' ');
                }
                prob_sum += best_v.clamp(0.0, 1.0);
                count += 1;
            }
            prev = best_k;
        }
        let mean = if count > 0 { prob_sum / count as f32 } else { 0.0 };
        results.push((text, mean));
    }
    results
}
