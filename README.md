# Duplicate Image Cleaner

Find and safely remove images with identical decoded pixels across folders. Review which copies to keep, protect an existing library, and choose whether to send duplicates to Trash, delete them permanently, or move them to a quarantine folder. Runs completely offline without an account or a persistent index.

## Platforms

Built with **Tauri 2**, **Rust**, **React 19**, and **TypeScript** with zero external runtime dependencies:

- **Windows** (native desktop build & WebView2)
- **macOS** (native desktop build & WKWebView, `.app` bundle via CI)
- **Linux** (native desktop build & WebKitGTK 4.1)
- **Android** (`minSdkVersion 24`, responsive bottom navigation bar, in-app folder browser, `arm64` APK via CI)

## Features

- **Exact pixel matching**: Compares oriented RGBA16 decoded pixels and dimensions across animation frames, ignoring filenames, metadata, file sizes, encoding formats, and animation timing.
- **Two scan modes**:
  - **Duplicates** searches within and across folders (optionally including subfolders).
  - **Compare** locks protected reference libraries so only matching target files can be removed.
- **Retention & review controls**: Natural filename order (`24.jpg` over `42.jpg`, `2.png` over `10.png`), reverse order, oldest/newest modified time, folder priority, or manual selection. Supports **Keep only this**, **Undo**, search filtering, first-frame preview with true aspect ratio, and **Open folder** on desktop.
- **Explicit cleanup actions**: Choose **Trash** (desktop, never falls back to permanent delete), **Delete** (permanent removal), or **Folder** (move to a separate quarantine folder with collision numbering), plus optional empty-subfolder pruning. Every match is rechecked before removal.
- **Material 3 Expressive UI**: Dynamic HCT tonal palettes via `@material/material-color-utilities` (2025 spec), Light / System / Dark theme switching (syncing native window title bar on desktop), responsive navigation rail / mobile bottom bar, and smooth expressive motion.

## Supported Formats

JPEG (`jpg`, `jpeg`, `jpe`, `jfif`), PNG / 16-bit PNG / 8-bit APNG (`png`, `apng`), GIF (`gif`), WebP (`webp`), BMP (`bmp`), and TIFF (`tif`, `tiff`).

16-bit animated PNGs and images exceeding 512 MiB of decoded pixels are skipped and logged in **Activity**. Preview displays the first frame using its true aspect ratio.

## Desktop Builds (Windows / macOS / Linux)

Prerequisites: stable Rust, Node.js 22+, npm, and platform Tauri 2 dependencies (MSVC + Windows SDK + WebView2 on Windows; Xcode Command Line Tools on macOS; `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev` on Linux).

```sh
npm ci
npm test
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
npm run tauri -- build --no-bundle
```

## Android Build

Prerequisites: JDK 17, Android SDK/NDK (`NDK_HOME` set), Rust Android target (e.g. `rustup target add aarch64-linux-android`), Node.js 22+, and npm.

```sh
npm ci
npm run build
npx tauri android init --ci
node scripts/configure-android-manifest.mjs
npx tauri android build --apk --target aarch64
```

On Android, the app switches to a responsive bottom navigation bar and an in-app folder browser. System Trash is unavailable on Android, so cleanup actions offer **Delete** and **Folder**. For scanning photos outside app storage on Android 11+, grant "All files access" in system settings after installing.

## Tests

```sh
npm test
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
```

## Automated CI

GitHub Actions (`.github/workflows/ci.yml`) tests and builds Windows, macOS, Linux, and Android (`aarch64` APK) on every push to `main`.

## Architecture

- `src-tauri/src/pixels.rs`: Native decoding, EXIF orientation, frame sequence encoding, 512 MiB memory guard, first-frame preview thumbnailing.
- `src-tauri/src/scanner.rs`: Parallel (`rayon`) single-pass decode & BLAKE3 bucketing, cross-platform file identity stamps, candidate re-verification.
- `src-tauri/src/cleaner.rs`: Protected-reference enforcement, `Trash` / `Permanent` / `Folder` cleanup actions, same-volume atomic rename with cross-volume copy fallback, collision numbering, optional empty subfolder pruning.
- `src-tauri/src/lib.rs`: Shared Tauri 2 entry point (desktop & mobile), IPC commands, platform capability detection, and in-app directory listing.
- `src-tauri/src/main.rs`: Minimal desktop launcher delegating to `duplicate_image_cleaner_lib::run()`.
- `src/`: Modular React 19 UI styled with Material 3 Expressive dynamic color palettes (`@material/material-color-utilities`), responsive navigation rail / bottom bar, folder drag-and-drop (desktop), and in-app folder browser (Android).

Keep backups of irreplaceable originals and review matches before removing files.
