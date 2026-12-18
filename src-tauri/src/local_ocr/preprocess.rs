use image::{imageops::FilterType, Rgb, RgbImage};
use ndarray::Array4;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum EnhanceMode {
    #[default]
    None,
    RedStampSuppress,
    ContrastUpscale,
}

impl EnhanceMode {
    pub fn as_str(self) -> &'static str {
        match self {
            EnhanceMode::None => "none",
            EnhanceMode::RedStampSuppress => "red_stamp_suppress",
            EnhanceMode::ContrastUpscale => "contrast_upscale",
        }
    }
}

pub fn decode_image(bytes: &[u8]) -> Result<RgbImage, String> {
    let img = image::load_from_memory(bytes).map_err(|e| format!("图片解码失败：{e}"))?;
    Ok(img.to_rgb8())
}

/// Suppresses red stamp ink (common on delivery notes & invoices) while preserving
/// black/blue handwriting and printed text, or upscales + enhances contrast for small crops.
pub fn apply_enhance(img: &RgbImage, mode: EnhanceMode) -> RgbImage {
    match mode {
        EnhanceMode::None => img.clone(),
        EnhanceMode::RedStampSuppress => {
            let (w, h) = img.dimensions();
            let mut out = RgbImage::new(w, h);
            for (x, y, p) in img.enumerate_pixels() {
                let [r, g, b] = p.0;
                let max_gb = g.max(b) as i32;
                let red_excess = r as i32 - max_gb;
                if r >= 120 && red_excess >= 35 {
                    // Red stamp pixel: lift toward white using red channel luminance
                    // so underlying dark ink stays visible while red tint disappears.
                    let l = (r as f32 * 0.85 + 255.0 * 0.15).min(255.0) as u8;
                    out.put_pixel(x, y, Rgb([l, l, l]));
                } else {
                    out.put_pixel(x, y, *p);
                }
            }
            // If crop is small, gently 2x upscale to help rec accuracy on tiny digits.
            if w.max(h) < 420 {
                let nw = (w * 2).min(1200);
                let nh = (h * 2).min(1200);
                image::imageops::resize(&out, nw, nh, FilterType::CatmullRom)
            } else {
                out
            }
        }
        EnhanceMode::ContrastUpscale => {
            let (w, h) = img.dimensions();
            let scaled = if w.max(h) < 900 {
                let scale = (900.0 / w.max(h) as f32).min(2.0);
                let nw = ((w as f32 * scale).round() as u32).max(1);
                let nh = ((h as f32 * scale).round() as u32).max(1);
                image::imageops::resize(img, nw, nh, FilterType::CatmullRom)
            } else {
                img.clone()
            };
            let mut hist = [0u32; 256];
            for p in scaled.pixels() {
                let lum = ((77 * p[0] as u32 + 150 * p[1] as u32 + 29 * p[2] as u32) >> 8) as usize;
                hist[lum.min(255)] += 1;
            }
            let total = (scaled.width() * scaled.height()).max(1);
            let low_cut = (total as f32 * 0.02) as u32;
            let high_cut = (total as f32 * 0.98) as u32;
            let mut acc = 0u32;
            let mut lo = 0u8;
            let mut hi = 255u8;
            for (i, &c) in hist.iter().enumerate() {
                acc += c;
                if acc >= low_cut {
                    lo = i as u8;
                    break;
                }
            }
            acc = 0;
            for (i, &c) in hist.iter().enumerate() {
                acc += c;
                if acc >= high_cut {
                    hi = i as u8;
                    break;
                }
            }
            let span = (hi as f32 - lo as f32).max(16.0);
            let mut out = scaled;
            for p in out.pixels_mut() {
                for ch in 0..3 {
                    let v = ((p[ch] as f32 - lo as f32) * 255.0 / span).clamp(0.0, 255.0) as u8;
                    p[ch] = v;
                }
            }
            out
        }
    }
}

pub fn rotate_cw(img: &RgbImage, deg: u16) -> RgbImage {
    match deg % 360 {
        90 => image::imageops::rotate90(img),
        180 => image::imageops::rotate180(img),
        270 => image::imageops::rotate270(img),
        _ => img.clone(),
    }
}

/// Maps normalized [0..1] box from an image that was rotated `deg` degrees clockwise
/// back into the original unrotated image's [0..1] coordinate space.
pub fn map_box_from_rotated(x: f32, y: f32, w: f32, h: f32, deg: u16) -> (f32, f32, f32, f32) {
    let clamp = |v: f32| v.clamp(0.0, 1.0);
    match deg % 360 {
        90 => {
            // Forward 90 CW: (ox, oy) -> (1 - oy, ox). Inverse: ox = ry, oy = 1 - rx.
            let nx = clamp(y);
            let ny = clamp(1.0 - x - w);
            (nx, ny, clamp(h), clamp(w))
        }
        180 => {
            let nx = clamp(1.0 - x - w);
            let ny = clamp(1.0 - y - h);
            (nx, ny, clamp(w), clamp(h))
        }
        270 => {
            // Forward 270 CW: (ox, oy) -> (oy, 1 - ox). Inverse: ox = 1 - ry, oy = rx.
            let nx = clamp(1.0 - y - h);
            let ny = clamp(x);
            (nx, ny, clamp(h), clamp(w))
        }
        _ => (clamp(x), clamp(y), clamp(w), clamp(h)),
    }
}

/// RapidOrientation / PP-LCNet_x1_0_doc_ori input: [1, 3, 224, 224], BGR ImageNet normalized.
pub fn doc_ori_tensor(img: &RgbImage) -> Array4<f32> {
    let resized = image::imageops::resize(img, 224, 224, FilterType::Triangle);
    let mean = [0.485f32, 0.456, 0.406];
    let std = [0.229f32, 0.224, 0.225];
    let mut tensor = Array4::<f32>::zeros((1, 3, 224, 224));
    for (x, y, p) in resized.enumerate_pixels() {
        let b = p[2] as f32 / 255.0;
        let g = p[1] as f32 / 255.0;
        let r = p[0] as f32 / 255.0;
        tensor[[0, 0, y as usize, x as usize]] = (b - mean[0]) / std[0];
        tensor[[0, 1, y as usize, x as usize]] = (g - mean[1]) / std[1];
        tensor[[0, 2, y as usize, x as usize]] = (r - mean[2]) / std[2];
    }
    tensor
}

pub struct DetInput {
    pub tensor: Array4<f32>,
    pub scale_x: f32,
    pub scale_y: f32,
}

/// Builds PP-OCRv5 DBNet detection tensor:
/// - Scales preserving aspect ratio if max edge > limit_side_len
/// - Pads bottom/right with white (255,255,255) to multiples of 32
/// - Normalizes BGR with Paddle ImageNet mean/std
pub fn det_tensor(img: &RgbImage, limit_side_len: u32) -> DetInput {
    let (src_w, src_h) = img.dimensions();
    let max_edge = src_w.max(src_h).max(1);
    let ratio = if max_edge > limit_side_len {
        limit_side_len as f32 / max_edge as f32
    } else {
        1.0
    };
    let rw = ((src_w as f32 * ratio).round() as u32).max(1);
    let rh = ((src_h as f32 * ratio).round() as u32).max(1);
    let resized = if rw != src_w || rh != src_h {
        image::imageops::resize(img, rw, rh, FilterType::Triangle)
    } else {
        img.clone()
    };
    let padded_w = rw.div_ceil(32).max(1) * 32;
    let padded_h = rh.div_ceil(32).max(1) * 32;

    let mean = [0.485f32, 0.456, 0.406];
    let std = [0.229f32, 0.224, 0.225];
    let white_norm = [
        (1.0 - mean[0]) / std[0],
        (1.0 - mean[1]) / std[1],
        (1.0 - mean[2]) / std[2],
    ];
    let mut tensor = Array4::<f32>::zeros((1, 3, padded_h as usize, padded_w as usize));
    for c in 0..3 {
        let mut slice = tensor.slice_mut(ndarray::s![0, c, .., ..]);
        slice.fill(white_norm[c]);
    }
    for (x, y, p) in resized.enumerate_pixels() {
        let b = p[2] as f32 / 255.0;
        let g = p[1] as f32 / 255.0;
        let r = p[0] as f32 / 255.0;
        tensor[[0, 0, y as usize, x as usize]] = (b - mean[0]) / std[0];
        tensor[[0, 1, y as usize, x as usize]] = (g - mean[1]) / std[1];
        tensor[[0, 2, y as usize, x as usize]] = (r - mean[2]) / std[2];
    }
    DetInput {
        tensor,
        scale_x: src_w as f32 / rw as f32,
        scale_y: src_h as f32 / rh as f32,
    }
}

/// Computes overlapping tiles (x, y, w, h) for very large or tall/wide images (`DetSplit`).
pub fn compute_tiles(w: u32, h: u32, tile_size: u32, overlap: u32) -> Vec<(u32, u32, u32, u32)> {
    let aspect = w.max(h) as f32 / w.min(h).max(1) as f32;
    if w.max(h) <= 2048 && aspect <= 2.2 {
        return vec![(0, 0, w, h)];
    }
    let step = tile_size.saturating_sub(overlap).max(256);
    let mut xs = Vec::new();
    let mut x = 0u32;
    loop {
        let tw = (w - x).min(tile_size);
        xs.push((x, tw));
        if x + tw >= w {
            break;
        }
        x = (x + step).min(w.saturating_sub(tile_size));
        if xs.last().is_some_and(|&(px, _)| px == x) {
            break;
        }
    }
    let mut ys = Vec::new();
    let mut y = 0u32;
    loop {
        let th = (h - y).min(tile_size);
        ys.push((y, th));
        if y + th >= h {
            break;
        }
        y = (y + step).min(h.saturating_sub(tile_size));
        if ys.last().is_some_and(|&(py, _)| py == y) {
            break;
        }
    }
    let mut tiles = Vec::with_capacity(xs.len() * ys.len());
    for &(ty, th) in &ys {
        for &(tx, tw) in &xs {
            tiles.push((tx, ty, tw, th));
        }
    }
    tiles
}

/// PP-OCRv5 textline orientation cls input: [N, 3, 80, 160], BGR (x/255 - 0.5)/0.5.
pub fn cls_batch_tensor(crops: &[&RgbImage]) -> Array4<f32> {
    let n = crops.len();
    let mut tensor = Array4::<f32>::zeros((n, 3, 80, 160));
    for (idx, crop) in crops.iter().enumerate() {
        let (cw, ch) = crop.dimensions();
        let target_w = (((cw as f32 * 80.0 / ch.max(1) as f32).ceil()) as u32).clamp(1, 160);
        let resized = image::imageops::resize(*crop, target_w, 80, FilterType::Triangle);
        for (x, y, p) in resized.enumerate_pixels() {
            tensor[[idx, 0, y as usize, x as usize]] = (p[2] as f32 / 255.0 - 0.5) / 0.5;
            tensor[[idx, 1, y as usize, x as usize]] = (p[1] as f32 / 255.0 - 0.5) / 0.5;
            tensor[[idx, 2, y as usize, x as usize]] = (p[0] as f32 / 255.0 - 0.5) / 0.5;
        }
    }
    tensor
}

/// Discrete width buckets for DirectML shader cache reuse.
pub fn rec_width_bucket(w: u32) -> u32 {
    const BUCKETS: [u32; 10] = [128, 192, 256, 320, 480, 640, 800, 960, 1280, 1920];
    for &b in &BUCKETS {
        if w <= b {
            return b;
        }
    }
    w.div_ceil(64) * 64
}

/// PP-OCRv5 rec batch input: [N, 3, 48, bucket_w], BGR (x/255 - 0.5)/0.5, zero-padded on right.
pub fn rec_batch_tensor(crops: &[&RgbImage], bucket_w: u32) -> Array4<f32> {
    let n = crops.len();
    let mut tensor = Array4::<f32>::zeros((n, 3, 48, bucket_w as usize));
    for (idx, crop) in crops.iter().enumerate() {
        let (cw, ch) = crop.dimensions();
        let target_w = (((cw as f32 * 48.0 / ch.max(1) as f32).ceil()) as u32).clamp(1, bucket_w);
        let resized = image::imageops::resize(*crop, target_w, 48, FilterType::Triangle);
        for (x, y, p) in resized.enumerate_pixels() {
            tensor[[idx, 0, y as usize, x as usize]] = (p[2] as f32 / 255.0 - 0.5) / 0.5;
            tensor[[idx, 1, y as usize, x as usize]] = (p[1] as f32 / 255.0 - 0.5) / 0.5;
            tensor[[idx, 2, y as usize, x as usize]] = (p[0] as f32 / 255.0 - 0.5) / 0.5;
        }
    }
    tensor
}
