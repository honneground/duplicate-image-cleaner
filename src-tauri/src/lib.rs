mod cleaner;
mod installer;
mod pixels;
mod scanner;
mod updater;

pub use installer::maybe_handle_uninstall_flag;

use cleaner::{execute_cleanup, verify_cleanup_targets, CleanProgress, CleanupAction, VerifiedCleanupTargets};
use pixels::{decode_image, is_supported_extension};
use scanner::{scan_folders, RootFolder, ScanOptions, ScanProgress, ScanReport, ScanSession};
use serde::Serialize;
use std::{
    collections::HashSet,
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst},
        Mutex,
    },
};

#[derive(Serialize)]
struct ProgressSnapshot {
    phase: String,
    done: usize,
    total: usize,
}

#[derive(Serialize)]
struct PlatformInfo {
    version: &'static str,
    os: &'static str,
    arch: &'static str,
    install_kind: &'static str,
    is_mobile: bool,
    supports_trash: bool,
    supports_folder_move: bool,
    supports_prune_empty: bool,
    supports_open_folder: bool,
    supports_native_picker: bool,
    can_self_install: bool,
    suggested_folders: Vec<String>,
}

#[derive(Serialize)]
struct DirEntryInfo {
    name: String,
    path: String,
}

#[derive(Serialize)]
struct DirectoryListing {
    current: String,
    parent: Option<String>,
    entries: Vec<DirEntryInfo>,
    image_count: usize,
}

static SESSION: Mutex<Option<ScanSession>> = Mutex::new(None);
static CANCEL: AtomicBool = AtomicBool::new(false);
static DONE: AtomicUsize = AtomicUsize::new(0);
static TOTAL: AtomicUsize = AtomicUsize::new(0);
static NEXT_ID: AtomicUsize = AtomicUsize::new(1);
static PHASE: Mutex<String> = Mutex::new(String::new());

fn set_phase(label: &str) {
    if let Ok(mut p) = PHASE.lock() {
        *p = label.to_string();
    }
}

#[tauri::command]
fn get_platform_info() -> PlatformInfo {
    let os = std::env::consts::OS;
    let is_mobile = cfg!(any(target_os = "android", target_os = "ios"));

    #[cfg(target_os = "android")]
    let suggested_folders = [
        "/storage/emulated/0/DCIM",
        "/storage/emulated/0/Pictures",
        "/storage/emulated/0/Download",
        "/storage/emulated/0",
    ]
    .into_iter()
    .filter(|p| std::path::Path::new(p).is_dir())
    .map(|p| p.to_string())
    .collect();

    #[cfg(not(target_os = "android"))]
    let suggested_folders = Vec::new();

    PlatformInfo {
        version: env!("CARGO_PKG_VERSION"),
        os,
        arch: updater::current_arch(),
        install_kind: updater::detect_install_kind(),
        is_mobile,
        supports_trash: cfg!(not(target_os = "ios")),
        supports_folder_move: cfg!(not(target_os = "ios")),
        supports_prune_empty: cfg!(not(target_os = "ios")),
        supports_open_folder: cfg!(not(target_os = "ios")),
        supports_native_picker: !is_mobile,
        can_self_install: installer::can_self_install(),
        suggested_folders,
    }
}

#[tauri::command]
fn list_subdirectories(path: String) -> Result<DirectoryListing, String> {
    let target = PathBuf::from(&path);
    if !target.is_dir() {
        return Err(format!("Folder unavailable: {path}"));
    }
    let current = scanner::strip_verbatim_prefix(&target);
    let parent = target
        .parent()
        .map(scanner::strip_verbatim_prefix)
        .filter(|p| p != &current);

    let mut entries = Vec::new();
    let mut image_count = 0usize;
    let reader = fs::read_dir(&target).map_err(|e| format!("Cannot read folder: {e}"))?;
    for item in reader.flatten() {
        let Ok(file_type) = item.file_type() else {
            continue;
        };
        if file_type.is_file() {
            if is_supported_extension(&item.path()) {
                image_count += 1;
            }
            continue;
        }
        if !file_type.is_dir() {
            continue;
        }
        let name = item.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        entries.push(DirEntryInfo {
            name,
            path: scanner::strip_verbatim_prefix(&item.path()),
        });
    }
    entries.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));

    Ok(DirectoryListing {
        current,
        parent,
        entries,
        image_count,
    })
}

fn parse_hex_rgb(hex: &str) -> Option<(u8, u8, u8)> {
    let stripped = hex.trim().strip_prefix('#').unwrap_or(hex.trim());
    if stripped.len() != 6 || !stripped.is_ascii() {
        return None;
    }
    let r = u8::from_str_radix(&stripped[0..2], 16).ok()?;
    let g = u8::from_str_radix(&stripped[2..4], 16).ok()?;
    let b = u8::from_str_radix(&stripped[4..6], 16).ok()?;
    Some((r, g, b))
}

#[cfg(any(target_os = "windows", test))]
fn rgb_to_colorref(rgb: (u8, u8, u8)) -> u32 {
    ((rgb.2 as u32) << 16) | ((rgb.1 as u32) << 8) | (rgb.0 as u32)
}

#[cfg(target_os = "windows")]
fn apply_windows_titlebar_colors(
    window: &tauri::WebviewWindow,
    caption_rgb: Option<(u8, u8, u8)>,
    text_rgb: Option<(u8, u8, u8)>,
) {
    use std::ffi::c_void;

    const DWMWA_CAPTION_COLOR: u32 = 35;
    const DWMWA_TEXT_COLOR: u32 = 36;

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: *mut c_void,
            dw_attribute: u32,
            pv_attribute: *const c_void,
            cb_attribute: u32,
        ) -> i32;
    }

    if let Ok(hwnd) = window.hwnd() {
        let raw_hwnd = hwnd.0 as *mut c_void;
        if let Some(rgb) = caption_rgb {
            let colorref = rgb_to_colorref(rgb);
            unsafe {
                let _ = DwmSetWindowAttribute(
                    raw_hwnd,
                    DWMWA_CAPTION_COLOR,
                    &colorref as *const u32 as *const c_void,
                    std::mem::size_of::<u32>() as u32,
                );
            }
        }
        if let Some(rgb) = text_rgb {
            let colorref = rgb_to_colorref(rgb);
            unsafe {
                let _ = DwmSetWindowAttribute(
                    raw_hwnd,
                    DWMWA_TEXT_COLOR,
                    &colorref as *const u32 as *const c_void,
                    std::mem::size_of::<u32>() as u32,
                );
            }
        }
    }
}

#[cfg(any(not(any(target_os = "android", target_os = "ios")), test))]
#[derive(Debug, PartialEq, Eq)]
struct CachedWindowTheme {
    mode: String,
    caption: Option<String>,
    text: Option<String>,
}

#[cfg(any(not(any(target_os = "android", target_os = "ios")), test))]
fn format_cached_theme(mode: &str, caption: Option<&str>, text: Option<&str>) -> String {
    let mut out = format!("mode={mode}\n");
    if let Some(c) = caption {
        out.push_str(&format!("caption={c}\n"));
    }
    if let Some(t) = text {
        out.push_str(&format!("text={t}\n"));
    }
    out
}

#[cfg(any(not(any(target_os = "android", target_os = "ios")), test))]
fn parse_cached_theme(content: &str) -> CachedWindowTheme {
    let mut mode = "system".to_string();
    let mut caption = None;
    let mut text = None;
    for line in content.lines() {
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let v = v.trim();
        if v.is_empty() {
            continue;
        }
        match k.trim() {
            "mode" => mode = v.to_string(),
            "caption" => caption = Some(v.to_string()),
            "text" => text = Some(v.to_string()),
            _ => {}
        }
    }
    CachedWindowTheme { mode, caption, text }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn cached_theme_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    use tauri::Manager;
    app.path().app_config_dir().ok().map(|d| d.join("theme.ini"))
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn load_cached_window_theme(app: &tauri::AppHandle) -> Option<CachedWindowTheme> {
    let path = cached_theme_path(app)?;
    let content = fs::read_to_string(path).ok()?;
    Some(parse_cached_theme(&content))
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn save_cached_window_theme(
    app: &tauri::AppHandle,
    mode: &str,
    caption: Option<&str>,
    text: Option<&str>,
) {
    if let Some(path) = cached_theme_path(app) {
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let _ = fs::write(path, format_cached_theme(mode, caption, text));
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn apply_window_theme_inner(
    window: &tauri::WebviewWindow,
    mode: &str,
    caption_color: Option<&str>,
    text_color: Option<&str>,
) -> Result<(), String> {
    let theme = match mode {
        "dark" => Some(tauri::Theme::Dark),
        "light" => Some(tauri::Theme::Light),
        _ => None,
    };
    window
        .set_theme(theme)
        .map_err(|e| format!("Could not update window theme: {e}"))?;

    let caption_rgb = caption_color.and_then(parse_hex_rgb);
    let text_rgb = text_color.and_then(parse_hex_rgb);
    if let Some((r, g, b)) = caption_rgb {
        let _ = window.set_background_color(Some(tauri::window::Color(r, g, b, 255)));
    }
    #[cfg(target_os = "windows")]
    apply_windows_titlebar_colors(window, caption_rgb, text_rgb);
    Ok(())
}

#[tauri::command]
fn set_window_theme(
    #[allow(unused_variables)] app: tauri::AppHandle,
    #[allow(unused_variables)] window: tauri::WebviewWindow,
    #[allow(unused_variables)] mode: String,
    #[allow(unused_variables)] caption_color: Option<String>,
    #[allow(unused_variables)] text_color: Option<String>,
) -> Result<(), String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        apply_window_theme_inner(
            &window,
            mode.as_str(),
            caption_color.as_deref(),
            text_color.as_deref(),
        )?;
        save_cached_window_theme(
            &app,
            mode.as_str(),
            caption_color.as_deref(),
            text_color.as_deref(),
        );
    }
    Ok(())
}

#[tauri::command]
fn reveal_main_window(#[allow(unused_variables)] window: tauri::WebviewWindow) {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        if !window.is_visible().unwrap_or(true) {
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
}

#[cfg(test)]
mod theme_tests {
    use super::{format_cached_theme, parse_cached_theme, parse_hex_rgb, rgb_to_colorref, CachedWindowTheme};

    #[test]
    fn parses_hex_and_converts_to_win32_colorref() {
        assert_eq!(parse_hex_rgb("#F7F2FA"), Some((0xF7, 0xF2, 0xFA)));
        assert_eq!(parse_hex_rgb("141218"), Some((0x14, 0x12, 0x18)));
        assert_eq!(parse_hex_rgb("#12345"), None);
        assert_eq!(parse_hex_rgb("nothex"), None);
        assert_eq!(rgb_to_colorref((0xF7, 0xF2, 0xFA)), 0x00FAF2F7);
    }

    #[test]
    fn cached_theme_roundtrips() {
        let serialized = format_cached_theme("dark", Some("#141218"), Some("#E6E0E9"));
        assert_eq!(
            parse_cached_theme(&serialized),
            CachedWindowTheme {
                mode: "dark".to_string(),
                caption: Some("#141218".to_string()),
                text: Some("#E6E0E9".to_string()),
            }
        );
        let minimal = format_cached_theme("system", None, None);
        assert_eq!(
            parse_cached_theme(&minimal),
            CachedWindowTheme {
                mode: "system".to_string(),
                caption: None,
                text: None,
            }
        );
    }
}

#[tauri::command]
fn install_self() -> Result<String, String> {
    installer::install_self()
}

#[tauri::command]
fn get_update_progress() -> updater::UpdateProgress {
    updater::get_update_progress()
}

#[tauri::command]
async fn start_desktop_update(
    #[allow(unused_variables)] app: tauri::AppHandle,
    #[allow(unused_variables)] tag: String,
) -> Result<updater::UpdateInstallResult, String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        tauri::async_runtime::spawn_blocking(move || {
            updater::download_and_apply_desktop_update(app, tag)
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        Err("Desktop updater is not available on mobile".to_string())
    }
}

#[tauri::command]
fn verify_downloaded_update(
    file_path: String,
    sums_text: String,
    sig_b64: String,
    asset_name: String,
) -> Result<(), String> {
    updater::verify_downloaded_file(
        std::path::Path::new(&file_path),
        sums_text.as_bytes(),
        &sig_b64,
        &asset_name,
    )
}

#[tauri::command]
fn get_progress() -> ProgressSnapshot {
    let phase = PHASE.lock().map(|p| p.clone()).unwrap_or_default();
    ProgressSnapshot {
        phase,
        done: DONE.load(SeqCst),
        total: TOTAL.load(SeqCst),
    }
}

#[tauri::command]
fn cancel_operation() {
    CANCEL.store(true, SeqCst);
}

#[tauri::command]
fn open_external_url(#[allow(unused_variables)] url: String) -> Result<(), String> {
    const ALLOWED_PREFIX: &str = "https://github.com/honneground/duplicate-image-cleaner";
    if !url.starts_with(ALLOWED_PREFIX) {
        return Err("Unsupported URL".to_string());
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        open::that(&url).map_err(|e| format!("Could not open URL: {e}"))
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        Err("Opening external URLs is handled by the mobile bridge".to_string())
    }
}

#[tauri::command]
fn open_containing_folder(#[allow(unused_variables)] path: String) -> Result<(), String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let cleaned = scanner::strip_verbatim_prefix(&PathBuf::from(&path));
        let p = PathBuf::from(cleaned);
        let target = if p.is_dir() {
            p
        } else {
            p.parent()
                .ok_or_else(|| "Folder unavailable".to_string())?
                .to_path_buf()
        };
        open::that(&target).map_err(|e| format!("Could not open folder: {e}"))
    }
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        Err("Opening folders externally is not supported on mobile".to_string())
    }
}

#[tauri::command]
async fn get_thumbnail(id: usize) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = {
            let guard = SESSION
                .try_lock()
                .map_err(|_| "Operation in progress".to_string())?;
            guard
                .as_ref()
                .and_then(|s| {
                    s.report
                        .groups
                        .iter()
                        .flatten()
                        .find(|p| p.id == id)
                        .map(|p| p.path.clone())
                })
                .ok_or_else(|| "Unknown image".to_string())?
        };
        decode_image(&path)
            .and_then(|img| img.first_frame_square_thumbnail(160))
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_preview(id: usize) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = {
            let guard = SESSION
                .try_lock()
                .map_err(|_| "Operation in progress".to_string())?;
            guard
                .as_ref()
                .and_then(|s| {
                    s.report
                        .groups
                        .iter()
                        .flatten()
                        .find(|p| p.id == id)
                        .map(|p| p.path.clone())
                })
                .ok_or_else(|| "Unknown image".to_string())?
        };
        decode_image(&path)
            .and_then(|img| img.first_frame_thumbnail(1024, 1024))
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn start_scan(
    roots: Vec<RootFolder>,
    options: Option<ScanOptions>,
) -> Result<ScanReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = SESSION
            .try_lock()
            .map_err(|_| "Operation in progress".to_string())?;
        *guard = None;
        CANCEL.store(false, SeqCst);
        DONE.store(0, SeqCst);
        TOTAL.store(0, SeqCst);
        set_phase("Finding images");

        let progress = ScanProgress {
            cancel: &CANCEL,
            done: &DONE,
            total: &TOTAL,
            phase: &PHASE,
            next_id: &NEXT_ID,
        };
        let opts = options.unwrap_or_default();
        let session = scan_folders(roots, &opts, &progress).map_err(|e| e.to_string())?;
        let report = session.report.clone();
        *guard = Some(session);
        Ok(report)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn prepare_mobile_cleanup(ids: HashSet<usize>) -> Result<VerifiedCleanupTargets, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let guard = SESSION
            .try_lock()
            .map_err(|_| "Operation in progress".to_string())?;
        let session = guard
            .as_ref()
            .ok_or_else(|| "Scan folders first".to_string())?;

        CANCEL.store(false, SeqCst);
        DONE.store(0, SeqCst);
        TOTAL.store(ids.len(), SeqCst);
        set_phase("Verifying matches");

        let progress = CleanProgress {
            cancel: &CANCEL,
            done: &DONE,
            total: &TOTAL,
            phase: &PHASE,
        };
        verify_cleanup_targets(session, ids, &progress).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn clear_scan_session() {
    if let Ok(mut guard) = SESSION.try_lock() {
        *guard = None;
    }
}

#[tauri::command]
async fn run_cleanup(
    ids: HashSet<usize>,
    action: CleanupAction,
    prune_empty: bool,
) -> Result<ScanReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = SESSION
            .try_lock()
            .map_err(|_| "Operation in progress".to_string())?;
        let session = guard
            .as_ref()
            .ok_or_else(|| "Scan folders first".to_string())?;

        CANCEL.store(false, SeqCst);
        DONE.store(0, SeqCst);
        TOTAL.store(ids.len(), SeqCst);
        set_phase("Removing duplicates");

        let progress = CleanProgress {
            cancel: &CANCEL,
            done: &DONE,
            total: &TOTAL,
            phase: &PHASE,
        };
        let report =
            execute_cleanup(session, ids, action, prune_empty, &progress).map_err(|e| {
                e.to_string()
            })?;
        *guard = None;
        Ok(report)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let builder = builder.plugin(tauri_plugin_dialog::init());

    builder
        .setup(|_app| {
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                use tauri::Manager;
                if let Some(win) = _app.get_webview_window("main") {
                    if let Some(cached) = load_cached_window_theme(_app.handle()) {
                        let _ = apply_window_theme_inner(
                            &win,
                            cached.mode.as_str(),
                            cached.caption.as_deref(),
                            cached.text.as_deref(),
                        );
                    } else {
                        let is_dark = matches!(win.theme(), Ok(tauri::Theme::Dark));
                        let (bg, fg) = if is_dark {
                            ("#141218", "#E6E0E9")
                        } else {
                            ("#F8F1FA", "#1D1B20")
                        };
                        let _ = apply_window_theme_inner(&win, "system", Some(bg), Some(fg));
                    }

                    let fallback_win = win.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_secs(2));
                        if !fallback_win.is_visible().unwrap_or(true) {
                            let _ = fallback_win.show();
                        }
                    });
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_platform_info,
            list_subdirectories,
            install_self,
            get_update_progress,
            start_desktop_update,
            verify_downloaded_update,
            open_external_url,
            open_containing_folder,
            set_window_theme,
            reveal_main_window,
            get_progress,
            cancel_operation,
            get_thumbnail,
            get_preview,
            start_scan,
            prepare_mobile_cleanup,
            clear_scan_session,
            run_cleanup
        ])
        .run(tauri::generate_context!())
        .expect("Could not start Duplicate Image Cleaner");
}
