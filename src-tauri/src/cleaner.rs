use crate::scanner::{
    paths_are_separate, verify_pair_identical, verify_photo, Photo, RootFolder, ScanMode,
    ScanReport, ScanSession,
};
use anyhow::{anyhow, ensure, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs, io,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst},
};

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CleanupAction {
    Trash,
    Permanent,
    Folder { path: PathBuf },
}

pub struct CleanProgress<'a> {
    pub cancel: &'a AtomicBool,
    pub done: &'a AtomicUsize,
    pub total: &'a AtomicUsize,
    pub phase: &'a std::sync::Mutex<String>,
}

impl<'a> CleanProgress<'a> {
    fn set_phase(&self, label: &str) {
        if let Ok(mut p) = self.phase.lock() {
            *p = label.to_string();
        }
    }
}

fn next_available_destination(dest_dir: &Path, source_path: &Path) -> Result<PathBuf> {
    let file_name = source_path
        .file_name()
        .ok_or_else(|| anyhow!("Source path has no filename"))?;
    let candidate = dest_dir.join(file_name);
    if !candidate.try_exists()? {
        return Ok(candidate);
    }

    let stem = source_path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let ext = source_path
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();

    for index in 1..100_000u32 {
        let numbered = dest_dir.join(format!("{stem} ({index}){ext}"));
        if !numbered.try_exists()? {
            return Ok(numbered);
        }
    }
    Err(anyhow!("Too many filename collisions in destination"))
}

fn move_to_folder(source: &Photo, keep: &Photo, dest_dir: &Path, cancel: &AtomicBool) -> Result<()> {
    ensure!(dest_dir.canonicalize()? == dest_dir, "Destination folder changed");
    let target = next_available_destination(dest_dir, &source.path)?;

    // Fast path: atomic rename when source and destination share the same volume.
    match fs::rename(&source.path, &target) {
        Ok(()) => return Ok(()),
        Err(err) => {
            // Fall back to copy-verify-remove for cross-volume moves across platforms.
            let is_cross_device = err.kind() == io::ErrorKind::CrossesDevices || {
                #[cfg(windows)]
                {
                    err.raw_os_error() == Some(17) // ERROR_NOT_SAME_DEVICE
                }
                #[cfg(unix)]
                {
                    err.raw_os_error() == Some(18) // EXDEV
                }
                #[cfg(not(any(windows, unix)))]
                {
                    false
                }
            };
            if !is_cross_device {
                return Err(err.into());
            }
        }
    }

    // Cross-volume fallback: write temp file in destination, fsync, re-verify, publish without overwrite, remove source.
    let mut temp = tempfile::NamedTempFile::new_in(dest_dir)?;
    let mut reader = fs::File::open(&source.path)?;
    let copied = io::copy(&mut reader, &mut temp)?;
    ensure!(copied == source.size, "Incomplete copy to destination");
    temp.as_file().sync_all()?;

    verify_photo(source)?;
    verify_photo(keep)?;
    ensure!(!cancel.load(SeqCst), "Stopped by user");

    temp.persist_noclobber(&target)
        .map_err(|e| anyhow!("Could not publish copied file: {}", e.error))?;
    verify_photo(source)?;
    verify_photo(keep)?;
    fs::remove_file(&source.path)?;
    Ok(())
}

fn prune_empty_subfolders(start_dir: Option<&Path>, root_path: &Path) {
    let mut current = start_dir;
    while let Some(dir) = current {
        if dir == root_path || !dir.starts_with(root_path) {
            break;
        }
        match dir.canonicalize() {
            Ok(canon) if canon == dir => {}
            _ => break,
        }
        if fs::remove_dir(dir).is_err() {
            break;
        }
        current = dir.parent();
    }
}

enum ResolvedAction {
    Trash,
    Permanent,
    Folder(PathBuf),
}

fn move_single_file(
    source: &Photo,
    keep: &Photo,
    root: &RootFolder,
    action: &ResolvedAction,
    prune_empty: bool,
    mode: ScanMode,
    cancel: &AtomicBool,
) -> Result<()> {
    ensure!(
        !root.protected && !source.protected && source.path.starts_with(&root.path),
        "Refusing to remove protected file"
    );
    verify_pair_identical(keep, source, mode)?;
    ensure!(!cancel.load(SeqCst), "Stopped by user");

    match action {
        ResolvedAction::Folder(dest_dir) => move_to_folder(source, keep, dest_dir, cancel)?,
        // Never fall back to permanent deletion if system trash fails.
        ResolvedAction::Trash => {
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                trash::delete(&source.path)?;
            }
            #[cfg(any(target_os = "android", target_os = "ios"))]
            {
                return Err(anyhow!(
                    "System trash is unavailable on mobile; choose Delete or Folder"
                ));
            }
        }
        ResolvedAction::Permanent => fs::remove_file(&source.path)?,
    }

    if prune_empty {
        prune_empty_subfolders(source.path.parent(), &root.path);
    }
    Ok(())
}

#[derive(Debug, Default, Clone, Serialize)]
pub struct VerifiedCleanupTargets {
    pub paths: Vec<String>,
    pub errors: Vec<String>,
}

fn build_cleanup_plan<'a>(
    session: &'a ScanSession,
    selected_ids: &HashSet<usize>,
) -> Result<Vec<(&'a Photo, &'a Photo)>> {
    let mut plan: Vec<(&Photo, &Photo)> = Vec::new();
    for group in &session.report.groups {
        let victims: Vec<&Photo> = group
            .iter()
            .filter(|p| selected_ids.contains(&p.id))
            .collect();
        if victims.is_empty() {
            continue;
        }
        ensure!(
            victims.iter().all(|p| !p.protected),
            "Protected reference files cannot be removed"
        );
        let keeper = group
            .iter()
            .find(|p| p.protected)
            .or_else(|| group.iter().find(|p| !selected_ids.contains(&p.id)))
            .ok_or_else(|| anyhow!("Keep at least one copy in every group"))?;
        for victim in victims {
            plan.push((victim, keeper));
        }
    }

    ensure!(
        !plan.is_empty() && plan.len() == selected_ids.len(),
        "Selection does not match current scan results"
    );
    Ok(plan)
}

pub fn verify_cleanup_targets(
    session: &ScanSession,
    selected_ids: HashSet<usize>,
    progress: &CleanProgress<'_>,
) -> Result<VerifiedCleanupTargets> {
    let plan = build_cleanup_plan(session, &selected_ids)?;

    progress.set_phase("Verifying matches");
    progress.total.store(plan.len(), SeqCst);
    progress.done.store(0, SeqCst);

    let mut verified = VerifiedCleanupTargets::default();
    for (source, keep) in plan {
        if progress.cancel.load(SeqCst) {
            verified.errors.push("Stopped by user".to_string());
            break;
        }
        let root = &session.roots[source.rank];
        let check = (|| -> Result<()> {
            ensure!(
                !root.protected && !source.protected && source.path.starts_with(&root.path),
                "Refusing to remove protected file"
            );
            verify_pair_identical(keep, source, session.mode)
        })();
        match check {
            Ok(()) => verified
                .paths
                .push(crate::scanner::strip_verbatim_prefix(&source.path)),
            Err(err) => verified.errors.push(format!(
                "{} — {err}",
                crate::scanner::strip_verbatim_prefix(&source.path)
            )),
        }
        progress.done.fetch_add(1, SeqCst);
    }

    Ok(verified)
}

pub fn execute_cleanup(
    session: &ScanSession,
    selected_ids: HashSet<usize>,
    action: CleanupAction,
    prune_empty: bool,
    progress: &CleanProgress<'_>,
) -> Result<ScanReport> {
    let resolved = match action {
        CleanupAction::Trash => ResolvedAction::Trash,
        CleanupAction::Permanent => ResolvedAction::Permanent,
        CleanupAction::Folder { path } => {
            let dest = path
                .canonicalize()
                .map_err(|e| anyhow!("Destination unavailable: {e}"))?;
            ensure!(dest.is_dir(), "Destination is not a folder");
            ensure!(
                session
                    .roots
                    .iter()
                    .all(|r| paths_are_separate(&dest, &r.path)),
                "Choose a folder separate from all scan folders"
            );
            ResolvedAction::Folder(dest)
        }
    };

    let plan = build_cleanup_plan(session, &selected_ids)?;

    progress.set_phase("Removing duplicates");
    progress.total.store(plan.len(), SeqCst);
    progress.done.store(0, SeqCst);

    let mut result = ScanReport::default();
    for (source, keep) in plan {
        if progress.cancel.load(SeqCst) {
            result.errors.push("Stopped by user".to_string());
            break;
        }
        let root = &session.roots[source.rank];
        match move_single_file(
            source,
            keep,
            root,
            &resolved,
            prune_empty,
            session.mode,
            progress.cancel,
        ) {
            Ok(()) => result.count += 1,
            Err(err) => result
                .errors
                .push(format!("{} — {err}", crate::scanner::strip_verbatim_prefix(&source.path))),
        }
        progress.done.fetch_add(1, SeqCst);
    }

    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scanner::{scan_folders, ScanOptions, ScanProgress};
    use image::{ImageBuffer, Rgb, RgbImage};
    use std::sync::Mutex;

    fn make_progress<'a>(
        cancel: &'a AtomicBool,
        done: &'a AtomicUsize,
        total: &'a AtomicUsize,
        phase: &'a Mutex<String>,
        next_id: &'a AtomicUsize,
    ) -> ScanProgress<'a> {
        ScanProgress {
            cancel,
            done,
            total,
            phase,
            next_id,
        }
    }

    #[test]
    fn protects_reference_skips_changed_and_handles_collisions() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let ref_dir = tmp.path().join("reference");
        let target_dir = tmp.path().join("target");
        let sub_dir = target_dir.join("sub");
        let dest_dir = tmp.path().join("dest");
        fs::create_dir_all(&ref_dir)?;
        fs::create_dir_all(&sub_dir)?;
        fs::create_dir_all(&dest_dir)?;

        let img: RgbImage = ImageBuffer::from_pixel(8, 6, Rgb([12, 34, 56]));
        img.save(ref_dir.join("42.png"))?;
        img.save(sub_dir.join("24.bmp"))?;
        img.save(target_dir.join("changed.png"))?;
        fs::write(dest_dir.join("24.bmp"), b"existing file")?;

        let cancel = AtomicBool::new(false);
        let done = AtomicUsize::new(0);
        let total = AtomicUsize::new(0);
        let phase = Mutex::new(String::new());
        let next_id = AtomicUsize::new(1);

        let session = scan_folders(
            vec![
                RootFolder {
                    path: ref_dir.clone(),
                    protected: true,
                },
                RootFolder {
                    path: target_dir.clone(),
                    protected: false,
                },
            ],
            &ScanOptions::default(),
            &make_progress(&cancel, &done, &total, &phase, &next_id),
        )?;

        assert_eq!(session.report.groups.len(), 1);
        let group = &session.report.groups[0];
        let protected = group.iter().find(|p| p.protected).unwrap();
        let copy_bmp = group.iter().find(|p| p.name == "24.bmp").unwrap();
        let copy_changed = group.iter().find(|p| p.name == "changed.png").unwrap();

        let clean_progress = CleanProgress {
            cancel: &cancel,
            done: &done,
            total: &total,
            phase: &phase,
        };

        // Attempting to remove the protected reference must fail.
        assert!(execute_cleanup(
            &session,
            HashSet::from([protected.id]),
            CleanupAction::Folder {
                path: dest_dir.clone()
            },
            false,
            &clean_progress
        )
        .is_err());

        // Modify one target after scan; it must be skipped while the untouched copy moves safely.
        fs::write(&copy_changed.path, b"modified")?;
        let report = execute_cleanup(
            &session,
            HashSet::from([copy_bmp.id, copy_changed.id]),
            CleanupAction::Folder {
                path: dest_dir.clone(),
            },
            true,
            &clean_progress,
        )?;

        assert_eq!(report.count, 1);
        assert_eq!(report.errors.len(), 1);
        assert!(ref_dir.join("42.png").exists());
        assert!(copy_changed.path.exists());
        assert!(!sub_dir.exists(), "empty subfolder should be pruned");
        assert_eq!(fs::read(dest_dir.join("24.bmp"))?, b"existing file");
        assert!(dest_dir.join("24 (1).bmp").exists());
        Ok(())
    }

    #[test]
    fn permanent_delete_protects_reference_and_skips_changed() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let ref_dir = tmp.path().join("reference");
        let target_dir = tmp.path().join("target");
        fs::create_dir_all(&ref_dir)?;
        fs::create_dir_all(&target_dir)?;

        let img: RgbImage = ImageBuffer::from_pixel(8, 6, Rgb([90, 120, 150]));
        img.save(ref_dir.join("orig.png"))?;
        img.save(target_dir.join("dup.png"))?;
        img.save(target_dir.join("edited.png"))?;

        let cancel = AtomicBool::new(false);
        let done = AtomicUsize::new(0);
        let total = AtomicUsize::new(0);
        let phase = Mutex::new(String::new());
        let next_id = AtomicUsize::new(1);

        let session = scan_folders(
            vec![
                RootFolder {
                    path: ref_dir.clone(),
                    protected: true,
                },
                RootFolder {
                    path: target_dir.clone(),
                    protected: false,
                },
            ],
            &ScanOptions::default(),
            &make_progress(&cancel, &done, &total, &phase, &next_id),
        )?;

        let group = &session.report.groups[0];
        let protected = group.iter().find(|p| p.protected).unwrap();
        let dup = group.iter().find(|p| p.name == "dup.png").unwrap();
        let edited = group.iter().find(|p| p.name == "edited.png").unwrap();

        let clean_progress = CleanProgress {
            cancel: &cancel,
            done: &done,
            total: &total,
            phase: &phase,
        };

        assert!(execute_cleanup(
            &session,
            HashSet::from([protected.id]),
            CleanupAction::Permanent,
            false,
            &clean_progress
        )
        .is_err());

        fs::write(&edited.path, b"changed after scan")?;
        let report = execute_cleanup(
            &session,
            HashSet::from([dup.id, edited.id]),
            CleanupAction::Permanent,
            false,
            &clean_progress,
        )?;

        assert_eq!(report.count, 1);
        assert_eq!(report.errors.len(), 1);
        assert!(ref_dir.join("orig.png").exists());
        assert!(!dup.path.exists());
        assert!(edited.path.exists());
        Ok(())
    }

    #[test]
    fn verify_cleanup_targets_protects_reference_and_skips_changed() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let ref_dir = tmp.path().join("reference");
        let target_dir = tmp.path().join("target");
        fs::create_dir_all(&ref_dir)?;
        fs::create_dir_all(&target_dir)?;

        let img: RgbImage = ImageBuffer::from_pixel(8, 6, Rgb([40, 80, 120]));
        img.save(ref_dir.join("ref.png"))?;
        img.save(target_dir.join("ok.png"))?;
        img.save(target_dir.join("changed.png"))?;

        let cancel = AtomicBool::new(false);
        let done = AtomicUsize::new(0);
        let total = AtomicUsize::new(0);
        let phase = Mutex::new(String::new());
        let next_id = AtomicUsize::new(1);

        let session = scan_folders(
            vec![
                RootFolder {
                    path: ref_dir.clone(),
                    protected: true,
                },
                RootFolder {
                    path: target_dir.clone(),
                    protected: false,
                },
            ],
            &ScanOptions::default(),
            &make_progress(&cancel, &done, &total, &phase, &next_id),
        )?;

        let group = &session.report.groups[0];
        let protected = group.iter().find(|p| p.protected).unwrap();
        let ok = group.iter().find(|p| p.name == "ok.png").unwrap();
        let changed = group.iter().find(|p| p.name == "changed.png").unwrap();

        let clean_progress = CleanProgress {
            cancel: &cancel,
            done: &done,
            total: &total,
            phase: &phase,
        };

        assert!(verify_cleanup_targets(&session, HashSet::from([protected.id]), &clean_progress).is_err());

        fs::write(&changed.path, b"modified")?;
        let verified =
            verify_cleanup_targets(&session, HashSet::from([ok.id, changed.id]), &clean_progress)?;
        assert_eq!(verified.paths.len(), 1);
        assert!(verified.paths[0].ends_with("ok.png"));
        assert_eq!(verified.errors.len(), 1);
        Ok(())
    }

    #[test]
    fn demo_folder_end_to_end_if_present() -> Result<()> {
        let demo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../demo");
        if !demo.join("source").is_dir() {
            return Ok(());
        }
        let cancel = AtomicBool::new(false);
        let done = AtomicUsize::new(0);
        let total = AtomicUsize::new(0);
        let phase = Mutex::new(String::new());
        let next_id = AtomicUsize::new(1);

        let session = scan_folders(
            vec![RootFolder {
                path: demo.join("source"),
                protected: false,
            }],
            &ScanOptions::default(),
            &make_progress(&cancel, &done, &total, &phase, &next_id),
        )?;

        assert_eq!(
            session.report.errors.len(),
            1,
            "expected only corrupt_sample.jpg error, got: {:?}",
            session.report.errors
        );
        assert!(session.report.errors[0].contains("corrupt_sample.jpg"));

        let mut names_per_group: Vec<Vec<String>> = session
            .report
            .groups
            .iter()
            .map(|g| {
                let mut ns: Vec<String> = g.iter().map(|p| p.name.clone()).collect();
                ns.sort();
                ns
            })
            .collect();
        names_per_group.sort();

        assert_eq!(
            names_per_group,
            vec![
                vec!["10.png", "2.png"],
                vec!["24.jpg", "42.jpg"],
                vec!["IMG_12.png", "IMG_3.png"],
                vec!["anim_match_1.gif", "anim_match_2.gif"],
                vec!["cross_format_a.png", "cross_format_b.bmp", "nested_copy.png"],
                vec!["orient_exif90.tif", "orient_normal.png"],
            ],
            "unexpected duplicate groups: {names_per_group:#?}"
        );

        let cmp_session = scan_folders(
            vec![
                RootFolder {
                    path: demo.join("reference"),
                    protected: true,
                },
                RootFolder {
                    path: demo.join("source"),
                    protected: false,
                },
            ],
            &ScanOptions::default(),
            &make_progress(&cancel, &done, &total, &phase, &next_id),
        )?;
        assert_eq!(cmp_session.report.groups.len(), 1);
        let mut cmp_names: Vec<String> = cmp_session.report.groups[0]
            .iter()
            .map(|p| p.name.clone())
            .collect();
        cmp_names.sort();
        assert_eq!(
            cmp_names,
            vec![
                "cross_format_a.png",
                "cross_format_b.bmp",
                "nested_copy.png",
                "ref_master.png",
            ]
        );
        Ok(())
    }
}
