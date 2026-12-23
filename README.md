# Duplicate Image Cleaner

Find and safely remove images with identical decoded pixels across folders. Review which copies to keep, protect an existing library, and choose whether to send duplicates to Trash, delete them permanently, or move them to a quarantine folder. Runs completely offline without an account or a persistent index.

## Platforms

Built with **Tauri 2**, **Rust**, **React 19**, and **TypeScript** with zero external runtime dependencies (no Python or ImageMagick required):

- **Windows** (native desktop build & WebView2)
- **macOS** (native desktop build & WKWebView, `.app` bundle via CI)
- **Linux** (native desktop build & WebKitGTK 4.1)
- **Android** (`minSdkVersion 24`, responsive bottom navigation bar, in-app folder browser, `arm64` APK via CI)

See [tauri/README.md](tauri/README.md) for platform build instructions. An earlier Python + PyQt6 reference prototype remains in the root directory.

## Features

- **Exact pixel matching**: Compares oriented RGBA16 decoded pixels and dimensions across animation frames (JPG, PNG, 16-bit PNG, 8-bit APNG, GIF, WebP, BMP, TIFF), ignoring filenames, metadata, file sizes, encoding formats, and animation timing.
- **Two scan modes**:
  - **Duplicates** searches within and across folders (optionally including subfolders).
  - **Compare** locks protected reference libraries so only matching target files can be removed.
- **Retention & review controls**: Natural filename order (`24.jpg` over `42.jpg`, `2.png` over `10.png`), reverse order, oldest/newest modified time, folder priority, or manual selection. Supports **Keep only this**, **Undo**, search filtering, first-frame preview with true aspect ratio, and **Open folder** on desktop.
- **Explicit cleanup actions**: Choose **Trash** (desktop, never falls back to permanent delete), **Delete** (permanent removal), or **Folder** (move to a separate quarantine folder with collision numbering), plus optional empty-subfolder pruning. Every match is rechecked before removal.
- **Material 3 Expressive UI**: Dynamic HCT tonal palettes via `@material/material-color-utilities` (2025 spec), Light / System / Dark theme switching (syncing native window title bar on desktop), responsive navigation rail / mobile bottom bar, and smooth expressive motion.

## Tests

```sh
cd tauri
npm test
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
```

Keep backups of irreplaceable originals and review matches before removing files.
