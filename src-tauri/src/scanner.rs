use crate::pixels::{decode_image, is_supported_extension, read_image_dimensions};
use anyhow::{anyhow, ensure, Result};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs::{self, File, Metadata},
    io::{BufReader, Read},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst},
    time::{SystemTime, UNIX_EPOCH},
};
use walkdir::WalkDir;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ScanMode {
    #[default]
    Standard,
    Fast,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RootFolder {
    pub path: PathBuf,
    pub protected: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize)]
pub struct ScanOptions {
    #[serde(default = "default_true")]
    pub include_subfolders: bool,
    #[serde(default)]
    pub extensions: Vec<String>,
    #[serde(default)]
    pub mode: ScanMode,
    #[serde(default)]
    pub include_hidden: bool,
}

impl Default for ScanOptions {
    fn default() -> Self {
        Self {
            include_subfolders: true,
            extensions: Vec::new(),
            mode: ScanMode::Standard,
            include_hidden: false,
        }
    }
}

impl ScanOptions {
    fn accepts_extension(&self, path: &Path) -> bool {
        if !is_supported_extension(path) {
            return false;
        }
        if self.extensions.is_empty() {
            return true;
        }
        let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
            return false;
        };
        let lower = ext.to_ascii_lowercase();
        self.extensions.iter().any(|allowed| allowed.eq_ignore_ascii_case(&lower))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileStamp {
    pub size: u64,
    pub modified_raw: u64,
    pub created_raw: u64,
    #[cfg(unix)]
    pub dev: u64,
    #[cfg(unix)]
    pub ino: u64,
}

impl FileStamp {
    pub fn from_metadata(meta: &Metadata) -> Result<Self> {
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            Ok(Self {
                size: meta.file_size(),
                modified_raw: meta.last_write_time(),
                created_raw: meta.creation_time(),
            })
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            Ok(Self {
                size: meta.size(),
                modified_raw: meta.mtime_nsec() as u64 ^ ((meta.mtime() as u64) << 32),
                created_raw: meta.ctime_nsec() as u64 ^ ((meta.ctime() as u64) << 32),
                dev: meta.dev(),
                ino: meta.ino(),
            })
        }
        #[cfg(not(any(windows, unix)))]
        {
            Ok(Self {
                size: meta.len(),
                modified_raw: system_time_millis(meta.modified()?),
                created_raw: meta
                    .created()
                    .map(system_time_millis)
                    .unwrap_or(0),
            })
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct Photo {
    pub id: usize,
    pub path: PathBuf,
    pub name: String,
    pub rank: usize,
    pub protected: bool,
    pub size: u64,
    pub modified: u64,
    pub created: u64,
    pub width: u32,
    pub height: u32,
    pub frames: u32,
    #[serde(skip)]
    pub stamp: FileStamp,
    #[serde(skip)]
    pub hash: blake3::Hash,
}

#[derive(Debug, Default, Clone, Serialize)]
pub struct ScanReport {
    pub groups: Vec<Vec<Photo>>,
    pub errors: Vec<String>,
    pub count: usize,
}

#[derive(Debug, Default)]
pub struct ScanSession {
    pub roots: Vec<RootFolder>,
    pub report: ScanReport,
    pub mode: ScanMode,
}

pub struct ScanProgress<'a> {
    pub cancel: &'a AtomicBool,
    pub done: &'a AtomicUsize,
    pub total: &'a AtomicUsize,
    pub phase: &'a std::sync::Mutex<String>,
    pub next_id: &'a AtomicUsize,
}

impl<'a> ScanProgress<'a> {
    fn set_phase(&self, label: &str) {
        if let Ok(mut p) = self.phase.lock() {
            *p = label.to_string();
        }
    }

    fn cancelled(&self) -> bool {
        self.cancel.load(SeqCst)
    }
}

pub fn system_time_millis(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn strip_verbatim_prefix(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw.into_owned()
    }
}

pub fn paths_are_separate(a: &Path, b: &Path) -> bool {
    !a.starts_with(b) && !b.starts_with(a)
}

pub fn validate_roots(roots: &[RootFolder]) -> Result<Vec<RootFolder>> {
    ensure!(!roots.is_empty(), "Add at least one folder to scan");
    ensure!(
        roots.iter().any(|r| !r.protected),
        "Add at least one target folder"
    );

    let mut canonical = Vec::with_capacity(roots.len());
    for root in roots {
        let path = root
            .path
            .canonicalize()
            .map_err(|e| anyhow!("Folder unavailable ({}): {e}", root.path.display()))?;
        ensure!(path.is_dir(), "Not a folder: {}", path.display());
        ensure!(
            canonical
                .iter()
                .all(|other: &RootFolder| paths_are_separate(&other.path, &path)),
            "Choose separate folders without nested or duplicate paths"
        );
        canonical.push(RootFolder {
            path,
            protected: root.protected,
        });
    }
    Ok(canonical)
}

pub fn verify_photo(photo: &Photo) -> Result<()> {
    let meta = fs::symlink_metadata(&photo.path)?;
    ensure!(
        meta.is_file() && !meta.file_type().is_symlink(),
        "File is missing or became a link"
    );
    ensure!(photo.path.canonicalize()? == photo.path, "File path changed");
    let current = FileStamp::from_metadata(&meta)?;
    ensure!(current == photo.stamp, "File changed since scan");
    Ok(())
}

fn hash_file_streaming(path: &Path) -> Result<blake3::Hash> {
    let mut reader = BufReader::with_capacity(64 * 1024, File::open(path)?);
    let mut hasher = blake3::Hasher::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = reader.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize())
}

fn verify_pair_bytes_identical(keep: &Photo, candidate: &Photo) -> Result<()> {
    verify_photo(keep)?;
    verify_photo(candidate)?;
    ensure!(keep.size == candidate.size, "File sizes differ");

    let mut r1 = BufReader::with_capacity(64 * 1024, File::open(&keep.path)?);
    let mut r2 = BufReader::with_capacity(64 * 1024, File::open(&candidate.path)?);
    let mut h1 = blake3::Hasher::new();
    let mut h2 = blake3::Hasher::new();
    let mut b1 = [0u8; 64 * 1024];
    let mut b2 = [0u8; 64 * 1024];

    loop {
        let n1 = r1.read(&mut b1)?;
        let n2 = r2.read(&mut b2)?;
        ensure!(n1 == n2 && b1[..n1] == b2[..n2], "File contents changed since scan");
        if n1 == 0 {
            break;
        }
        h1.update(&b1[..n1]);
        h2.update(&b2[..n2]);
    }
    ensure!(
        h1.finalize() == keep.hash && h2.finalize() == candidate.hash,
        "File hash changed since scan"
    );
    verify_photo(keep)?;
    verify_photo(candidate)?;
    Ok(())
}

/// Re-verify both files using either decoded pixels (`Standard`) or exact bytes (`Fast`).
pub fn verify_pair_identical(keep: &Photo, candidate: &Photo, mode: ScanMode) -> Result<()> {
    if mode == ScanMode::Fast {
        return verify_pair_bytes_identical(keep, candidate);
    }
    verify_photo(keep)?;
    verify_photo(candidate)?;
    let first = decode_image(&keep.path)?;
    let second = decode_image(&candidate.path)?;
    ensure!(
        first.hash() == keep.hash && second.hash() == candidate.hash && first.data == second.data,
        "Decoded pixels changed since scan"
    );
    verify_photo(keep)?;
    verify_photo(candidate)?;
    Ok(())
}

struct DiscoveredFile {
    path: PathBuf,
    rank: usize,
    protected: bool,
    size: u64,
}

fn read_single_photo_fast(item: &DiscoveredFile, next_id: &AtomicUsize) -> Result<Photo> {
    let meta = fs::symlink_metadata(&item.path)?;
    ensure!(
        meta.is_file() && !meta.file_type().is_symlink(),
        "Unexpected link or non-file"
    );
    let canonical = item.path.canonicalize()?;
    ensure!(canonical == item.path, "File path resolves outside root");

    let stamp = FileStamp::from_metadata(&meta)?;
    ensure!(stamp.size > 0, "Empty file skipped");
    let hash = hash_file_streaming(&item.path)?;
    let modified = system_time_millis(meta.modified()?);
    let created = meta.created().map(system_time_millis).unwrap_or(modified);
    let name = item
        .path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or_else(|| anyhow!("Missing filename"))?;

    let photo = Photo {
        id: next_id.fetch_add(1, SeqCst),
        path: canonical,
        name,
        rank: item.rank,
        protected: item.protected,
        size: stamp.size,
        modified,
        created,
        width: 0,
        height: 0,
        frames: 1,
        stamp,
        hash,
    };
    verify_photo(&photo)?;
    Ok(photo)
}

fn read_single_photo(item: &DiscoveredFile, next_id: &AtomicUsize) -> Result<Photo> {
    let meta = fs::symlink_metadata(&item.path)?;
    ensure!(
        meta.is_file() && !meta.file_type().is_symlink(),
        "Unexpected link or non-file"
    );
    let canonical = item.path.canonicalize()?;
    ensure!(canonical == item.path, "File path resolves outside root");

    let stamp = FileStamp::from_metadata(&meta)?;
    let decoded = decode_image(&item.path)?;
    let hash = decoded.hash();
    let modified = system_time_millis(meta.modified()?);
    let created = meta
        .created()
        .map(system_time_millis)
        .unwrap_or(modified);
    let name = item
        .path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or_else(|| anyhow!("Missing filename"))?;

    let photo = Photo {
        id: next_id.fetch_add(1, SeqCst),
        path: canonical,
        name,
        rank: item.rank,
        protected: item.protected,
        size: stamp.size,
        modified,
        created,
        width: decoded.width,
        height: decoded.height,
        frames: decoded.frame_count,
        stamp,
        hash,
    };
    verify_photo(&photo)?;
    Ok(photo)
}

fn is_hidden_entry(entry: &walkdir::DirEntry) -> bool {
    entry.depth() > 0 && entry.file_name().to_string_lossy().starts_with('.')
}

pub fn scan_folders(
    roots: Vec<RootFolder>,
    options: &ScanOptions,
    progress: &ScanProgress<'_>,
) -> Result<ScanSession> {
    let roots = validate_roots(&roots)?;
    let compare_mode = roots.iter().any(|r| r.protected);
    let mut report = ScanReport::default();

    // Phase 1: Discover candidate image files without following symlinks.
    progress.set_phase("Finding images");
    progress.done.store(0, SeqCst);
    progress.total.store(0, SeqCst);

    let mut discovered = Vec::new();
    for (rank, root) in roots.iter().enumerate() {
        let mut walker = WalkDir::new(&root.path).follow_links(false);
        if !options.include_subfolders {
            walker = walker.max_depth(1);
        }
        for entry_result in walker
            .into_iter()
            .filter_entry(|e| options.include_hidden || !is_hidden_entry(e))
        {
            ensure!(!progress.cancelled(), "Scan cancelled");
            let entry = match entry_result {
                Ok(e) => e,
                Err(e) => {
                    report.errors.push(e.to_string());
                    continue;
                }
            };
            if !entry.file_type().is_file() {
                continue;
            }
            let path = entry.path();
            if !options.accepts_extension(path) {
                continue;
            }
            let size = if options.mode == ScanMode::Fast {
                match fs::symlink_metadata(path) {
                    Ok(meta) if meta.is_file() && !meta.file_type().is_symlink() => meta.len(),
                    Ok(_) => continue,
                    Err(e) => {
                        report
                            .errors
                            .push(format!("{} — {e}", strip_verbatim_prefix(path)));
                        continue;
                    }
                }
            } else {
                0
            };
            if options.mode == ScanMode::Fast && size == 0 {
                continue;
            }
            discovered.push(DiscoveredFile {
                path: path.to_path_buf(),
                rank,
                protected: root.protected,
                size,
            });
            progress.done.store(discovered.len(), SeqCst);
        }
    }

    report.count = discovered.len();

    // In Fast mode, pre-bucket by file size so unique-sized files never get read from disk.
    let work_items: Vec<DiscoveredFile> = if options.mode == ScanMode::Fast {
        let mut by_size: HashMap<u64, Vec<DiscoveredFile>> = HashMap::new();
        for item in discovered {
            by_size.entry(item.size).or_default().push(item);
        }
        by_size
            .into_values()
            .filter(|bucket| {
                bucket.len() >= 2
                    && (!compare_mode
                        || (bucket.iter().any(|p| p.protected)
                            && bucket.iter().any(|p| !p.protected)))
            })
            .flatten()
            .collect()
    } else {
        discovered
    };

    progress.total.store(work_items.len(), SeqCst);
    progress.done.store(0, SeqCst);

    // Phase 2: Decode pixels (`Standard`) or stream-hash bytes (`Fast`) in parallel.
    progress.set_phase(if options.mode == ScanMode::Fast {
        "Hashing files"
    } else {
        "Reading pixels"
    });
    let decoded_results: Vec<(usize, Result<Photo>)> = work_items
        .par_iter()
        .enumerate()
        .map(|(idx, item)| {
            if progress.cancelled() {
                return (idx, Err(anyhow!("Scan cancelled")));
            }
            let res = if options.mode == ScanMode::Fast {
                read_single_photo_fast(item, progress.next_id)
            } else {
                read_single_photo(item, progress.next_id)
            };
            progress.done.fetch_add(1, SeqCst);
            (idx, res)
        })
        .collect();

    ensure!(!progress.cancelled(), "Scan cancelled");

    let mut buckets: HashMap<blake3::Hash, Vec<Photo>> = HashMap::new();
    for (idx, result) in decoded_results {
        match result {
            Ok(photo) => buckets.entry(photo.hash).or_default().push(photo),
            Err(err) => report
                .errors
                .push(format!("{} — {err}", strip_verbatim_prefix(&work_items[idx].path))),
        }
    }

    // Phase 3: Verify only candidate duplicate buckets (re-decode to rule out hash collision or mid-scan edits).
    let candidates: Vec<Vec<Photo>> = buckets
        .into_values()
        .filter(|group| {
            group.len() >= 2
                && (!compare_mode
                    || (group.iter().any(|p| p.protected) && group.iter().any(|p| !p.protected)))
        })
        .collect();

    progress.set_phase("Verifying matches");
    progress.total.store(candidates.len(), SeqCst);
    progress.done.store(0, SeqCst);

    for group in candidates {
        ensure!(!progress.cancelled(), "Scan cancelled");
        // Prefer a protected file as anchor when verifying in compare mode.
        let mut ordered = group;
        ordered.sort_by_key(|p| (!p.protected, p.rank, p.path.clone()));

        let anchor = ordered[0].clone();
        let mut verified = vec![anchor.clone()];
        for member in ordered.into_iter().skip(1) {
            ensure!(!progress.cancelled(), "Scan cancelled");
            match verify_pair_identical(&anchor, &member, options.mode) {
                Ok(()) => verified.push(member),
                Err(err) => report
                    .errors
                    .push(format!("{} — {err}", strip_verbatim_prefix(&member.path))),
            }
        }

        let still_valid = verified.len() >= 2
            && (!compare_mode
                || (verified.iter().any(|p| p.protected) && verified.iter().any(|p| !p.protected)));
        if still_valid {
            if options.mode == ScanMode::Fast {
                for photo in &mut verified {
                    let (w, h) = read_image_dimensions(&photo.path);
                    photo.width = w;
                    photo.height = h;
                }
            }
            report.groups.push(verified);
        }
        progress.done.fetch_add(1, SeqCst);
    }

    ensure!(!progress.cancelled(), "Scan cancelled");
    Ok(ScanSession {
        roots,
        report,
        mode: options.mode,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat, Rgba, RgbaImage};
    use std::sync::Mutex;

    fn run_scan_helper(root: PathBuf, options: ScanOptions) -> ScanSession {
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
        };
        scan_folders(vec![RootFolder { path: root, protected: false }], &options, &progress)
            .unwrap()
    }

    #[test]
    fn skips_hidden_directories_and_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join(".selected_hidden_root");
        let hidden_sub = root.join(".gs_fs0");
        fs::create_dir_all(&hidden_sub).unwrap();

        let img = RgbaImage::from_pixel(2, 2, Rgba([10, 20, 30, 255]));
        img.save_with_format(root.join("a.png"), ImageFormat::Png).unwrap();
        img.save_with_format(root.join("b.png"), ImageFormat::Png).unwrap();
        fs::write(hidden_sub.join(".0.jpg"), b"not a real jpeg").unwrap();
        fs::write(root.join(".trashed-1.jpg"), b"not a real jpeg").unwrap();

        let session = run_scan_helper(root, ScanOptions::default());

        assert_eq!(session.report.count, 2);
        assert_eq!(session.report.groups.len(), 1);
        assert!(session.report.errors.is_empty(), "errors: {:?}", session.report.errors);
    }

    #[test]
    fn include_hidden_option_scans_dot_entries_when_enabled() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("imgs");
        fs::create_dir_all(&root).unwrap();
        let img = RgbaImage::from_pixel(2, 2, Rgba([10, 20, 30, 255]));
        img.save_with_format(root.join("a.png"), ImageFormat::Png).unwrap();
        img.save_with_format(root.join(".hidden.png"), ImageFormat::Png).unwrap();

        let opts = ScanOptions {
            include_hidden: true,
            ..ScanOptions::default()
        };
        let session = run_scan_helper(root, opts);
        assert_eq!(session.report.count, 2);
        assert_eq!(session.report.groups.len(), 1);
    }

    #[test]
    fn fast_mode_matches_identical_bytes_skips_empty_and_distinguishes_reencoded() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("fast");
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
            root.clone(),
            ScanOptions {
                mode: ScanMode::Fast,
                ..ScanOptions::default()
            },
        );
        // Empty files skipped; only byte-identical PNG pair matches (not BMP).
        assert_eq!(fast_session.report.count, 3);
        assert_eq!(fast_session.report.groups.len(), 1);
        assert_eq!(fast_session.report.groups[0].len(), 2);
        assert_eq!(fast_session.report.groups[0][0].width, 4);
        assert_eq!(fast_session.report.groups[0][0].height, 3);
        assert!(fast_session.report.errors.is_empty());

        // Standard mode matches all 3 (PNG + PNG + BMP) via exact pixels.
        let std_session = run_scan_helper(root, ScanOptions::default());
        assert_eq!(std_session.report.groups.len(), 1);
        assert_eq!(std_session.report.groups[0].len(), 3);
    }
}
