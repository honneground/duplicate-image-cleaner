mod image_info;
mod pixels;

use anyhow::Result;
use duplicate_cleaner_core::{
    accepts_extension_filter, AnalyzedFile, AndroidStorageMode, AppBrandConfig, CompareOptions,
    FileAnalyzer, FileMetrics, ScanMode,
};
use pixels::{
    fingerprint_image, is_heif_or_avif_magic, is_supported_extension, preview_data_url,
    read_image_dimensions, square_thumbnail_data_url,
};
use std::{path::Path, sync::Arc};

const LINUX_ICON_PNG: &[u8] = include_bytes!("../icons/128x128.png");

const BRAND: AppBrandConfig = AppBrandConfig {
    app_name: "Duplicate Image Cleaner",
    app_version: env!("CARGO_PKG_VERSION"),
    slug: "duplicate-image-cleaner",
    repo_slug: "honneground/duplicate-image-cleaner",
    update_public_key_b64: "IVDhBEN4L5sSEjyhpHjdDuhIs0OyDuSPzmhCLnuOb6Y=",
    windows_uninstall_key_name: "DuplicateImageCleaner",
    desktop_comment: "Find and safely remove exact duplicate images",
    desktop_categories: "Utility;Graphics;",
    linux_icon_png: LINUX_ICON_PNG,
    default_light_bg: "#F8F1FA",
    default_light_fg: "#1D1B20",
    default_dark_bg: "#141218",
    default_dark_fg: "#E6E0E9",
    finding_phase_label: "Finding images",
    analyzing_phase_label: "Reading pixels",
    android_suggested_folders: &[
        "/storage/emulated/0/DCIM",
        "/storage/emulated/0/Pictures",
        "/storage/emulated/0/Download",
        "/storage/emulated/0",
    ],
    android_storage_mode: AndroidStorageMode::MediaImages,
};

struct ImageAnalyzer;

impl FileAnalyzer for ImageAnalyzer {
    fn accepts_path(&self, path: &Path, allowed_extensions: &[String]) -> bool {
        is_supported_extension(path) && accepts_extension_filter(path, allowed_extensions)
    }

    fn counts_in_directory_listing(&self, path: &Path) -> bool {
        is_supported_extension(path)
    }

    fn pre_buckets_by_size(&self, mode: ScanMode) -> bool {
        mode == ScanMode::Fast
    }

    fn exclude_hardlinks(&self) -> bool {
        true
    }

    fn analyze_standard(&self, path: &Path, compare: &CompareOptions) -> Result<AnalyzedFile> {
        let image = fingerprint_image(path, compare)?;
        Ok(AnalyzedFile {
            hash: image.hash,
            metrics: FileMetrics {
                width: image.width,
                height: image.height,
                frames: image.frame_count,
            },
        })
    }

    fn estimated_memory(&self, path: &Path) -> u64 {
        let (width, height) = read_image_dimensions(path);
        // Decoded frame plus the copy made while rotating; HEIF/AVIF also keep YUV planes.
        let per_pixel = if is_heif_or_avif_magic(path) { 12 } else { 6 };
        u64::from(width) * u64::from(height) * per_pixel
    }

    fn read_metrics(&self, path: &Path) -> FileMetrics {
        let (width, height) = read_image_dimensions(path);
        FileMetrics {
            width,
            height,
            frames: 1,
        }
    }

    fn details(&self, path: &Path) -> Option<Vec<String>> {
        let bytes = std::fs::read(path).ok()?;
        Some(image_info::photo_details(&bytes))
    }

    fn thumbnail(&self, path: &Path, size: u32) -> Result<String> {
        square_thumbnail_data_url(path, size)
    }

    fn preview(&self, path: &Path, max_w: u32, max_h: u32) -> Result<String> {
        preview_data_url(path, max_w, max_h)
    }
}

pub fn maybe_handle_uninstall_flag() -> bool {
    duplicate_cleaner_core::maybe_handle_uninstall_flag(&BRAND)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    duplicate_cleaner_core::run_app(&BRAND, Arc::new(ImageAnalyzer), tauri::generate_context!());
}

#[cfg(test)]
mod tests {
    use super::*;
    use duplicate_cleaner_core::scanner::{scan_folders, RootFolder, ScanOptions, ScanProgress};
    use image::{ImageFormat, Rgba, RgbaImage};
    use std::{
        fs,
        path::PathBuf,
        sync::{
            atomic::{AtomicBool, AtomicUsize},
            Mutex,
        },
    };

    fn run_scan_helper(
        roots: Vec<RootFolder>,
        options: ScanOptions,
    ) -> duplicate_cleaner_core::scanner::ScanSession {
        let cancel = AtomicBool::new(false);
        let done = AtomicUsize::new(0);
        let total = AtomicUsize::new(0);
        let phase = Mutex::new(String::new());
        let next_id = AtomicUsize::new(1);
        let progress = ScanProgress {
            cancel: &cancel,
            done: &done,
            total: &total,
            phase: &phase,
            next_id: &next_id,
            finding_label: BRAND.finding_phase_label,
            analyzing_label: BRAND.analyzing_phase_label,
        };
        scan_folders(roots, &options, &ImageAnalyzer, &progress).unwrap()
    }

    #[test]
    fn fast_mode_matches_identical_bytes_and_standard_matches_cross_format() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("imgs");
        fs::create_dir_all(&root).unwrap();

        let img = RgbaImage::from_pixel(4, 3, Rgba([12, 34, 56, 255]));
        let png_a = root.join("a.png");
        let png_b = root.join("b.png");
        let bmp_c = root.join("c.bmp");
        img.save_with_format(&png_a, ImageFormat::Png).unwrap();
        fs::copy(&png_a, &png_b).unwrap();
        img.save_with_format(&bmp_c, ImageFormat::Bmp).unwrap();
        fs::write(root.join("empty1.jpg"), b"").unwrap();
        fs::write(root.join("empty2.jpg"), b"").unwrap();

        let fast_session = run_scan_helper(
            vec![RootFolder {
                path: root.clone(),
                protected: false,
            }],
            ScanOptions {
                mode: ScanMode::Fast,
                ..ScanOptions::default()
            },
        );
        assert_eq!(fast_session.report.count, 3);
        assert_eq!(fast_session.report.groups.len(), 1);
        assert_eq!(fast_session.report.groups[0].len(), 2);
        assert_eq!(fast_session.report.groups[0][0].width, 4);
        assert_eq!(fast_session.report.groups[0][0].height, 3);

        let std_session = run_scan_helper(
            vec![RootFolder {
                path: root,
                protected: false,
            }],
            ScanOptions::default(),
        );
        assert_eq!(std_session.report.groups.len(), 1);
        assert_eq!(std_session.report.groups[0].len(), 3);
    }

    #[test]
    fn demo_folder_end_to_end_if_present() {
        let demo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../demo");
        if !demo.join("source").is_dir() {
            return;
        }
        let session = run_scan_helper(
            vec![RootFolder {
                path: demo.join("source"),
                protected: false,
            }],
            ScanOptions::default(),
        );
        assert_eq!(session.report.errors.len(), 1);
        assert!(session.report.errors[0].contains("corrupt_sample.jpg"));
        assert_eq!(session.report.groups.len(), 6);
    }
}
