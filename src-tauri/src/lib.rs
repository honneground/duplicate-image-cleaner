mod cleaner;
mod pixels;
mod scanner;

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
    is_mobile: bool,
    supports_trash: bool,
    supports_folder_move: bool,
    supports_prune_empty: bool,
    supports_open_folder: bool,
    supports_native_picker: bool,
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
        is_mobile,
        supports_trash: cfg!(not(target_os = "ios")),
        supports_folder_move: cfg!(not(target_os = "ios")),
        supports_prune_empty: cfg!(not(target_os = "ios")),
        supports_open_folder: cfg!(not(target_os = "ios")),
        supports_native_picker: !is_mobile,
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

#[tauri::command]
fn set_window_theme(#[allow(unused_variables)] window: tauri::Window, #[allow(unused_variables)] mode: String) -> Result<(), String> {
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let theme = match mode.as_str() {
            "dark" => Some(tauri::Theme::Dark),
            "light" => Some(tauri::Theme::Light),
            _ => None,
        };
        window
            .set_theme(theme)
            .map_err(|e| format!("Could not update window theme: {e}"))?;
    }
    Ok(())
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
        .invoke_handler(tauri::generate_handler![
            get_platform_info,
            list_subdirectories,
            open_external_url,
            open_containing_folder,
            set_window_theme,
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
