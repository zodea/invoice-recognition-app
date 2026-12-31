pub mod layout;
pub mod postprocess;
pub mod preprocess;

use base64::{engine::general_purpose, Engine as _};
use image::imageops;
use ort::{
    environment::Environment,
    ep,
    session::{builder::GraphOptimizationLevel, Session},
    value::TensorRef,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

use crate::local_ocr::{
    layout::{build_structured_layout, detect_frames_and_tables, OcrFrame, OcrRegion, OcrTable, RawTextBox},
    postprocess::{crop_quad, decode_ctc_batch, extract_det_boxes, nms_quads, Quad},
    preprocess::{
        apply_enhance, cls_batch_tensor, compute_tiles, decode_image, det_tensor, doc_ori_tensor,
        rec_batch_tensor, rec_width_bucket, rotate_cw, EnhanceMode,
    },
};

const CACHE_VERSION: u32 = 2;
const IDLE_UNLOAD_SECS: u64 = 180;
const REC_BATCH_SIZE: usize = 16;
const DEFAULT_DET_THRESH: f32 = 0.30;
const DEFAULT_BOX_THRESH: f32 = 0.60;
const DEFAULT_UNCLIP_RATIO: f32 = 1.6;
const RELAXED_BOX_THRESH: f32 = 0.45;
const RELAXED_UNCLIP_RATIO: f32 = 1.8;
const SPARSE_DET_BOX_THRESHOLD: usize = 3;

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct OcrOptions {
    pub max_edge: Option<u32>,
    #[serde(default)]
    pub enhance: EnhanceMode,
    pub detect_frames: Option<bool>,
    pub auto_rotate: Option<bool>,
    pub skip_cache: Option<bool>,
    pub box_thresh: Option<f32>,
    pub unclip_ratio: Option<f32>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct DetParams {
    box_thresh: f32,
    unclip_ratio: f32,
    allow_auto_relax: bool,
}

fn resolve_det_params(opts: &OcrOptions) -> DetParams {
    let is_enhanced = opts.enhance != EnhanceMode::None;
    let explicit_box = opts
        .box_thresh
        .filter(|v| v.is_finite() && *v > 0.0 && *v < 1.0);
    let explicit_unclip = opts
        .unclip_ratio
        .filter(|v| v.is_finite() && *v >= 1.0 && *v <= 4.0);
    let box_thresh = explicit_box
        .map(|v| v.clamp(0.1, 0.95))
        .unwrap_or(if is_enhanced {
            RELAXED_BOX_THRESH
        } else {
            DEFAULT_BOX_THRESH
        });
    let unclip_ratio = explicit_unclip
        .map(|v| v.clamp(1.0, 3.0))
        .unwrap_or(if is_enhanced {
            RELAXED_UNCLIP_RATIO
        } else {
            DEFAULT_UNCLIP_RATIO
        });
    let allow_auto_relax = explicit_box.is_none() && box_thresh > RELAXED_BOX_THRESH;
    DetParams {
        box_thresh,
        unclip_ratio,
        allow_auto_relax,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalOcrStatus {
    pub available: bool,
    pub engine: String,
    pub provider: String,
    pub model_dir: Option<String>,
    pub models_loaded: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalOcrResponse {
    pub version: u32,
    pub engine: String,
    pub provider: String,
    pub cached: bool,
    pub rotation: u16,
    pub lines: Vec<String>,
    pub regions: Vec<OcrRegion>,
    pub frames: Vec<OcrFrame>,
    pub tables: Vec<OcrTable>,
}

struct LoadedEngine {
    det: Session,
    rec: Session,
    cls: Option<Session>,
    doc_ori: Option<Session>,
    dict: Vec<String>,
    provider: String,
    last_used: Instant,
}

static ORT_INIT: OnceLock<Result<Environment, String>> = OnceLock::new();
static ENGINE: OnceLock<Mutex<Option<LoadedEngine>>> = OnceLock::new();
static REAPER_STARTED: OnceLock<()> = OnceLock::new();
static DATA_DIR_OVERRIDE: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();

pub fn set_data_dir(dir: PathBuf) {
    let lock = DATA_DIR_OVERRIDE.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = lock.lock() {
        *guard = Some(dir);
    }
}

fn current_data_dir() -> Option<PathBuf> {
    DATA_DIR_OVERRIDE
        .get()
        .and_then(|m| m.lock().ok())
        .and_then(|g| g.clone())
}

fn engine_mutex() -> &'static Mutex<Option<LoadedEngine>> {
    ENGINE.get_or_init(|| Mutex::new(None))
}

fn start_idle_reaper() {
    REAPER_STARTED.get_or_init(|| {
        std::thread::Builder::new()
            .name("local-ocr-reaper".into())
            .spawn(|| loop {
                std::thread::sleep(Duration::from_secs(30));
                if let Ok(mut guard) = engine_mutex().lock() {
                    if let Some(eng) = guard.as_ref() {
                        if eng.last_used.elapsed() >= Duration::from_secs(IDLE_UNLOAD_SECS) {
                            *guard = None;
                        }
                    }
                }
            })
            .ok();
    });
}

pub fn resolve_model_dir() -> Option<PathBuf> {
    let mut candidates = Vec::<PathBuf>::new();
    if let Ok(env_dir) = std::env::var("OCR_MODELS_DIR") {
        if !env_dir.trim().is_empty() {
            candidates.push(PathBuf::from(env_dir));
        }
    }
    if let Some(data_dir) = current_data_dir() {
        candidates.push(data_dir.join("ocr-models-v5"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join("ocr-models-v5"));
            candidates.push(exe_dir.join("resources").join("ocr-models-v5"));
            // macOS .app bundle layout: Contents/MacOS/app -> Contents/Resources/resources/ocr-models-v5
            if let Some(contents_dir) = exe_dir.parent() {
                candidates.push(
                    contents_dir
                        .join("Resources")
                        .join("resources")
                        .join("ocr-models-v5"),
                );
                candidates.push(contents_dir.join("Resources").join("ocr-models-v5"));
            }
            // Dev layout: src-tauri/target/{debug,release}/app -> source-stable/ocr-models-v5
            if let Some(p) = exe_dir.parent().and_then(|p| p.parent()).and_then(|p| p.parent()) {
                candidates.push(p.join("ocr-models-v5"));
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("ocr-models-v5"));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join("ocr-models-v5"));
        }
    }
    candidates.into_iter().find(|dir| has_required_models(dir))
}

fn pick_first_existing(dir: &Path, names: &[&str]) -> Option<PathBuf> {
    names.iter().map(|n| dir.join(n)).find(|p| p.is_file())
}

fn rec_model_candidates_for_mode(mode: Option<&str>) -> Vec<String> {
    const SERVER_FIRST: [&str; 4] = [
        "ch_PP-OCRv5_rec_server_fp16.onnx",
        "ch_PP-OCRv5_rec_server.onnx",
        "ch_PP-OCRv5_rec_mobile_fp16.onnx",
        "ch_PP-OCRv5_rec_mobile.onnx",
    ];
    const MOBILE_FIRST: [&str; 4] = [
        "ch_PP-OCRv5_rec_mobile_fp16.onnx",
        "ch_PP-OCRv5_rec_mobile.onnx",
        "ch_PP-OCRv5_rec_server_fp16.onnx",
        "ch_PP-OCRv5_rec_server.onnx",
    ];
    let trimmed = mode.unwrap_or("").trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("auto")
        || trimmed.eq_ignore_ascii_case("server")
    {
        return SERVER_FIRST.iter().map(|s| (*s).to_string()).collect();
    }
    if trimmed.eq_ignore_ascii_case("mobile") {
        return MOBILE_FIRST.iter().map(|s| (*s).to_string()).collect();
    }
    let mut list = Vec::with_capacity(SERVER_FIRST.len() + 1);
    if !trimmed.contains('/') && !trimmed.contains('\\') && !trimmed.contains("..") {
        list.push(trimmed.to_string());
    }
    for name in SERVER_FIRST {
        if !list.iter().any(|existing| existing == name) {
            list.push(name.to_string());
        }
    }
    list
}

fn pick_rec_model_in_dir(dir: &Path, mode: Option<&str>) -> Option<PathBuf> {
    rec_model_candidates_for_mode(mode)
        .into_iter()
        .map(|name| dir.join(name))
        .find(|p| p.is_file())
}

fn pick_rec_model(dir: &Path) -> Option<PathBuf> {
    let env_mode = std::env::var("OCR_REC_MODEL").ok();
    pick_rec_model_in_dir(dir, env_mode.as_deref())
}

fn has_required_models(dir: &Path) -> bool {
    pick_first_existing(
        dir,
        &[
            "ch_PP-OCRv5_mobile_det_fp16.onnx",
            "ch_PP-OCRv5_mobile_det.onnx",
        ],
    )
    .is_some()
        && pick_rec_model(dir).is_some()
        && dir.join("ppocrv5_dict.txt").is_file()
}

fn ort_dylib_names() -> &'static [&'static str] {
    if cfg!(target_os = "windows") {
        &["onnxruntime.dll"]
    } else if cfg!(target_os = "macos") {
        &["libonnxruntime.dylib", "libonnxruntime.1.dylib"]
    } else {
        &["libonnxruntime.so.1", "libonnxruntime.so"]
    }
}

fn find_ort_in_dir(dir: &Path) -> Option<PathBuf> {
    for name in ort_dylib_names() {
        let p = dir.join(name);
        if p.is_file() {
            return Some(p);
        }
    }
    if cfg!(target_os = "macos") {
        if let Ok(entries) = fs::read_dir(dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file() {
                    if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                        if name.starts_with("libonnxruntime") && name.ends_with(".dylib") {
                            return Some(path);
                        }
                    }
                }
            }
        }
    }
    None
}

fn resolve_ort_dylib() -> Option<PathBuf> {
    if let Ok(env_path) = std::env::var("ORT_DYLIB_PATH") {
        let trimmed = env_path.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    let (node_platform, node_arch) = if cfg!(target_os = "windows") {
        ("win32", if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" })
    } else if cfg!(target_os = "macos") {
        ("darwin", if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" })
    } else {
        ("linux", if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" })
    };
    let mut candidate_dirs = Vec::<PathBuf>::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            // macOS .app bundle layout: Contents/MacOS/app -> Contents/Frameworks/libonnxruntime.dylib
            if let Some(contents_dir) = exe_dir.parent() {
                candidate_dirs.push(contents_dir.join("Frameworks"));
                candidate_dirs.push(contents_dir.join("Resources").join("resources").join("ort"));
                candidate_dirs.push(contents_dir.join("Resources").join("ort"));
            }
            candidate_dirs.push(exe_dir.to_path_buf());
            candidate_dirs.push(exe_dir.join("resources").join("ort"));
            if let Some(p) = exe_dir.parent().and_then(|p| p.parent()).and_then(|p| p.parent()) {
                candidate_dirs.push(
                    p.join("node_modules")
                        .join("onnxruntime-node")
                        .join("bin")
                        .join("napi-v6")
                        .join(node_platform)
                        .join(node_arch),
                );
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        for base in [Some(cwd.as_path()), cwd.parent()] {
            if let Some(b) = base {
                candidate_dirs.push(b.to_path_buf());
                candidate_dirs.push(
                    b.join("node_modules")
                        .join("onnxruntime-node")
                        .join("bin")
                        .join("napi-v6")
                        .join(node_platform)
                        .join(node_arch),
                );
            }
        }
    }
    candidate_dirs.into_iter().find_map(|d| find_ort_in_dir(&d))
}

fn ensure_ort_initialized() -> Result<Environment, String> {
    ORT_INIT
        .get_or_init(|| {
            let expected = ort_dylib_names()[0];
            let dylib = resolve_ort_dylib()
                .ok_or_else(|| format!("找不到 onnxruntime 动态库（{expected}）"))?;
            let env = ort::init_from(dylib.to_string_lossy().as_ref())
                .map_err(|e| format!("初始化 ONNX Runtime 失败：{e}"))?
                .with_name("songhuodan-local-ocr")
                .build()
                .map_err(|e| format!("创建 ONNX Runtime 环境失败：{e}"))?;
            Ok(env)
        })
        .clone()
}

fn build_session(env: &Environment, model_path: &Path, use_dml: bool) -> Result<Session, String> {
    let builder = Session::builder(env)
        .map_err(|e| format!("创建 ORT Session 失败：{e}"))?
        .with_optimization_level(GraphOptimizationLevel::Level3)
        .map_err(|e| format!("设置 ORT 优化级别失败：{e}"))?;

    #[cfg(target_os = "windows")]
    let mut builder = if use_dml {
        builder
            .with_memory_pattern(false)
            .map_err(|e| format!("关闭 ORT memory_pattern 失败：{e}"))?
            .with_execution_providers([
                ep::DirectML::default().with_device_id(0).build(),
                ep::CPU::default().build(),
            ])
            .map_err(|e| format!("配置 DirectML EP 失败：{e}"))?
    } else {
        let threads = std::thread::available_parallelism()
            .map(|n| n.get().clamp(2, 6))
            .unwrap_or(4);
        builder
            .with_intra_threads(threads)
            .map_err(|e| format!("设置 ORT 线程数失败：{e}"))?
            .with_execution_providers([ep::CPU::default().build()])
            .map_err(|e| format!("配置 CPU EP 失败：{e}"))?
    };

    #[cfg(not(target_os = "windows"))]
    let mut builder = {
        let _ = use_dml;
        let threads = std::thread::available_parallelism()
            .map(|n| n.get().clamp(2, 6))
            .unwrap_or(4);
        builder
            .with_intra_threads(threads)
            .map_err(|e| format!("设置 ORT 线程数失败：{e}"))?
            .with_execution_providers([ep::CPU::default().build()])
            .map_err(|e| format!("配置 CPU EP 失败：{e}"))?
    };

    builder
        .commit_from_file(model_path)
        .map_err(|e| format!("加载模型 {} 失败：{e}", model_path.display()))
}

fn load_engine(model_dir: &Path) -> Result<LoadedEngine, String> {
    let env = ensure_ort_initialized()?;
    let det_path = pick_first_existing(
        model_dir,
        &[
            "ch_PP-OCRv5_mobile_det_fp16.onnx",
            "ch_PP-OCRv5_mobile_det.onnx",
        ],
    )
    .ok_or_else(|| "缺少 PP-OCRv5 检测模型".to_string())?;
    let rec_path = pick_rec_model(model_dir)
        .ok_or_else(|| "缺少 PP-OCRv5 识别模型".to_string())?;
    let cls_path = pick_first_existing(
        model_dir,
        &[
            "ch_PP-LCNet_x0_25_textline_ori_cls_mobile_fp16.onnx",
            "ch_PP-LCNet_x0_25_textline_ori_cls_mobile.onnx",
        ],
    );
    let doc_ori_path = pick_first_existing(
        model_dir,
        &["rapid_orientation_fp16.onnx", "rapid_orientation.onnx"],
    );
    let dict_path = model_dir.join("ppocrv5_dict.txt");

    let dict_raw = fs::read_to_string(&dict_path)
        .map_err(|e| format!("读取 PP-OCRv5 词典失败：{e}"))?;
    let mut dict: Vec<String> = dict_raw
        .replace("\r\n", "\n")
        .split('\n')
        .map(|s| s.to_string())
        .collect();
    while dict.last().is_some_and(|s| s.is_empty()) {
        dict.pop();
    }
    if dict.len() < 1000 {
        return Err(format!("PP-OCRv5 词典异常（仅 {} 项）", dict.len()));
    }

    let prefer_dml = cfg!(target_os = "windows")
        && std::env::var("LOCAL_OCR_FORCE_CPU")
            .map(|v| v != "1" && !v.eq_ignore_ascii_case("true"))
            .unwrap_or(true);

    let (det, rec, cls, doc_ori, provider) = if prefer_dml {
        match (
            build_session(&env, &det_path, true),
            build_session(&env, &rec_path, true),
        ) {
            (Ok(d), Ok(r)) => {
                let c = cls_path
                    .as_deref()
                    .and_then(|p| build_session(&env, p, true).ok());
                let o = doc_ori_path
                    .as_deref()
                    .and_then(|p| build_session(&env, p, true).ok());
                (d, r, c, o, "directml".to_string())
            }
            _ => {
                let d = build_session(&env, &det_path, false)?;
                let r = build_session(&env, &rec_path, false)?;
                let c = cls_path
                    .as_deref()
                    .and_then(|p| build_session(&env, p, false).ok());
                let o = doc_ori_path
                    .as_deref()
                    .and_then(|p| build_session(&env, p, false).ok());
                (d, r, c, o, "cpu".to_string())
            }
        }
    } else {
        let d = build_session(&env, &det_path, false)?;
        let r = build_session(&env, &rec_path, false)?;
        let c = cls_path
            .as_deref()
            .and_then(|p| build_session(&env, p, false).ok());
        let o = doc_ori_path
            .as_deref()
            .and_then(|p| build_session(&env, p, false).ok());
        (d, r, c, o, "cpu".to_string())
    };

    start_idle_reaper();
    Ok(LoadedEngine {
        det,
        rec,
        cls,
        doc_ori,
        dict,
        provider,
        last_used: Instant::now(),
    })
}

fn cache_dir() -> Option<PathBuf> {
    current_data_dir().map(|d| d.join("ocr-cache-v5"))
}

fn cache_key(bytes: &[u8], opts: &OcrOptions) -> String {
    let det_params = resolve_det_params(opts);
    let mut h = Sha256::new();
    h.update(b"ppocrv5-golden-v3|");
    h.update(opts.max_edge.unwrap_or(2400).to_le_bytes());
    h.update(opts.enhance.as_str().as_bytes());
    h.update(det_params.box_thresh.to_le_bytes());
    h.update(det_params.unclip_ratio.to_le_bytes());
    h.update([
        opts.detect_frames.unwrap_or(true) as u8,
        opts.auto_rotate.unwrap_or(true) as u8,
        det_params.allow_auto_relax as u8,
    ]);
    h.update(bytes);
    hex::encode(h.finalize())
}

fn read_cache(key: &str) -> Option<LocalOcrResponse> {
    let path = cache_dir()?.join(format!("{key}.json"));
    let text = fs::read_to_string(path).ok()?;
    let mut resp: LocalOcrResponse = serde_json::from_str(&text).ok()?;
    if resp.version == CACHE_VERSION {
        resp.cached = true;
        Some(resp)
    } else {
        None
    }
}

fn write_cache(key: &str, resp: &LocalOcrResponse) {
    let Some(dir) = cache_dir() else {
        return;
    };
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    let path = dir.join(format!("{key}.json"));
    let tmp = dir.join(format!("{key}.{}.tmp", std::process::id()));
    if let Ok(json) = serde_json::to_vec(resp) {
        if fs::write(&tmp, json).is_ok() {
            let _ = fs::rename(&tmp, &path);
        }
    }
}

fn detect_doc_rotation(session: &mut Session, img: &image::RgbImage) -> u16 {
    let input = doc_ori_tensor(img);
    let Ok(tref) = TensorRef::from_array_view(input.view()) else {
        return 0;
    };
    let Ok(outputs) = session.run(ort::inputs![tref]) else {
        return 0;
    };
    let Ok((_shape, data)) = outputs[0].try_extract_tensor::<f32>() else {
        return 0;
    };
    if data.len() < 4 {
        return 0;
    }
    let mut best_idx = 0usize;
    let mut best_val = data[0];
    for i in 1..4 {
        if data[i] > best_val {
            best_val = data[i];
            best_idx = i;
        }
    }
    // RapidOrientation labels: 0 -> 0°, 1 -> 90°, 2 -> 180°, 3 -> 270°
    // Rotate clockwise by (360 - predicted) % 360 to restore upright orientation.
    if best_idx != 0 && best_val >= 0.75 {
        match best_idx {
            1 => 270,
            2 => 180,
            3 => 90,
            _ => 0,
        }
    } else {
        0
    }
}

fn run_det_tiles(
    det: &mut Session,
    img: &image::RgbImage,
    tiles: &[(u32, u32, u32, u32)],
    limit_side_len: u32,
    box_thresh: f32,
    unclip_ratio: f32,
    single_tile_auto_relax: bool,
) -> Result<Vec<Quad>, String> {
    let (w, h) = img.dimensions();
    let mut all_quads = Vec::<Quad>::new();

    for &(tx, ty, tw, th) in tiles {
        let tile_img = if tx == 0 && ty == 0 && tw == w && th == h {
            img.clone()
        } else {
            imageops::crop_imm(img, tx, ty, tw, th).to_image()
        };
        let det_in = det_tensor(&tile_img, limit_side_len);
        let tref = TensorRef::from_array_view(det_in.tensor.view())
            .map_err(|e| format!("构造 det 输入张量失败：{e}"))?;
        let outputs = det
            .run(ort::inputs![tref])
            .map_err(|e| format!("det 推理失败：{e}"))?;
        let (shape, data) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("读取 det 输出失败：{e}"))?;
        if shape.len() != 4 {
            return Err(format!("det 输出维度异常：{shape:?}"));
        }
        let map_h = shape[2] as usize;
        let map_w = shape[3] as usize;
        let mut tile_quads = extract_det_boxes(
            data,
            map_w,
            map_h,
            tw,
            th,
            det_in.scale_x,
            det_in.scale_y,
            DEFAULT_DET_THRESH,
            box_thresh,
            unclip_ratio,
        );
        if single_tile_auto_relax && tile_quads.len() < SPARSE_DET_BOX_THRESHOLD {
            let relaxed = extract_det_boxes(
                data,
                map_w,
                map_h,
                tw,
                th,
                det_in.scale_x,
                det_in.scale_y,
                DEFAULT_DET_THRESH,
                RELAXED_BOX_THRESH,
                unclip_ratio.max(RELAXED_UNCLIP_RATIO),
            );
            if relaxed.len() > tile_quads.len() {
                tile_quads = relaxed;
            }
        }
        for mut q in tile_quads {
            for p in &mut q {
                p[0] += tx as f32;
                p[1] += ty as f32;
            }
            all_quads.push(q);
        }
    }
    Ok(nms_quads(all_quads, 0.45))
}

fn run_det_on_image(
    det: &mut Session,
    img: &image::RgbImage,
    limit_side_len: u32,
    det_params: DetParams,
) -> Result<Vec<Quad>, String> {
    let (w, h) = img.dimensions();
    let tiles = compute_tiles(w, h, 1600, 160);
    let mut quads = run_det_tiles(
        det,
        img,
        &tiles,
        limit_side_len,
        det_params.box_thresh,
        det_params.unclip_ratio,
        det_params.allow_auto_relax && tiles.len() == 1,
    )?;
    if det_params.allow_auto_relax && tiles.len() > 1 && quads.len() < SPARSE_DET_BOX_THRESHOLD {
        let relaxed = run_det_tiles(
            det,
            img,
            &tiles,
            limit_side_len,
            RELAXED_BOX_THRESH,
            det_params.unclip_ratio.max(RELAXED_UNCLIP_RATIO),
            false,
        )?;
        if relaxed.len() > quads.len() {
            quads = relaxed;
        }
    }
    Ok(quads)
}

fn run_cls_and_rec(
    rec: &mut Session,
    mut cls: Option<&mut Session>,
    dict: &[String],
    img: &image::RgbImage,
    quads: &[Quad],
) -> Result<Vec<RawTextBox>, String> {
    let mut crops: Vec<(usize, image::RgbImage)> = Vec::with_capacity(quads.len());
    for (idx, q) in quads.iter().enumerate() {
        if let Some(c) = crop_quad(img, q) {
            crops.push((idx, c));
        }
    }
    if crops.is_empty() {
        return Ok(Vec::new());
    }

    // Optional textline 180° orientation check in batches
    if let Some(cls_sess) = cls.as_deref_mut() {
        for chunk in crops.chunks_mut(REC_BATCH_SIZE) {
            let refs: Vec<&image::RgbImage> = chunk.iter().map(|(_, c)| c).collect();
            let tensor = cls_batch_tensor(&refs);
            if let Ok(tref) = TensorRef::from_array_view(tensor.view()) {
                if let Ok(outputs) = cls_sess.run(ort::inputs![tref]) {
                    if let Ok((shape, data)) = outputs[0].try_extract_tensor::<f32>() {
                        if shape.len() == 2 && shape[1] >= 2 {
                            for (i, (_, crop)) in chunk.iter_mut().enumerate() {
                                let p0 = data[i * 2];
                                let p180 = data[i * 2 + 1];
                                if p180 > p0 && p180 >= 0.90 {
                                    *crop = imageops::rotate180(crop);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Sort by aspect-scaled width so batches share tight width buckets (DirectML shader cache!)
    crops.sort_by_key(|(_, c)| {
        let (cw, ch) = c.dimensions();
        ((cw as f32 * 48.0 / ch.max(1) as f32).ceil()) as u32
    });

    let mut out = Vec::<RawTextBox>::with_capacity(crops.len());
    for chunk in crops.chunks(REC_BATCH_SIZE) {
        let max_w = chunk
            .iter()
            .map(|(_, c)| {
                let (cw, ch) = c.dimensions();
                (((cw as f32 * 48.0 / ch.max(1) as f32).ceil()) as u32).clamp(1, 2048)
            })
            .max()
            .unwrap_or(128);
        let bucket_w = rec_width_bucket(max_w);
        let refs: Vec<&image::RgbImage> = chunk.iter().map(|(_, c)| c).collect();
        let tensor = rec_batch_tensor(&refs, bucket_w);
        let tref = TensorRef::from_array_view(tensor.view())
            .map_err(|e| format!("构造 rec 输入张量失败：{e}"))?;
        let outputs = rec
            .run(ort::inputs![tref])
            .map_err(|e| format!("rec 推理失败：{e}"))?;
        let (shape, data) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("读取 rec 输出失败：{e}"))?;
        if shape.len() != 3 {
            return Err(format!("rec 输出维度异常：{shape:?}"));
        }
        let batch = shape[0] as usize;
        let steps = shape[1] as usize;
        let classes = shape[2] as usize;
        if classes < dict.len() + 1 || classes > dict.len() + 2 {
            return Err(format!(
                "PP-OCRv5 词典大小({})与模型输出类别数({})不匹配",
                dict.len(),
                classes
            ));
        }
        let decoded = decode_ctc_batch(data, batch, steps, classes, dict);
        for ((orig_idx, _), (text, score)) in chunk.iter().zip(decoded.into_iter()) {
            if !text.trim().is_empty() && score >= 0.50 {
                out.push(RawTextBox {
                    text,
                    score,
                    quad: quads[*orig_idx],
                });
            }
        }
    }
    Ok(out)
}

pub fn recognize_bytes(bytes: &[u8], opts: OcrOptions) -> Result<LocalOcrResponse, String> {
    let skip_cache = opts.skip_cache.unwrap_or(false);
    let key = cache_key(bytes, &opts);
    if !skip_cache {
        if let Some(hit) = read_cache(&key) {
            return Ok(hit);
        }
    }

    let raw_img = decode_image(bytes)?;
    let enhanced = apply_enhance(&raw_img, opts.enhance);

    let model_dir = resolve_model_dir()
        .ok_or_else(|| "未找到 PP-OCRv5 模型目录（ocr-models-v5）".to_string())?;
    let mut guard = engine_mutex()
        .lock()
        .map_err(|_| "本地 OCR 引擎锁异常".to_string())?;
    if guard.is_none() {
        *guard = Some(load_engine(&model_dir)?);
    }
    let eng = guard.as_mut().unwrap();
    eng.last_used = Instant::now();

    let auto_rotate = opts.auto_rotate.unwrap_or(true);
    let rotation = if auto_rotate {
        eng.doc_ori
            .as_mut()
            .map(|s| detect_doc_rotation(s, &enhanced))
            .unwrap_or(0)
    } else {
        0
    };
    let upright = if rotation != 0 {
        rotate_cw(&enhanced, rotation)
    } else {
        enhanced
    };

    let limit_side = opts.max_edge.unwrap_or(2400).clamp(640, 3200);
    let det_params = resolve_det_params(&opts);
    let quads = run_det_on_image(&mut eng.det, &upright, limit_side, det_params)?;
    let raw_boxes = run_cls_and_rec(
        &mut eng.rec,
        eng.cls.as_mut(),
        &eng.dict,
        &upright,
        &quads,
    )?;

    let (frames_rot, grids) = if opts.detect_frames.unwrap_or(true) {
        detect_frames_and_tables(&upright)
    } else {
        (Vec::new(), Vec::new())
    };
    let layout = build_structured_layout(
        raw_boxes,
        upright.width(),
        upright.height(),
        frames_rot,
        grids,
        rotation,
    );

    let response = LocalOcrResponse {
        version: CACHE_VERSION,
        engine: "local-rust-ppocrv5".to_string(),
        provider: eng.provider.clone(),
        cached: false,
        rotation,
        lines: layout.lines,
        regions: layout.regions,
        frames: layout.frames,
        tables: layout.tables,
    };
    eng.last_used = Instant::now();
    drop(guard);

    if !skip_cache {
        write_cache(&key, &response);
    }
    Ok(response)
}

pub fn smoke_test() -> Result<String, String> {
    let model_dir = resolve_model_dir()
        .ok_or_else(|| "未找到 PP-OCRv5 模型目录（ocr-models-v5）".to_string())?;
    let dylib = resolve_ort_dylib()
        .ok_or_else(|| format!("未找到 ONNX Runtime 动态库（{}）", ort_dylib_names()[0]))?;
    let eng = load_engine(&model_dir)?;
    Ok(format!(
        "SMOKE_TEST_OK provider={} dict_tokens={} model_dir={} dylib={}",
        eng.provider,
        eng.dict.len(),
        model_dir.display(),
        dylib.display()
    ))
}

#[tauri::command]
pub fn local_ocr_status() -> LocalOcrStatus {
    let model_dir = resolve_model_dir();
    let dylib = resolve_ort_dylib();
    let loaded = engine_mutex()
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|e| e.provider.clone()));
    let default_provider = if cfg!(target_os = "windows") {
        "directml-auto"
    } else {
        "cpu"
    };
    match (model_dir, dylib) {
        (Some(dir), Some(_)) => LocalOcrStatus {
            available: true,
            engine: "local-rust-ppocrv5".to_string(),
            provider: loaded.clone().unwrap_or_else(|| default_provider.to_string()),
            model_dir: Some(dir.to_string_lossy().to_string()),
            models_loaded: loaded.is_some(),
            error: None,
        },
        (None, _) => LocalOcrStatus {
            available: false,
            engine: "local-rust-ppocrv5".to_string(),
            provider: "none".to_string(),
            model_dir: None,
            models_loaded: false,
            error: Some("未找到 ocr-models-v5 模型目录".to_string()),
        },
        (Some(dir), None) => LocalOcrStatus {
            available: false,
            engine: "local-rust-ppocrv5".to_string(),
            provider: "none".to_string(),
            model_dir: Some(dir.to_string_lossy().to_string()),
            models_loaded: false,
            error: Some(format!("未找到 {}", ort_dylib_names()[0])),
        },
    }
}

#[tauri::command]
pub async fn local_ocr_recognize(
    image_base64: String,
    options: Option<OcrOptions>,
) -> Result<LocalOcrResponse, String> {
    let bytes = general_purpose::STANDARD
        .decode(image_base64.trim())
        .map_err(|e| format!("图片 Base64 解码失败：{e}"))?;
    let opts = options.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || recognize_bytes(&bytes, opts))
        .await
        .map_err(|e| format!("本地 OCR 线程执行失败：{e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgb, RgbImage};

    #[test]
    fn test_red_stamp_suppress_cleans_red_and_keeps_black() {
        let mut img = RgbImage::from_pixel(60, 60, Rgb([255, 255, 255]));
        // 5x5 Red stamp patch
        for y in 8..13 {
            for x in 8..13 {
                img.put_pixel(x, y, Rgb([210, 40, 40]));
            }
        }
        // 5x5 Black ink patch
        for y in 28..33 {
            for x in 28..33 {
                img.put_pixel(x, y, Rgb([20, 20, 25]));
            }
        }
        let out = apply_enhance(&img, EnhanceMode::RedStampSuppress);
        // Output is 2x upscaled because max_dim < 420
        let red_p = out.get_pixel(20, 20).0;
        let blk_p = out.get_pixel(60, 60).0;
        assert!(red_p[0] > 180 && red_p[1] > 180 && red_p[2] > 180, "red pixel should become bright neutral: {red_p:?}");
        assert!(blk_p[0] < 40 && blk_p[1] < 40 && blk_p[2] < 40, "black ink should stay dark: {blk_p:?}");
    }

    #[test]
    fn test_dbnet_extract_and_unclip() {
        let w = 64usize;
        let h = 32usize;
        let mut prob = vec![0.0f32; w * h];
        for y in 10..20 {
            for x in 12..50 {
                prob[y * w + x] = 0.92;
            }
        }
        let boxes = extract_det_boxes(&prob, w, h, 128, 64, 2.0, 2.0, 0.30, 0.60, 1.6);
        assert_eq!(boxes.len(), 1);
        let q = boxes[0];
        assert!(q[1][0] - q[0][0] > 76.0, "unclip should expand box width");
        assert!(q[3][1] - q[0][1] > 20.0, "unclip should expand box height");
    }

    #[test]
    fn test_ctc_decode_ppocrv5() {
        let dict = vec!["送".into(), "货".into(), "单".into(), "1".into(), "2".into()];
        let classes = dict.len() + 2; // blank=0, dict=1..5, space=6
        let steps = 7;
        let mut logits = vec![0.0f32; steps * classes];
        let seq = [1usize, 1, 0, 2, 3, 6, 4]; // "送货单 1"
        for (t, &k) in seq.iter().enumerate() {
            logits[t * classes + k] = 0.95;
        }
        let res = decode_ctc_batch(&logits, 1, steps, classes, &dict);
        assert_eq!(res.len(), 1);
        assert_eq!(res[0].0, "送货单 1");
        assert!(res[0].1 > 0.94);
    }

    #[test]
    fn test_table_and_frame_detection_and_column_preservation() {
        let mut img = RgbImage::from_pixel(400, 300, Rgb([255, 255, 255]));
        // Draw a 2x2 table grid from x=40..360, y=60..240
        for x in 40..=360 {
            for &y in &[60u32, 150, 240] {
                for dy in 0..2 {
                    img.put_pixel(x, y + dy, Rgb([20, 20, 20]));
                }
            }
        }
        for y in 60..=240 {
            for &x in &[40u32, 200, 360] {
                for dx in 0..2 {
                    img.put_pixel(x + dx, y, Rgb([20, 20, 20]));
                }
            }
        }
        let (frames, grids) = detect_frames_and_tables(&img);
        assert!(!frames.is_empty(), "should detect table frame");
        assert_eq!(grids.len(), 1, "should detect 1 table grid");
        assert_eq!(grids[0].row_ys.len(), 3);
        assert_eq!(grids[0].col_xs.len(), 3);

        let raw_boxes = vec![
            RawTextBox {
                text: "品名".into(),
                score: 0.98,
                quad: [[60.0, 90.0], [140.0, 90.0], [140.0, 120.0], [60.0, 120.0]],
            },
            RawTextBox {
                text: "金额".into(),
                score: 0.97,
                quad: [[220.0, 90.0], [300.0, 90.0], [300.0, 120.0], [220.0, 120.0]],
            },
            RawTextBox {
                text: "电缆".into(),
                score: 0.72, // low confidence!
                quad: [[60.0, 180.0], [140.0, 180.0], [140.0, 210.0], [60.0, 210.0]],
            },
            RawTextBox {
                text: "850.00".into(),
                score: 0.96,
                quad: [[220.0, 180.0], [300.0, 180.0], [300.0, 210.0], [220.0, 210.0]],
            },
        ];
        let out = build_structured_layout(raw_boxes, 400, 300, frames, grids, 0);
        assert_eq!(out.tables.len(), 1);
        assert_eq!(out.tables[0].rows[0], vec!["品名", "金额"]);
        assert_eq!(out.tables[0].rows[1], vec!["电缆", "850.00"]);
        assert_eq!(out.regions.len(), 4);
        assert!(out.regions.iter().any(|r| r.text == "电缆" && r.low_confidence));
    }

    #[test]
    fn test_real_onnx_smoke_if_models_present() {
        let Some(_dir) = resolve_model_dir() else {
            return;
        };
        let Some(_dll) = resolve_ort_dylib() else {
            return;
        };
        // Encode a tiny white PNG and verify engine initializes & executes cleanly on DirectML/CPU
        let img = RgbImage::from_pixel(320, 120, Rgb([255, 255, 255]));
        let mut buf = std::io::Cursor::new(Vec::new());
        img.write_to(&mut buf, image::ImageFormat::Png).unwrap();
        let resp = recognize_bytes(
            buf.get_ref(),
            OcrOptions {
                skip_cache: Some(true),
                ..Default::default()
            },
        )
        .expect("PP-OCRv5 Rust engine should run cleanly");
        assert_eq!(resp.engine, "local-rust-ppocrv5");
        assert!(resp.provider == "directml" || resp.provider == "cpu");
    }

    fn build_tilted_line_prob_map(
        w: usize,
        h: usize,
        x_start: f32,
        x_end: f32,
        y_center: f32,
        half_thickness: f32,
        angle_deg: f32,
        value: f32,
    ) -> (Vec<f32>, f32) {
        let mut prob = vec![0.0f32; w * h];
        let rad = angle_deg.to_radians();
        let cos_a = rad.cos();
        let sin_a = rad.sin();
        let cx = 0.5 * (x_start + x_end);
        let half_len = 0.5 * (x_end - x_start);
        let mut min_x = w;
        let mut max_x = 0usize;
        let mut min_y = h;
        let mut max_y = 0usize;
        let mut found = false;
        for y in 0..h {
            for x in 0..w {
                let dx = x as f32 - cx;
                let dy = y as f32 - y_center;
                let u = dx * cos_a + dy * sin_a;
                let v = -dx * sin_a + dy * cos_a;
                if u.abs() <= half_len && v.abs() <= half_thickness {
                    prob[y * w + x] = value;
                    min_x = min_x.min(x);
                    max_x = max_x.max(x);
                    min_y = min_y.min(y);
                    max_y = max_y.max(y);
                    found = true;
                }
            }
        }
        let aabb_mean = if found {
            let mut sum = 0.0f32;
            let mut area = 0usize;
            for py in min_y..=max_y {
                for px in min_x..=max_x {
                    sum += prob[py * w + px];
                    area += 1;
                }
            }
            sum / area as f32
        } else {
            0.0
        };
        (prob, aabb_mean)
    }

    #[test]
    fn test_dbnet_tilted_line_not_dropped_and_noise_filtered() {
        let w = 220usize;
        let h = 60usize;
        let (mut prob, aabb_mean) =
            build_tilted_line_prob_map(w, h, 20.0, 196.0, 30.0, 3.0, 4.0, 0.85);
        assert!(
            aabb_mean < 0.60,
            "tilted line AABB mean should fall below 0.60 (proving old bug): {aabb_mean}"
        );
        // Add a low-score noise patch (0.42) that exceeds thresh=0.30 but stays below box_thresh=0.60.
        for y in 4..16 {
            for x in 180..204 {
                prob[y * w + x] = 0.42;
            }
        }
        let boxes = extract_det_boxes(&prob, w, h, 440, 120, 2.0, 2.0, 0.30, 0.60, 1.6);
        assert_eq!(
            boxes.len(),
            1,
            "4-deg tilted line should be detected and low-score noise filtered"
        );

        // Pure noise probability map must produce zero boxes.
        let mut noise = vec![0.0f32; w * h];
        for y in 18..30 {
            for x in 40..64 {
                noise[y * w + x] = 0.42;
            }
        }
        let noise_boxes = extract_det_boxes(&noise, w, h, 440, 120, 2.0, 2.0, 0.30, 0.60, 1.6);
        assert!(noise_boxes.is_empty(), "pure noise region should be filtered");
    }

    #[test]
    fn test_resolve_det_params_and_faint_text_recovery() {
        let default_params = resolve_det_params(&OcrOptions::default());
        assert_eq!(default_params.box_thresh, 0.60);
        assert_eq!(default_params.unclip_ratio, 1.6);
        assert!(default_params.allow_auto_relax);

        for mode in [EnhanceMode::RedStampSuppress, EnhanceMode::ContrastUpscale] {
            let enhanced = resolve_det_params(&OcrOptions {
                enhance: mode,
                ..Default::default()
            });
            assert_eq!(enhanced.box_thresh, 0.45);
            assert_eq!(enhanced.unclip_ratio, 1.8);
            assert!(!enhanced.allow_auto_relax);
        }

        let explicit = resolve_det_params(&OcrOptions {
            enhance: EnhanceMode::RedStampSuppress,
            box_thresh: Some(0.55),
            unclip_ratio: Some(2.0),
            ..Default::default()
        });
        assert_eq!(explicit.box_thresh, 0.55);
        assert_eq!(explicit.unclip_ratio, 2.0);
        assert!(!explicit.allow_auto_relax);

        // Faint text row (0.52) is dropped at default 0.60 and recovered at relaxed 0.45 / 1.8.
        let w = 100usize;
        let h = 40usize;
        let mut prob = vec![0.0f32; w * h];
        for y in 14..24 {
            for x in 15..85 {
                prob[y * w + x] = 0.52;
            }
        }
        assert!(extract_det_boxes(&prob, w, h, 200, 80, 2.0, 2.0, 0.30, 0.60, 1.6).is_empty());
        let recovered = extract_det_boxes(&prob, w, h, 200, 80, 2.0, 2.0, 0.30, 0.45, 1.8);
        assert_eq!(recovered.len(), 1);
        let q = recovered[0];
        let recovered_w = q[1][0] - q[0][0];
        let tight = extract_det_boxes(&prob, w, h, 200, 80, 2.0, 2.0, 0.30, 0.45, 1.6);
        assert_eq!(tight.len(), 1);
        assert!(
            recovered_w > tight[0][1][0] - tight[0][0][0],
            "unclip_ratio=1.8 should expand wider than 1.6"
        );
    }

    #[test]
    fn test_pick_rec_model_priority_and_env_override() {
        let dir = std::env::temp_dir().join(format!(
            "shd-rec-priority-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let server_fp16 = dir.join("ch_PP-OCRv5_rec_server_fp16.onnx");
        let mobile_fp16 = dir.join("ch_PP-OCRv5_rec_mobile_fp16.onnx");
        fs::write(&server_fp16, b"server").unwrap();
        fs::write(&mobile_fp16, b"mobile").unwrap();

        assert_eq!(pick_rec_model_in_dir(&dir, None), Some(server_fp16.clone()));
        assert_eq!(
            pick_rec_model_in_dir(&dir, Some("auto")),
            Some(server_fp16.clone())
        );
        assert_eq!(
            pick_rec_model_in_dir(&dir, Some("mobile")),
            Some(mobile_fp16.clone())
        );

        fs::remove_file(&server_fp16).unwrap();
        assert_eq!(pick_rec_model_in_dir(&dir, None), Some(mobile_fp16));
        let _ = fs::remove_dir_all(&dir);
    }
}
