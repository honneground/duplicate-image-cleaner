# Duplicate Image Cleaner · Tauri migration

Development source. The Windows build has not yet been compiled or tested. The existing Python edition lives one directory above and remains independent. Use disposable copies for first-run verification.

## Windows build

Use stable Rust for MSVC, Visual Studio C++ desktop tools, WebView2, Node.js 24 and npm. The first build requires access to npm and crates.io. Run build.cmd from a terminal. It runs the selection tests, installs frontend packages, checks TypeScript, builds the frontend, runs Rust tests and builds a separate executable at src-tauri/target/release/duplicate-image-cleaner.exe. It does not install system tools or overwrite the existing edition.

Use npm run tauri dev after npm install for development. The React interface uses plain CSS. Run node --test rules.test.mjs to test retention logic without installing packages.

## Scope and verification

JPEG, BMP, PNG, APNG, GIF and WebP use native Rust decoding. Extended formats such as HEIC and RAW require ImageMagick 7 Q16 with matching delegates on PATH. Identical means the same ordered sequence of decoded RGBA16 dimensions and pixel values, ignoring playback timing. 16-bit animated PNG and decoded streams over 512 MiB are skipped. Verify actual camera and animation samples before relying on any decoder. Preview shows the first frame. No scan database is written.

Compare Folders protects all references. Checkboxes identify files to move. The destination must be separate from scan roots. Folder moves copy file contents through a temporary file and remove the source after publishing the copy. Filesystem metadata such as creation times and permissions may change. Keep source folders idle. Empty subfolder removal is opt-in and permanent. A cancellation can leave completed moves in place.

Before release, run the Rust suite, test the desktop window and native folder picker, check orientation and later-frame differences, verify cancellation and trash behavior on disposable samples, and confirm that changed files are skipped. No installer or code signing is configured.
