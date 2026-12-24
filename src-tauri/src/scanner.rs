use crate::pixels::{decode_image, is_supported_extension};
use anyhow::{anyhow, ensure, Result};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs::{self, Metadata},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst},
    time::{SystemTime, UNIX_EPOCH},
};
use walkdir::WalkDir;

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
}

impl Default for ScanOptions {
    fn default() -> Self {
        Self {
            include_subfolders: true,
            extensions: Vec::new(),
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

/// Re-decode both files and confirm exact byte-for-byte frame equality and matching hashes.
pub fn verify_pair_identical(keep: &Photo, candidate: &Photo) -> Result<()> {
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
        for entry_result in walker.into_iter().filter_entry(|e| !is_hidden_entry(e)) {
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
            discovered.push(DiscoveredFile {
                path: path.to_path_buf(),
                rank,
                protected: root.protected,
            });
            progress.done.store(discovered.len(), SeqCst);
        }
    }

    report.count = discovered.len();
    progress.total.store(discovered.len(), SeqCst);
    progress.done.store(0, SeqCst);

    // Phase 2: Decode and hash images in parallel (once per file).
    progress.set_phase("Reading pixels");
    let decoded_results: Vec<(usize, Result<Photo>)> = discovered
        .par_iter()
        .enumerate()
        .map(|(idx, item)| {
            if progress.cancelled() {
                return (idx, Err(anyhow!("Scan cancelled")));
            }
            let res = read_single_photo(item, progress.next_id);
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
                .push(format!("{} — {err}", strip_verbatim_prefix(&discovered[idx].path))),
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
            match verify_pair_identical(&anchor, &member) {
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
            report.groups.push(verified);
        }
        progress.done.fetch_add(1, SeqCst);
    }

    ensure!(!progress.cancelled(), "Scan cancelled");
    Ok(ScanSession { roots, report })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat, Rgba, RgbaImage};
    use std::sync::Mutex;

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

        let session = scan_folders(
            vec![RootFolder { path: root, protected: false }],
            &ScanOptions::default(),
            &progress,
        )
        .unwrap();

        assert_eq!(session.report.count, 2);
        assert_eq!(session.report.groups.len(), 1);
        assert!(session.report.errors.is_empty(), "errors: {:?}", session.report.errors);
    }
}
