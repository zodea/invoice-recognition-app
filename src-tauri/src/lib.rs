use base64::{engine::general_purpose, Engine as _};
use std::fs;
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};
mod local_data;
mod file_intake;
mod local_ocr;

fn clean_path_part(value: &str, fallback: &str) -> String {
    let cleaned = value
        .chars()
        .filter_map(|c| match c {
            '\0'..='\u{1f}' => None,
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => Some('＿'),
            _ => Some(c),
        })
        .collect::<String>()
        .trim()
        .trim_matches('.')
        .to_string();

    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        fallback.to_string()
    } else {
        cleaned
    }
}

fn unique_path(dir: &Path, file_name: &str) -> PathBuf {
    let preferred = dir.join(file_name);
    if fs::symlink_metadata(&preferred).is_err() {
        return preferred;
    }

    let path = Path::new(file_name);
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("文件");
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("");
    for i in 2.. {
        let name = if ext.is_empty() {
            format!("{stem}({i})")
        } else {
            format!("{stem}({i}).{ext}")
        };
        let candidate = dir.join(name);
        if fs::symlink_metadata(&candidate).is_err() {
            return candidate;
        }
    }

    preferred
}

#[tauri::command]
async fn pick_export_dir() -> Result<Option<String>, String> {
    Ok(rfd::AsyncFileDialog::new()
        .set_title("选择发票整理导出目录")
        .pick_folder()
        .await
        .map(|p| p.path().to_string_lossy().to_string()))
}

#[tauri::command]
fn write_export_file(
    root: String,
    parts: Vec<String>,
    file_name: String,
    data_base64: String,
) -> Result<String, String> {
    let root = PathBuf::from(root);
    let mut dir = root.clone();
    for part in parts {
        dir.push(clean_path_part(&part, "未识别购买方"));
    }
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let file_name = clean_path_part(&file_name, "未命名文件");
    let path = unique_path(&dir, &file_name);
    let bytes = general_purpose::STANDARD
        .decode(data_base64)
        .map_err(|e| e.to_string())?;
    fs::write(&path, bytes).map_err(|e| e.to_string())?;

    path.strip_prefix(root)
        .unwrap_or(&path)
        .to_str()
        .map(|s| s.to_string())
        .ok_or_else(|| "导出路径不是有效 UTF-8".to_string())
}

const ARCHIVE_MISSING: &str = "找不到原归档文件且未提供新文件内容";

// Windows 的目录联接也可能把访问重定向到所选目录之外。
fn archive_metadata(path: &Path) -> Result<Option<fs::Metadata>, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            #[cfg(windows)]
            let linked = std::os::windows::fs::MetadataExt::file_attributes(&meta) & 0x400 != 0;
            #[cfg(not(windows))]
            let linked = meta.file_type().is_symlink();
            if linked { return Err("归档路径不能经过链接或目录联接".into()); }
            Ok(Some(meta))
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn archive_component(part: &str) -> Result<(), String> {
    let name = part.split('.').next().unwrap_or("").trim_end().to_ascii_uppercase();
    let device = matches!(name.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$")
        || ["COM", "LPT"].iter().any(|p| name.strip_prefix(p).is_some_and(|n|
            n.len() == 1 && n.as_bytes()[0].is_ascii_digit() || matches!(n, "¹" | "²" | "³")));
    let mut components = Path::new(part).components();
    if !matches!(components.next(), Some(Component::Normal(_))) || components.next().is_some()
        || part.ends_with(['.', ' ']) || part.contains(['\\', '/', ':', '<', '>', '"', '|', '?', '*'])
        || part.chars().any(char::is_control) || device {
        return Err("归档路径含无效目录或文件名".into());
    }
    Ok(())
}

fn archive_old_file(root: &Path, relative: &str) -> Result<Option<PathBuf>, String> {
    let mut path = root.to_path_buf();
    let mut meta = None;
    for part in relative.split(['/', '\\']) {
        archive_component(part)?;
        path.push(part);
        meta = archive_metadata(&path)?;
    }
    match meta {
        Some(meta) if meta.is_file() => Ok(Some(path)),
        Some(_) => Err("原归档路径不是文件".into()),
        None => Ok(None),
    }
}

#[tauri::command]
fn sync_archive_file(
    root: String, parts: Vec<String>, file_name: String,
    old_relative_path: Option<String>, data_base64: Option<String>,
) -> Result<String, String> {
    if root.trim().is_empty() { return Err("请选择归档目录".into()); }
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let root = fs::canonicalize(root).map_err(|e| e.to_string())?;
    let old = match old_relative_path.as_deref().filter(|s| !s.is_empty()) {
        Some(s) => archive_old_file(&root, s)?,
        None => None,
    };
    if old.is_none() && data_base64.is_none() { return Err(ARCHIVE_MISSING.into()); }
    let mut dir = root.clone();
    for part in parts {
        let clean = clean_path_part(&part, "未识别");
        archive_component(&clean)?;
        dir.push(clean);
        if archive_metadata(&dir)?.is_none() {
            fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            archive_metadata(&dir)?;
        }
    }
    let name = clean_path_part(&file_name, "发票");
    archive_component(&name)?;
    let relative = |p: &Path| p.strip_prefix(&root).map_err(|e| e.to_string())
        .map(|r| r.to_string_lossy().replace('\\', "/"));
    let desired = dir.join(&name);
    if let Some(path) = &old {
        if path == &desired || (cfg!(windows) && path.to_string_lossy().to_lowercase() == desired.to_string_lossy().to_lowercase()) {
            return relative(path);
        }
    }
    let bytes = if old.is_none() {
        Some(general_purpose::STANDARD.decode(data_base64.unwrap_or_default()).map_err(|e| e.to_string())?)
    } else { None };
    // 独占创建目标，避免并发归档或重名时覆盖已有文件。
    let (target, mut output) = loop {
        let path = unique_path(&dir, &name);
        match fs::OpenOptions::new().create_new(true).write(true).open(&path) {
            Ok(file) => break (path, file),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        }
    };
    let result = if let Some(source) = old {
        drop(output);
        match fs::rename(&source, &target) {
            Err(e) if e.kind() == io::ErrorKind::CrossesDevices =>
                fs::copy(&source, &target).and_then(|_| fs::remove_file(source)),
            result => result,
        }
    } else {
        let written = output.write_all(&bytes.unwrap_or_default()).and_then(|_| output.sync_all());
        drop(output);
        written
    };
    if let Err(e) = result {
        let _ = fs::remove_file(&target);
        return Err(e.to_string());
    }
    relative(&target)
}

#[cfg(test)]
mod archive_tests {
    use super::*;

    #[test]
    fn validates_every_old_path_component() {
        for path in ["../a.pdf", "a/../../b", "/a", r"C:\a", r"\\server\share\a", "a/.. /b", "a/NUL.pdf", "a/file:stream"] {
            assert!(archive_old_file(Path::new("."), path).is_err(), "{path}");
        }
    }

    #[test]
    fn writes_moves_and_preserves_existing_content() {
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("invoice-archive-{}-{stamp}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let sync = |part: &str, old: Option<String>, data: Option<&str>| sync_archive_file(
            root.to_string_lossy().into_owned(), vec![part.into()], "发票.pdf".into(), old, data.map(str::to_owned));
        let first = sync("东区", None, Some("YQ==")).unwrap();
        let other = sync("西区", None, Some("Yg==")).unwrap();
        let moved = sync("西区", Some(first.clone()), None).unwrap();
        assert_eq!(moved, "西区/发票(2).pdf");
        assert!(!root.join(first).exists());
        assert_eq!(fs::read(root.join(other)).unwrap(), b"b");
        assert_eq!(fs::read(root.join(&moved)).unwrap(), b"a");
        assert_eq!(sync_archive_file(root.to_string_lossy().into_owned(), vec!["西区".into()], "发票(2).pdf".into(),
            Some(moved.clone()), None).unwrap(), moved);
        assert_eq!(sync("东区", Some("丢失.pdf".into()), None).unwrap_err(), ARCHIVE_MISSING);
        fs::remove_dir_all(root).unwrap();
    }
}

/// —— PaddleOCR 官方异步 API（云识别）代理 ——
/// 该 API 不带 CORS 头，WebView 里直接 fetch 会被拦，故在 Rust 侧发请求。
/// 仅允许官方域名，避免被当成通用代理滥用。
fn vl_check_url(url: &str) -> Result<(), String> {
    if url.starts_with("https://paddleocr.aistudio-app.com/")
        || url.starts_with("https://aistudio.baidu.com/")
        || url.contains(".bcebos.com/")
        || url.contains(".aistudio-hub.baidu.com/")
    {
        Ok(())
    } else {
        Err("仅允许访问 PaddleOCR 官方服务地址".to_string())
    }
}

#[tauri::command]
async fn vl_submit_file(
    base_url: String,
    token: String,
    model: String,
    optional_payload: String,
    file_name: String,
    file_base64: String,
) -> Result<String, String> {
    let url = format!("{}/api/v2/ocr/jobs", base_url.trim_end_matches('/'));
    vl_check_url(&url)?;
    let bytes = general_purpose::STANDARD
        .decode(file_base64)
        .map_err(|e| e.to_string())?;
    let part = reqwest::multipart::Part::bytes(bytes).file_name(file_name);
    let form = reqwest::multipart::Form::new()
        .text("model", model)
        .text("optionalPayload", optional_payload)
        .part("file", part);
    let client = reqwest::Client::new();
    let resp = client
        .post(&url)
        .header("Authorization", format!("bearer {token}"))
        .multipart(form)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(format!(
            "提交失败 {status}：{}",
            &text[..text.len().min(200)]
        ));
    }
    Ok(text)
}

#[tauri::command]
async fn vl_get_json(url: String, token: String) -> Result<String, String> {
    vl_check_url(&url)?;
    let client = reqwest::Client::new();
    let resp = client
        .get(&url)
        .header("Authorization", format!("bearer {token}"))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(format!(
            "查询失败 {status}：{}",
            &text[..text.len().min(200)]
        ));
    }
    Ok(text)
}

#[tauri::command]
async fn vl_get_text(url: String) -> Result<String, String> {
    vl_check_url(&url)?;
    let resp = reqwest::get(&url).await.map_err(|e| e.to_string())?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(format!("下载结果失败 {status}"));
    }
    Ok(text)
}

/// 用系统默认浏览器打开外部链接（仅允许 http/https，防止被喂本地路径或其它协议）。
#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("仅允许打开 http/https 链接".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &url])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let opener = if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        };
        std::process::Command::new(opener)
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if std::env::var_os("SONGHUODAN_SMOKE_TEST").is_some() {
        match local_ocr::smoke_test() {
            Ok(msg) => {
                println!("{msg}");
                return;
            }
            Err(err) => {
                eprintln!("SMOKE_TEST_FAILED: {err}");
                std::process::exit(1);
            }
        }
    }

    // Start opening local data on a background thread before WebView2 initializes
    // so disk I/O + manifest validation overlap with browser startup instead of
    // blocking the main STA thread inside Builder::setup().
    let local_data = local_data::start_opening();
    tauri::Builder::default()
        .manage(local_data)
        .invoke_handler(tauri::generate_handler![
            local_data::local_data_init,
            local_data::local_data_migrate_record,
            local_data::local_data_finish_migration,
            local_data::local_data_save_values,
            local_data::local_data_get_attachment,
            local_data::local_data_list_attachments,
            local_data::local_data_put_attachment,
            local_data::local_data_put_attachments_batch,
            local_data::local_data_delete_attachments,
            local_data::local_data_backup,
            local_data::local_data_prepare_restore,
            local_data::local_data_restore,
            local_data::local_data_cancel_restore,
            local_data::local_data_recover,
            local_data::local_data_open_folder,
            file_intake::pick_intake_folder,
            file_intake::read_intake_file,
            file_intake::release_intake_folder,
            pick_export_dir,
            write_export_file,
            sync_archive_file,
            open_external,
            vl_submit_file,
            vl_get_json,
            vl_get_text,
            local_ocr::local_ocr_status,
            local_ocr::local_ocr_recognize
        ])
        .manage(file_intake::Intake::default())
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
