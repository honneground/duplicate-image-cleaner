# Duplicate Image Cleaner

Find and safely remove images with identical decoded pixels across folders. Review which copies to keep, protect an existing library, and choose whether to send duplicates to Trash, delete them permanently, or move them to a quarantine folder. Runs completely offline without an account. Fingerprints of scanned files are cached locally so that repeated scans are faster.

## Download

Prebuilt binaries are available on the [Releases](https://github.com/honneground/duplicate-image-cleaner/releases) page:

- **Windows** (`x64` / `arm64`: NSIS installer `*-setup.exe` and standalone portable `*-portable.exe`)
- **macOS** (Apple Silicon `.dmg` installer)
- **Linux** (`x64` / `arm64`: `.deb` installer and portable `.AppImage`)
- **Android** (`arm64` / `x64` APK, `minSdkVersion 24` — uses standard Photos permission without All files access: Android 11+ supports native Trash, Delete, and Folder moves under `Pictures/` or `DCIM/` via MediaStore, with optional SAF mode in Settings for any folder; Android 10 and below support direct Delete and Folder moves)

> **macOS first launch**: Because releases are ad-hoc signed without paid Apple notarization, if macOS reports that the app is damaged or shows **"Apple could not verify ... is free of malware"** after dragging it to **Applications**, either click **Open Anyway** in **System Settings → Privacy & Security**, or clear the quarantine attribute once in Terminal:
> ```sh
> xattr -cr "/Applications/Duplicate Image Cleaner.app"
> ```

### CLI install

- **Windows (PowerShell)**:
  ```powershell
  irm https://honneground.github.io/duplicate-image-cleaner/install.ps1 | iex
  ```
  Installs the portable build per-user with a Start Menu shortcut and Uninstall entry (`$env:DIC_MODE = 'setup'` runs the NSIS installer instead).
- **macOS (Apple Silicon) & Linux**:
  ```sh
  curl -fsSL https://honneground.github.io/duplicate-image-cleaner/install.sh | sh
  ```
  On macOS, installs to `/Applications` (or `~/Applications`) and clears the quarantine attribute automatically. On Linux, picks `.deb` on Debian/Ubuntu (or force AppImage without root via `curl -fsSL https://honneground.github.io/duplicate-image-cleaner/install.sh | DIC_METHOD=appimage sh`).
- **Linux manual install**:
  - `.deb`: `sudo apt install ./duplicate-image-cleaner-*-linux-*.deb`
  - `.AppImage`: `chmod +x duplicate-image-cleaner-*-linux-*.AppImage && ./duplicate-image-cleaner-*-linux-*.AppImage`

## Web / PWA

Try or install the offline-ready Progressive Web App directly from [GitHub Pages](https://honneground.github.io/duplicate-image-cleaner/):

- **Desktop Chrome / Edge / Brave**: Runs 100% locally in your browser with no SmartScreen or Gatekeeper prompts. Supports **Standard** (exact pixels) and **Fast** (file size + SHA-256) scanning, **Folder** quarantine moves (default safe action, since browsers do not expose the system Trash), and **Delete**. Install it via the address bar icon or **Settings → About → Install web app**; your chosen quarantine folder is remembered across sessions.
- **Firefox / Safari / Mobile browsers**: Read-only preview mode (PWA installation is disabled on mobile) with a direct link to the native installers above.

## Features

- **Two scan modes**: **Standard** (*Exact pixels*) compares oriented RGBA16 decoded pixels across animation frames (normalizing fully transparent pixels, ignoring filenames, metadata, compression, and formats); **Fast** (*Exact file*) pre-buckets by file size, skips empty files, and matches identical bytes via streaming BLAKE3.
- **You decide what counts as a duplicate**: Standard mode ignores differences you cannot see in the picture itself. **Settings → Scanning** chooses what else must match. On by default: animation speed. Off by default: color profile, photo info (EXIF/XMP/IPTC), file format, and colors hidden under full transparency (native apps only). Cleanup re-checks files with the same choices.
- **Keeps the best-described copy**: the default keep rule, *Most Complete Info → First by Name*, prefers the copy with the most photo info filled in (date taken, location, camera, description, keywords, ...). Results shows which fields each copy has.
- **Hard links** (several names of one stored file) are left out of the results. **Settings → Include hard links** lists them; removing one frees no space.
- **Folder modes**: **Duplicates** searches within and across folders (optionally including subfolders or hidden files); **Compare** locks protected reference libraries so only matching target files can be removed.
- **Retention & review controls**: Multi-level keep rules with tie-breaking across natural filename order (`24.jpg` over `42.jpg`, `2.png` over `10.png`), reverse order, file size (smallest/largest), path depth (shortest/longest folder hierarchy), oldest/newest modified time, folder priority, or manual selection. Supports **Undo**, search filtering, group thumbnails, first-frame preview with true aspect ratio, and **Open folder**.
- **Portable self-install & updates**: Portable Windows `.exe` and Linux `.AppImage` builds offer one-click per-user installation in **Settings → About**, alongside live GitHub release update checks.
- **Explicit cleanup actions**: Choose **Trash** (desktop, never falls back to permanent delete), **Delete** (permanent removal), or **Folder** (move to a separate quarantine folder with collision numbering), plus optional empty-subfolder pruning. Every match is rechecked before removal.
- **Material 3 Expressive UI**: Dynamic HCT tonal palettes via `@material/material-color-utilities` (2025 spec), Light / System / Dark theme switching (syncing native window title bar on desktop), responsive navigation rail / mobile bottom bar, and smooth expressive motion.

## Supported Formats

JPEG (`jpg`, `jpeg`, `jpe`, `jfif`), PNG / 16-bit PNG / 8-bit APNG (`png`, `apng`), GIF (`gif`), WebP (`webp`), BMP (`bmp`), TIFF (`tif`, `tiff`), AVIF (`avif`), and HEIC / HEIF (`heic`, `heif`, `hif`).

AVIF and HEIC/HEIF are decoded in pure Rust across all native platforms (Windows, macOS, Linux, and Android) with no external system codecs required. In the Web / PWA build, AVIF uses browser decoding; HEIC/HEIF pixel decoding depends on browser support (use **Fast** mode or the native app if your browser cannot decode HEIC pixels).

16-bit animated PNGs and images exceeding 512 MiB of decoded pixels are skipped and logged in **Activity**. Preview displays the first frame using its true aspect ratio.

Keep backups of irreplaceable originals and review matches before removing files.

## Related Projects

Built on the shared [duplicate-cleaner-core](https://github.com/honneground/duplicate-cleaner-core) Rust backend and Material 3 Expressive UI shell. See also the sister app [Duplicate File Cleaner](https://github.com/honneground/duplicate-file-cleaner) for exact deduplication of any file type.

## License

Copyright (C) 2026 honneground

This project is licensed under the [GNU General Public License v3.0](LICENSE) (`GPL-3.0-only`).
