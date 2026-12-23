# Duplicate Image Cleaner · Tauri 2 Cross-Platform Edition

Standalone client built with **Tauri 2**, **Rust**, **React 19**, and **TypeScript**. No Python or ImageMagick installation is required.

## Supported formats (native Rust, zero external dependencies)

JPEG (`jpg`, `jpeg`, `jpe`, `jfif`), PNG / 16-bit PNG / 8-bit APNG (`png`, `apng`), GIF (`gif`), WebP (`webp`), BMP (`bmp`), and TIFF (`tif`, `tiff`).

Images are compared by their oriented RGBA16 decoded pixel sequences across frames (playback timing is ignored). 16-bit animated PNGs and images exceeding 512 MiB of decoded pixels are skipped and logged in **Activity**. Preview displays the first frame using its true aspect ratio.

## Desktop builds (Windows / macOS / Linux)

Prerequisites: stable Rust, Node.js 22+, npm, and platform Tauri 2 dependencies (MSVC + Windows SDK + WebView2 on Windows; Xcode Command Line Tools on macOS; `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev` on Linux).

```sh
cd tauri
npm ci
npm test
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
npm run tauri -- build --no-bundle
```

## Android build

Prerequisites: JDK 17, Android SDK/NDK (`NDK_HOME` set), Rust Android target (e.g. `rustup target add aarch64-linux-android`), Node.js 22+, and npm.

```sh
cd tauri
npm ci
npm run build
npx tauri android init --ci
node scripts/configure-android-manifest.mjs
npx tauri android build --apk --target aarch64
```

On Android, the app switches to a responsive bottom navigation bar and an in-app folder browser. System Trash is unavailable on Android, so cleanup actions offer **Delete** and **Folder**. For scanning photos outside app storage on Android 11+, grant "All files access" in system settings after installing.

## Automated CI

GitHub Actions (`.github/workflows/ci.yml`) tests and builds Windows, macOS, Linux, and Android (`aarch64` APK) on every push to `main`.

## Architecture

- `src-tauri/src/pixels.rs`: Native decoding, EXIF orientation, frame sequence encoding, 512 MiB memory guard, first-frame preview thumbnailing.
- `src-tauri/src/scanner.rs`: Parallel (`rayon`) single-pass decode & BLAKE3 bucketing, cross-platform file identity stamps, candidate re-verification.
- `src-tauri/src/cleaner.rs`: Protected-reference enforcement, `Trash` / `Permanent` / `Folder` cleanup actions, same-volume atomic rename with cross-volume copy fallback, collision numbering, optional empty subfolder pruning.
- `src-tauri/src/lib.rs`: Shared Tauri 2 entry point (desktop & mobile), IPC commands, platform capability detection, and in-app directory listing.
- `src-tauri/src/main.rs`: Minimal desktop launcher delegating to `duplicate_image_cleaner_lib::run()`.
- `src/`: Modular React 19 UI styled with Material 3 Expressive dynamic color palettes (`@material/material-color-utilities`), responsive navigation rail / bottom bar, folder drag-and-drop (desktop), and in-app folder browser (Android).
