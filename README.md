# Duplicate Image Cleaner

Find images with identical pixels across folders. Review which copies to keep, protect an existing library and move only the files you select. Scans run locally without an account or a persistent index.

## Run the desktop app

The Qt edition has been tested on Windows with Python 3.12, PyQt6, Pillow and ImageMagick 7 Q16. Install ImageMagick with the `magick` command on your PATH. Then run these commands in the project directory.

```sh
python -m pip install -r requirements.txt
python app.py
```

Windows users can also launch `duplicate-image-cleaner.cmd`. Running `python build_windows.py` with 64-bit Windows Python and pip creates a launcher tied to that interpreter. Rebuild after editing the source. The executable depends on local packages and is excluded from Git.

The [Tauri client](tauri/README.md) is experimental. It uses React, TypeScript and Rust. Its selection tests run independently of the native build. The Rust application has not yet been compiled or verified here.

## Choose a scan

- **Find duplicates** searches within and across folders. Drop folders into the Qt window or choose them from disk. Subfolders are included.
- **Compare folders** protects every reference library. Only target files that match a protected photo can be moved. Choose non-overlapping roots.

## Review the results

1. **Keep First by Name** keeps `24.jpg` over `42.jpg` and `2.jpg` over `10.jpg`. Other rules use reverse natural order, modification time or folder priority. The first folder has the highest priority.
2. Checked copies are marked **Move**. Select a photo and choose **Keep only this copy** to swap the keeper in its group. Uncheck more copies to keep them. **Undo** restores earlier selections before cleanup.
3. Search by name or path to view an entire matching group. **Review changes** includes every selected file, even those hidden by the search.
4. Move copies to the system trash or a separate folder. Files are rechecked before moving. Name collisions receive numeric suffixes. Optional empty-folder removal permanently removes only emptied subfolders along the moved files’ paths.
5. Check **Activity** for skipped files. Cancellation leaves completed moves in place. Scan again to refresh results.

The interface follows the system color scheme. The Material 3 Expressive design uses grouped controls, tonal surfaces and explicit action labels.

## Matching limits

The Qt client compares oriented RGBA16 pixels and dimensions across frames, ignoring animation timing. Pixel equality can hide differences in metadata or original sensor data. RAW and HEIC support depends on available ImageMagick delegates. Unsupported files, including 16-bit animated PNGs, are skipped. The preview shows the first frame.

Keep backups and avoid editing files during cleanup. For valuable originals, move copies into a review folder first. Moves across multiple paths are not atomic.

## Tests

```sh
python -m unittest -v
node --test tauri/rules.test.mjs
```

Use Node.js 24 for the selection tests. Desktop tests use temporary images. They cover changes after scanning, protected libraries, cancellation, name collisions, animation frames, orientation, high-precision pixels and selection controls. Successful system trash operations and real camera RAW or HEIC files still need testing.
