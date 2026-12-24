#[cfg(any(target_os = "windows", target_os = "linux"))]
use std::fs;
#[cfg(any(target_os = "windows", target_os = "linux"))]
use std::path::PathBuf;

#[cfg(target_os = "windows")]
const APP_DIR_NAME: &str = "Duplicate Image Cleaner";
#[cfg(target_os = "windows")]
const EXE_NAME: &str = "duplicate-image-cleaner.exe";
#[cfg(target_os = "windows")]
const UNINSTALL_KEY: &str =
    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\DuplicateImageCleaner";
#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(target_os = "windows")]
fn windows_install_dir() -> Option<PathBuf> {
    let local = std::env::var_os("LOCALAPPDATA")?;
    Some(PathBuf::from(local).join("Programs").join(APP_DIR_NAME))
}

#[cfg(target_os = "windows")]
fn windows_start_menu_shortcut() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    Some(
        PathBuf::from(appdata)
            .join("Microsoft")
            .join("Windows")
            .join("Start Menu")
            .join("Programs")
            .join(format!("{APP_DIR_NAME}.lnk")),
    )
}

#[cfg(target_os = "windows")]
fn is_inside_dir_ci(path: &std::path::Path, dir: &std::path::Path) -> bool {
    let p = path.to_string_lossy().replace('/', "\\").to_lowercase();
    let d = dir
        .to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase();
    p == d || p.starts_with(&format!("{d}\\"))
}

#[cfg(target_os = "windows")]
pub fn can_self_install() -> bool {
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    let mut installed_dirs: Vec<PathBuf> = Vec::new();
    if let Some(dir) = windows_install_dir() {
        installed_dirs.push(dir);
    }
    for var in ["ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(base) = std::env::var_os(var) {
            installed_dirs.push(PathBuf::from(base).join(APP_DIR_NAME));
        }
    }
    !installed_dirs
        .iter()
        .any(|dir| is_inside_dir_ci(&exe, dir))
}

#[cfg(target_os = "windows")]
pub fn install_self() -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    let current = std::env::current_exe().map_err(|e| format!("Could not locate executable: {e}"))?;
    let install_dir =
        windows_install_dir().ok_or_else(|| "LOCALAPPDATA is unavailable".to_string())?;
    let target_exe = install_dir.join(EXE_NAME);

    fs::create_dir_all(&install_dir)
        .map_err(|e| format!("Could not create install folder: {e}"))?;

    if current != target_exe {
        fs::copy(&current, &target_exe).map_err(|e| {
            if e.raw_os_error() == Some(32)
                || (e.kind() == std::io::ErrorKind::PermissionDenied && target_exe.exists())
            {
                "Close the running Duplicate Image Cleaner window and try again.".to_string()
            } else {
                format!("Could not install app: {e}")
            }
        })?;
    }

    if let Some(shortcut) = windows_start_menu_shortcut() {
        if let Some(parent) = shortcut.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let status = Command::new("powershell")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:DIC_SHORTCUT_PATH); $s.TargetPath = $env:DIC_TARGET_EXE; $s.WorkingDirectory = Split-Path -Parent $env:DIC_TARGET_EXE; $s.IconLocation = $env:DIC_TARGET_EXE + ',0'; $s.Save()",
            ])
            .env("DIC_SHORTCUT_PATH", &shortcut)
            .env("DIC_TARGET_EXE", &target_exe)
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map_err(|e| format!("Could not create Start Menu shortcut: {e}"))?;
        if !status.success() {
            return Err("Could not create Start Menu shortcut".to_string());
        }
    }

    let version = env!("CARGO_PKG_VERSION");
    let uninstall_cmd = format!("\"{}\" --uninstall", target_exe.to_string_lossy());
    let icon_value = format!("{},0", target_exe.to_string_lossy());
    let install_loc = install_dir.to_string_lossy().into_owned();
    let entries = [
        ("DisplayName", APP_DIR_NAME),
        ("DisplayVersion", version),
        ("Publisher", "honneground"),
        ("DisplayIcon", icon_value.as_str()),
        ("InstallLocation", install_loc.as_str()),
        ("UninstallString", uninstall_cmd.as_str()),
    ];
    for (name, value) in entries {
        let _ = Command::new("reg")
            .args(["add", UNINSTALL_KEY, "/v", name, "/t", "REG_SZ", "/d", value, "/f"])
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }
    let _ = Command::new("reg")
        .args(["add", UNINSTALL_KEY, "/v", "NoModify", "/t", "REG_DWORD", "/d", "1", "/f"])
        .creation_flags(CREATE_NO_WINDOW)
        .status();
    let _ = Command::new("reg")
        .args(["add", UNINSTALL_KEY, "/v", "NoRepair", "/t", "REG_DWORD", "/d", "1", "/f"])
        .creation_flags(CREATE_NO_WINDOW)
        .status();

    Ok(install_loc)
}

#[cfg(target_os = "windows")]
pub fn maybe_handle_uninstall_flag() -> bool {
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    if !std::env::args().any(|arg| arg == "--uninstall") {
        return false;
    }

    if let Some(shortcut) = windows_start_menu_shortcut() {
        let _ = fs::remove_file(shortcut);
    }
    let _ = Command::new("reg")
        .args(["delete", UNINSTALL_KEY, "/f"])
        .creation_flags(CREATE_NO_WINDOW)
        .status();

    if let (Ok(exe), Some(install_dir)) = (std::env::current_exe(), windows_install_dir()) {
        if is_inside_dir_ci(&exe, &install_dir) {
            let exe_s = exe.to_string_lossy();
            let dir_s = install_dir.to_string_lossy();
            let raw = format!(
                "/C ping 127.0.0.1 -n 2 > nul & del /f /q \"{exe_s}\" & rmdir \"{dir_s}\""
            );
            let _ = Command::new("cmd.exe")
                .raw_arg(raw)
                .creation_flags(CREATE_NO_WINDOW)
                .spawn();
        }
    }
    true
}

#[cfg(target_os = "linux")]
fn linux_install_path() -> Option<PathBuf> {
    let home = std::env::var_os("HOME")?;
    Some(
        PathBuf::from(home)
            .join(".local")
            .join("bin")
            .join("duplicate-image-cleaner.AppImage"),
    )
}

#[cfg(target_os = "linux")]
pub fn can_self_install() -> bool {
    let Some(appimage) = std::env::var_os("APPIMAGE") else {
        return false;
    };
    let Some(target) = linux_install_path() else {
        return false;
    };
    let src_canon = fs::canonicalize(&appimage).unwrap_or_else(|_| PathBuf::from(&appimage));
    let dst_canon = fs::canonicalize(&target).unwrap_or(target);
    src_canon != dst_canon
}

#[cfg(target_os = "linux")]
pub fn install_self() -> Result<String, String> {
    use std::os::unix::fs::PermissionsExt;
    use std::process::Command;

    let appimage = std::env::var_os("APPIMAGE")
        .map(PathBuf::from)
        .ok_or_else(|| "Self-installation is only available when running the AppImage".to_string())?;
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .ok_or_else(|| "HOME is unavailable".to_string())?;

    let target_bin = home
        .join(".local")
        .join("bin")
        .join("duplicate-image-cleaner.AppImage");
    let icon_path = home
        .join(".local")
        .join("share")
        .join("icons")
        .join("hicolor")
        .join("128x128")
        .join("apps")
        .join("duplicate-image-cleaner.png");
    let desktop_path = home
        .join(".local")
        .join("share")
        .join("applications")
        .join("duplicate-image-cleaner.desktop");

    if let Some(parent) = target_bin.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Could not create ~/.local/bin: {e}"))?;
    }
    if let Some(parent) = icon_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Could not create icon directory: {e}"))?;
    }
    if let Some(parent) = desktop_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Could not create applications directory: {e}"))?;
    }

    fs::copy(&appimage, &target_bin).map_err(|e| format!("Could not copy AppImage: {e}"))?;
    let mut perms = fs::metadata(&target_bin)
        .map_err(|e| format!("Could not read AppImage permissions: {e}"))?
        .permissions();
    perms.set_mode(0o755);
    fs::set_permissions(&target_bin, perms)
        .map_err(|e| format!("Could not make AppImage executable: {e}"))?;

    let icon_bytes = include_bytes!("../icons/128x128.png");
    fs::write(&icon_path, icon_bytes).map_err(|e| format!("Could not install icon: {e}"))?;

    let desktop_content = format!(
        "[Desktop Entry]\nType=Application\nName=Duplicate Image Cleaner\nComment=Find and safely remove exact duplicate images\nExec=\"{}\"\nIcon=duplicate-image-cleaner\nCategories=Utility;Graphics;\nTerminal=false\n",
        target_bin.to_string_lossy()
    );
    fs::write(&desktop_path, desktop_content)
        .map_err(|e| format!("Could not create desktop entry: {e}"))?;

    if let Some(dir) = desktop_path.parent() {
        let _ = Command::new("update-desktop-database").arg(dir).status();
    }

    Ok(target_bin.to_string_lossy().into_owned())
}

#[cfg(target_os = "linux")]
pub fn maybe_handle_uninstall_flag() -> bool {
    false
}

#[cfg(not(any(target_os = "windows", target_os = "linux")))]
pub fn can_self_install() -> bool {
    false
}

#[cfg(not(any(target_os = "windows", target_os = "linux")))]
pub fn install_self() -> Result<String, String> {
    Err("Self-installation is only available for portable desktop builds".to_string())
}

#[cfg(not(any(target_os = "windows", target_os = "linux")))]
pub fn maybe_handle_uninstall_flag() -> bool {
    false
}
