use crate::image_info;
use anyhow::{anyhow, bail, ensure, Result};
use base64::Engine;
use duplicate_cleaner_core::CompareOptions;
use image::{
    metadata::Orientation, AnimationDecoder, DynamicImage, ImageBuffer, ImageDecoder, ImageFormat,
    ImageReader, Limits,
};
use std::{
    collections::HashSet,
    fs::File,
    io::{BufReader, Cursor, Read, Seek, SeekFrom},
    path::Path,
};

/// Upper bound on one decoded frame, counted as RGBA16.
pub const MAX_DECODED_BYTES: u64 = 512 * 1024 * 1024;

/// Pixels converted to RGBA16 at a time while hashing.
const HASH_STRIP_PIXELS: u32 = 256 * 1024;

/// Far beyond any real document scan; only stops files whose page list is garbage.
const MAX_TIFF_PAGES: usize = 10_000;

/// File extensions supported natively (zero external C dependencies).
pub const SUPPORTED_EXTENSIONS: &[&str] = &[
    "jpg", "jpeg", "jpe", "jfif", "png", "apng", "gif", "webp", "bmp", "tif", "tiff", "avif",
    "heic", "heif", "hif",
];

pub fn is_supported_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|ext| {
            let lower = ext.to_ascii_lowercase();
            SUPPORTED_EXTENSIONS.iter().any(|&s| s == lower)
        })
        .unwrap_or(false)
}

/// Fingerprint of a canonical RGBA16 frame sequence with orientation already applied.
/// Hashed layout: repeated `[width: u32 LE][height: u32 LE][rgba16 pixels LE...]`.
/// Everything else (timing, colour profile, metadata, file format) only counts on request, see
/// `fingerprint_image`.
#[derive(Debug, Clone)]
pub struct ImageFingerprint {
    /// Size of the first frame.
    pub width: u32,
    pub height: u32,
    pub frame_count: u32,
    pub hash: blake3::Hash,
}

struct FrameHasher {
    width: u32,
    height: u32,
    frame_count: u32,
    hasher: blake3::Hasher,
    bytes: Vec<u8>,
    /// Compare RGB values stored under full transparency.
    hidden_colors: bool,
    delays: blake3::Hasher,
}

impl FrameHasher {
    fn new(hidden_colors: bool) -> Self {
        Self {
            width: 0,
            height: 0,
            frame_count: 0,
            hasher: blake3::Hasher::new(),
            bytes: Vec::new(),
            hidden_colors,
            delays: blake3::Hasher::new(),
        }
    }

    /// Feed a frame strip by strip, so the RGBA16 form never exists in memory as a whole.
    fn push(&mut self, image: &DynamicImage) {
        let (w, h) = (image.width(), image.height());
        if self.frame_count == 0 {
            self.width = w;
            self.height = h;
        }
        self.frame_count += 1;
        self.hasher.update(&w.to_le_bytes());
        self.hasher.update(&h.to_le_bytes());

        let rows = (HASH_STRIP_PIXELS / w).max(1);
        let mut y = 0;
        while y < h {
            let count = rows.min(h - y);
            let strip = image.crop_imm(0, y, w, count).into_rgba16();
            self.bytes.clear();
            for pixel in strip.as_raw().chunks_exact(4) {
                let mut le = [0u8; 8];
                // RGB under full transparency is invisible; leave it zero so identical cutouts match.
                if pixel[3] != 0 || self.hidden_colors {
                    for (out, sample) in le.chunks_exact_mut(2).zip(pixel) {
                        out.copy_from_slice(&sample.to_le_bytes());
                    }
                }
                self.bytes.extend_from_slice(&le);
            }
            self.hasher.update(&self.bytes);
            y += count;
        }
    }

    fn finish(self) -> ImageFingerprint {
        ImageFingerprint {
            width: self.width,
            height: self.height,
            frame_count: self.frame_count,
            hash: self.hasher.finalize(),
        }
    }
}

fn ensure_frame_size(w: u32, h: u32) -> Result<()> {
    ensure!(w > 0 && h > 0, "Image has zero dimension");
    let bytes = (u64::from(w) * u64::from(h)).checked_mul(8);
    ensure!(
        bytes.is_some_and(|b| b <= MAX_DECODED_BYTES),
        "Decoded image exceeds 512 MiB memory limit"
    );
    Ok(())
}

fn png_data_url(image: DynamicImage) -> Result<String> {
    let mut png_bytes = Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(image.into_rgba8()).write_to(&mut png_bytes, ImageFormat::Png)?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(png_bytes.into_inner());
    Ok(format!("data:image/png;base64,{encoded}"))
}

/// Encode the first frame as a bounded PNG data URL preserving aspect ratio.
pub fn preview_data_url(path: &Path, max_w: u32, max_h: u32) -> Result<String> {
    png_data_url(decode_first_frame(path)?.thumbnail(max_w, max_h))
}

/// Encode the first frame as a geometrically centered square PNG thumbnail.
pub fn square_thumbnail_data_url(path: &Path, size: u32) -> Result<String> {
    png_data_url(decode_first_frame(path)?.resize_to_fill(
        size,
        size,
        image::imageops::FilterType::Triangle,
    ))
}

/// Detect ISOBMFF HEIC/HEIF/AVIF containers via the `ftyp` magic box.
pub fn is_heif_or_avif_magic(path: &Path) -> bool {
    let Ok(mut file) = File::open(path) else {
        return false;
    };
    let mut head = [0u8; 16];
    let mut n = 0usize;
    while n < head.len() {
        match file.read(&mut head[n..]) {
            Ok(0) => break,
            Ok(k) => n += k,
            Err(_) => return false,
        }
    }
    n >= 12
        && &head[4..8] == b"ftyp"
        && matches!(
            heifer::check_file_type(&head[..n]),
            heifer::FileTypeResult::Supported | heifer::FileTypeResult::MayBe
        )
}

/// `image` does not recognise the 64-bit TIFF variant by its magic number.
fn is_big_tiff(path: &Path) -> bool {
    let mut magic = [0u8; 4];
    File::open(path)
        .and_then(|mut file| file.read_exact(&mut magic))
        .is_ok_and(|()| matches!(&magic, b"II\x2b\0" | b"MM\0\x2b"))
}

/// Read width and height from image headers without decoding full pixel data.
pub fn read_image_dimensions(path: &Path) -> (u32, u32) {
    if is_heif_or_avif_magic(path) {
        return open_buf(path)
            .ok()
            .and_then(|buf| heifer::read_info_reader(buf).ok())
            .map(|info| (info.width, info.height))
            .unwrap_or((0, 0));
    }
    if is_big_tiff(path) {
        return open_buf(path)
            .ok()
            .and_then(|buf| image::codecs::tiff::TiffDecoder::new(buf).ok())
            .map(|decoder| decoder.dimensions())
            .unwrap_or((0, 0));
    }
    open_buf(path)
        .ok()
        .and_then(|buf| ImageReader::new(buf).with_guessed_format().ok())
        .and_then(|reader| reader.into_dimensions().ok())
        .unwrap_or((0, 0))
}

/// Receives each decoded frame with its display time in microseconds (0 for stills); returning `false` stops decoding.
type FrameSink<'a> = &'a mut dyn FnMut(DynamicImage, u64) -> Result<bool>;

/// Convert to a 16-bit image in place, scaling 8/10/12-bit samples to the full range.
fn heif_frame(img: heifer::Image) -> Result<DynamicImage> {
    let (w, h) = (img.width, img.height);
    ensure_frame_size(w, h)?;
    let max = u32::from(img.max_value().max(1));
    let mut data = img.data;
    ensure!(
        data.len() == w as usize * h as usize * 4,
        "Corrupt HEIF/AVIF frame buffer"
    );
    for sample in &mut data {
        *sample = ((u32::from(*sample) * 65535 + max / 2) / max) as u16;
    }
    ImageBuffer::from_raw(w, h, data)
        .map(DynamicImage::ImageRgba16)
        .ok_or_else(|| anyhow!("Corrupt HEIF/AVIF frame buffer"))
}

fn visit_heif_or_avif(path: &Path, sink: FrameSink) -> Result<()> {
    let opts = heifer::Options::new()
        .with_max_threads(1)
        .with_max_pixels(MAX_DECODED_BYTES / 8);

    if let Ok(Some(sequence)) = heifer::read_sequence_reader(open_buf(path)?) {
        let frames = heifer::decode_sequence_reader_with_options(open_buf(path)?, &opts)
            .map_err(|e| anyhow!("HEIF/AVIF sequence decode failed: {e}"))?;
        for (index, frame) in frames.enumerate() {
            let delay = sequence.frames.get(index).map_or(0.0, |f| f.duration);
            let frame = frame.map_err(|e| anyhow!("HEIF/AVIF frame decode failed: {e}"))?;
            if !sink(heif_frame(frame)?, (delay * 1e6).round() as u64)? {
                break;
            }
        }
    } else {
        let info = heifer::read_info_reader(open_buf(path)?)
            .map_err(|e| anyhow!("HEIF/AVIF header read failed: {e}"))?;
        ensure_frame_size(info.width, info.height)?;
        let img = heifer::decode_reader_with_options(open_buf(path)?, &opts)
            .map_err(|e| anyhow!("HEIF/AVIF decode failed: {e}"))?;
        sink(heif_frame(img)?, 0)?;
    }
    Ok(())
}

fn open_buf(path: &Path) -> Result<BufReader<File>> {
    Ok(BufReader::new(File::open(path)?))
}

fn visit_animation<'a, D: AnimationDecoder<'a>>(
    decoder: D,
    orientation: Orientation,
    sink: FrameSink,
) -> Result<()> {
    for frame_result in decoder.into_frames() {
        let frame = frame_result?;
        let (numer, denom) = frame.delay().numer_denom_ms();
        let delay = u64::from(numer) * 1000 / u64::from(denom.max(1));
        let mut frame = DynamicImage::ImageRgba8(frame.into_buffer());
        frame.apply_orientation(orientation);
        if !sink(frame, delay)? {
            break;
        }
    }
    Ok(())
}

fn decode_still<D: ImageDecoder>(mut decoder: D) -> Result<DynamicImage> {
    let (w, h) = decoder.dimensions();
    ensure_frame_size(w, h)?;
    let mut limits = Limits::default();
    limits.max_alloc = Some(MAX_DECODED_BYTES);
    decoder.set_limits(limits)?;
    let orientation = decoder.orientation()?;
    let mut img = DynamicImage::from_decoder(decoder)?;
    img.apply_orientation(orientation);
    Ok(img)
}

/// Presents one page of a multi-page TIFF as if it were the only one, by overlaying the header
/// field that points at the first page. (`image` always decodes just the first page.)
struct TiffPageReader<R> {
    inner: R,
    position: u64,
    header: [u8; 16],
    header_len: u64,
}

impl<R: Read + Seek> Read for TiffPageReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.position < self.header_len {
            let rest = &self.header[self.position as usize..self.header_len as usize];
            let n = rest.len().min(buf.len());
            buf[..n].copy_from_slice(&rest[..n]);
            self.position += n as u64;
            self.inner.seek(SeekFrom::Start(self.position))?;
            return Ok(n);
        }
        let n = self.inner.read(buf)?;
        self.position += n as u64;
        Ok(n)
    }
}

impl<R: Read + Seek> Seek for TiffPageReader<R> {
    fn seek(&mut self, target: SeekFrom) -> std::io::Result<u64> {
        self.position = self.inner.seek(target)?;
        Ok(self.position)
    }
}

struct TiffPages {
    header: [u8; 16],
    header_len: u64,
    little_endian: bool,
    offsets: Vec<u64>,
}

impl TiffPages {
    /// Follow the page chain, leaving out reduced-resolution copies of other pages.
    fn read(reader: &mut (impl Read + Seek)) -> Result<Self> {
        let mut header = [0u8; 16];
        reader.read_exact(&mut header[..8])?;
        let little_endian = match &header[..2] {
            b"II" => true,
            b"MM" => false,
            _ => bail!("Invalid TIFF header"),
        };
        let uint = |bytes: &[u8]| {
            let fold = |acc: u64, b: &u8| acc << 8 | u64::from(*b);
            if little_endian {
                bytes.iter().rev().fold(0, fold)
            } else {
                bytes.iter().fold(0, fold)
            }
        };
        // BigTIFF widens counts and offsets to 64 bits.
        let (big, header_len) = match uint(&header[2..4]) {
            42 => (false, 8u64),
            43 => {
                reader.read_exact(&mut header[8..16])?;
                (true, 16u64)
            }
            _ => bail!("Invalid TIFF header"),
        };
        let (count_len, entry_len, offset_len) = if big { (8, 20, 8) } else { (2, 12, 4) };

        let mut offsets = Vec::new();
        let mut seen = HashSet::new();
        let mut next = uint(&header[header_len as usize - offset_len..header_len as usize]);
        while next != 0 {
            ensure!(
                seen.insert(next) && seen.len() <= MAX_TIFF_PAGES,
                "Corrupt TIFF page list"
            );
            reader.seek(SeekFrom::Start(next))?;
            let mut buf = [0u8; 20];
            reader.read_exact(&mut buf[..count_len])?;
            let entries = uint(&buf[..count_len]);
            ensure!(entries <= 65_535, "Corrupt TIFF page list");

            let mut reduced = false;
            for _ in 0..entries {
                reader.read_exact(&mut buf[..entry_len])?;
                // NewSubfileType (254, LONG): bit 0 marks a reduced-resolution copy.
                if uint(&buf[..2]) == 254 && uint(&buf[2..4]) == 4 {
                    let value_at = entry_len - offset_len;
                    reduced = uint(&buf[value_at..value_at + 4]) & 1 == 1;
                }
            }
            if !reduced || offsets.is_empty() {
                offsets.push(next);
            }
            reader.read_exact(&mut buf[..offset_len])?;
            next = uint(&buf[..offset_len]);
        }
        ensure!(!offsets.is_empty(), "TIFF has no pages");
        Ok(Self {
            header,
            header_len,
            little_endian,
            offsets,
        })
    }

    fn open(&self, path: &Path, offset: u64) -> Result<BufReader<TiffPageReader<File>>> {
        Ok(BufReader::new(TiffPageReader {
            inner: File::open(path)?,
            position: 0,
            header: self.header_for(offset),
            header_len: self.header_len,
        }))
    }

    fn header_for(&self, offset: u64) -> [u8; 16] {
        let mut header = self.header;
        let end = self.header_len as usize;
        if end == 16 {
            header[8..16].copy_from_slice(&if self.little_endian {
                offset.to_le_bytes()
            } else {
                offset.to_be_bytes()
            });
        } else {
            // Classic TIFF offsets were read from 32-bit fields.
            let offset = offset as u32;
            header[4..8].copy_from_slice(&if self.little_endian {
                offset.to_le_bytes()
            } else {
                offset.to_be_bytes()
            });
        }
        header
    }
}

fn visit_tiff(path: &Path, sink: FrameSink) -> Result<()> {
    let pages = TiffPages::read(&mut open_buf(path)?)?;
    for (index, &offset) in pages.offsets.iter().enumerate() {
        let reader = pages.open(path, offset)?;
        // A page that cannot be read must fail the whole file: matching on the others alone could
        // delete a document whose unread page differs.
        let page = image::codecs::tiff::TiffDecoder::new(reader)
            .map_err(anyhow::Error::from)
            .and_then(decode_still)
            .map_err(|e| anyhow!("TIFF page {} could not be decoded: {e}", index + 1))?;
        if !sink(page, 0)? {
            break;
        }
    }
    Ok(())
}

/// Decode a supported image file and hand its oriented frames (or pages) to `sink` one at a time.
fn visit_frames(path: &Path, sink: FrameSink) -> Result<()> {
    if is_heif_or_avif_magic(path) {
        return visit_heif_or_avif(path, sink);
    }
    if is_big_tiff(path) {
        return visit_tiff(path, sink);
    }

    let reader = ImageReader::new(open_buf(path)?).with_guessed_format()?;
    let format = reader
        .format()
        .ok_or_else(|| anyhow!("Unrecognized image format"))?;

    match format {
        ImageFormat::Gif => {
            let decoder = image::codecs::gif::GifDecoder::new(open_buf(path)?)?;
            let (w, h) = decoder.dimensions();
            ensure_frame_size(w, h)?;
            visit_animation(decoder, Orientation::NoTransforms, sink)?;
        }
        ImageFormat::Png => {
            let mut decoder = image::codecs::png::PngDecoder::new(open_buf(path)?)?;
            if decoder.is_apng()? {
                let ct = decoder.color_type();
                ensure!(
                    ct.bytes_per_pixel() <= ct.channel_count(),
                    "16-bit animated PNG is not supported"
                );
                let (w, h) = decoder.dimensions();
                ensure_frame_size(w, h)?;
                let orientation = decoder.orientation()?;
                visit_animation(decoder.apng()?, orientation, sink)?;
            } else {
                sink(decode_still(decoder)?, 0)?;
            }
        }
        ImageFormat::WebP => {
            let mut decoder = image::codecs::webp::WebPDecoder::new(open_buf(path)?)?;
            if decoder.has_animation() {
                let (w, h) = decoder.dimensions();
                ensure_frame_size(w, h)?;
                let orientation = decoder.orientation()?;
                visit_animation(decoder, orientation, sink)?;
            } else {
                sink(decode_still(decoder)?, 0)?;
            }
        }
        ImageFormat::Tiff => visit_tiff(path, sink)?,
        ImageFormat::Jpeg | ImageFormat::Bmp => {
            sink(decode_still(reader.into_decoder()?)?, 0)?;
        }
        other => bail!("Unsupported format in v1: {other:?}"),
    }
    Ok(())
}

/// Fingerprint every frame (or page) of an image, plus the differences named in `compare`:
/// `color_profile`, `photo_info`, `animation_timing`, `hidden_colors`, and `file_format`.
pub fn fingerprint_image(path: &Path, compare: &CompareOptions) -> Result<ImageFingerprint> {
    let mut frames = FrameHasher::new(compare.has("hidden_colors"));
    visit_frames(path, &mut |frame, delay| {
        ensure_frame_size(frame.width(), frame.height())?;
        frames.push(&frame);
        frames.delays.update(&delay.to_le_bytes());
        Ok(true)
    })?;
    ensure!(frames.frame_count > 0, "Empty image");

    let mut extras = Vec::new();
    if compare.has("animation_timing") && frames.frame_count > 1 {
        extras.push(("animation_timing", frames.delays.finalize()));
    }
    if ["color_profile", "photo_info", "file_format"].iter().any(|name| compare.has(name)) {
        let bytes = std::fs::read(path)?;
        if compare.has("color_profile") {
            extras.push(("color_profile", image_info::color_profile(path, &bytes)?));
        }
        if compare.has("photo_info") {
            extras.push(("photo_info", image_info::photo_info(&bytes)));
        }
        if compare.has("file_format") {
            extras.push(("file_format", blake3::hash(image_info::format_name(&bytes).as_bytes())));
        }
    }
    let mut result = frames.finish();
    result.hash = CompareOptions::extend_hash(result.hash, &extras);
    Ok(result)
}

/// The colour profile of every TIFF page.
pub fn tiff_color_profiles(path: &Path) -> Result<Vec<Vec<u8>>> {
    let pages = TiffPages::read(&mut open_buf(path)?)?;
    let mut profiles = Vec::new();
    for &offset in &pages.offsets {
        let mut page = image::codecs::tiff::TiffDecoder::new(pages.open(path, offset)?)?;
        profiles.push(page.icc_profile()?.unwrap_or_default());
    }
    Ok(profiles)
}

fn decode_first_frame(path: &Path) -> Result<DynamicImage> {
    let mut first = None;
    visit_frames(path, &mut |frame, _| {
        first = Some(frame);
        Ok(false)
    })?;
    first.ok_or_else(|| anyhow!("Empty image"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    fn fingerprint_image(path: &Path) -> Result<ImageFingerprint> {
        super::fingerprint_image(path, &CompareOptions::default())
    }

    #[test]
    fn distinguishes_sample_values_and_dimensions() {
        let build = |w, h, value| {
            let mut frames = FrameHasher::new(false);
            let buf: ImageBuffer<Rgba<u16>, Vec<u16>> =
                ImageBuffer::from_pixel(w, h, Rgba([value, 100, 200, 65535]));
            frames.push(&DynamicImage::ImageRgba16(buf));
            frames.finish().hash
        };
        assert_ne!(build(2, 3, 256), build(2, 3, 257));
        assert_ne!(build(2, 3, 256), build(3, 2, 256));
    }

    #[test]
    fn normalizes_fully_transparent_pixels() {
        let build = |r, g, b, a| {
            let mut frames = FrameHasher::new(false);
            let buf: ImageBuffer<Rgba<u16>, Vec<u16>> =
                ImageBuffer::from_pixel(2, 2, Rgba([r, g, b, a]));
            frames.push(&DynamicImage::ImageRgba16(buf));
            frames.finish().hash
        };
        assert_eq!(build(100, 200, 300, 0), build(5000, 6000, 7000, 0));
        assert_ne!(build(100, 200, 300, 1), build(5000, 6000, 7000, 1));
    }

    #[test]
    fn extension_check_is_case_insensitive() {
        assert!(is_supported_extension(Path::new("IMG_001.JPG")));
        assert!(is_supported_extension(Path::new("scan.TiFf")));
        assert!(is_supported_extension(Path::new("photo.heic")));
        assert!(is_supported_extension(Path::new("burst.HEIF")));
        assert!(is_supported_extension(Path::new("raw.hif")));
        assert!(is_supported_extension(Path::new("hero.AVIF")));
        assert!(!is_supported_extension(Path::new("notes.txt")));
        assert!(!is_supported_extension(Path::new("no_extension")));
    }

    #[test]
    fn decodes_heic_and_avif_and_matches_identical_png_pixels() {
        let dir = tempfile::tempdir().unwrap();
        let (w, h) = (16u32, 16u32);
        let mut rgba = Vec::with_capacity((w * h * 4) as usize);
        for y in 0..h {
            for x in 0..w {
                if x == 0 && y == 0 {
                    // Fully transparent pixel with non-zero RGB to verify alpha normalization.
                    rgba.extend_from_slice(&[12, 34, 56, 0]);
                } else {
                    let r = ((x * 16) % 256) as u8;
                    let g = ((y * 16) % 256) as u8;
                    let b = (((x + y) * 8) % 256) as u8;
                    rgba.extend_from_slice(&[r, g, b, 255]);
                }
            }
        }

        let png_path = dir.path().join("sample.png");
        image::RgbaImage::from_raw(w, h, rgba.clone())
            .unwrap()
            .save(&png_path)
            .unwrap();

        let heic_bytes = heifer::encode_rgba8(
            w,
            h,
            &rgba,
            &heifer::EncodeOptions::new()
                .with_codec(heifer::EncodeCodec::Hevc)
                .with_format(heifer::EncodeFormat::Lossless)
                .with_max_threads(1),
        )
        .unwrap();
        let heic_path = dir.path().join("sample.heic");
        std::fs::write(&heic_path, &heic_bytes).unwrap();

        let avif_bytes = heifer::encode_rgba8(
            w,
            h,
            &rgba,
            &heifer::EncodeOptions::new()
                .with_codec(heifer::EncodeCodec::Av1)
                .with_format(heifer::EncodeFormat::Lossless)
                .with_max_threads(1),
        )
        .unwrap();
        let avif_path = dir.path().join("sample.avif");
        std::fs::write(&avif_path, &avif_bytes).unwrap();

        assert_eq!(read_image_dimensions(&png_path), (w, h));
        assert_eq!(read_image_dimensions(&heic_path), (w, h));
        assert_eq!(read_image_dimensions(&avif_path), (w, h));

        let png = fingerprint_image(&png_path).unwrap();
        let heic = fingerprint_image(&heic_path).unwrap();
        let avif = fingerprint_image(&avif_path).unwrap();

        assert_eq!(png.hash, heic.hash, "HEIC lossless pixels should match PNG");
        assert_eq!(png.hash, avif.hash, "AVIF lossless pixels should match PNG");

        for path in [&heic_path, &avif_path] {
            for url in [
                preview_data_url(path, 128, 128).unwrap(),
                square_thumbnail_data_url(path, 64).unwrap(),
            ] {
                assert!(url.starts_with("data:image/png;base64,"));
            }
        }
    }

    #[test]
    fn strips_hash_the_same_as_the_whole_image() {
        let (w, h) = (700u32, 900u32); // more than one strip
        let img = image::RgbImage::from_fn(w, h, |x, y| {
            image::Rgb([x as u8, y as u8, (x * y) as u8])
        });
        let mut whole = Vec::new();
        whole.extend_from_slice(&w.to_le_bytes());
        whole.extend_from_slice(&h.to_le_bytes());
        for sample in DynamicImage::ImageRgb8(img.clone()).into_rgba16().into_raw() {
            whole.extend_from_slice(&sample.to_le_bytes());
        }
        let mut frames = FrameHasher::new(false);
        frames.push(&DynamicImage::ImageRgb8(img));
        assert_eq!(frames.finish().hash, blake3::hash(&whole));
    }

    /// Grayscale TIFF with one 2x2 page per entry: `(pixels, NewSubfileType)`.
    fn tiff(pages: &[([u8; 4], u32)], big: bool, little: bool, looped: bool) -> Vec<u8> {
        let num = |value: u64, len: usize| -> Vec<u8> {
            if little {
                value.to_le_bytes()[..len].to_vec()
            } else {
                value.to_be_bytes()[8 - len..].to_vec()
            }
        };
        let (offset_len, count_len) = if big { (8, 8) } else { (4, 2) };
        let mut out = if little { b"II".to_vec() } else { b"MM".to_vec() };
        out.extend(num(if big { 43 } else { 42 }, 2));
        if big {
            out.extend(num(8, 2));
            out.extend(num(0, 2));
        }
        let header_len = out.len() + offset_len;
        let entry_len = 4 + 2 * offset_len;
        let page_len = 4 + count_len + 10 * entry_len + offset_len;
        out.extend(num(header_len as u64 + 4, offset_len));
        for (i, (pixels, subfile)) in pages.iter().enumerate() {
            let start = out.len();
            assert_eq!(start, header_len + i * page_len);
            out.extend(pixels);
            out.extend(num(10, count_len));
            for (tag, kind, value) in [
                (254, 4, *subfile),
                (256, 3, 2),
                (257, 3, 2),
                (258, 3, 8),
                (259, 3, 1),
                (262, 3, 1),
                (273, 4, start as u32),
                (277, 3, 1),
                (278, 3, 2),
                (279, 4, 4),
            ] {
                out.extend(num(tag, 2));
                out.extend(num(kind, 2));
                out.extend(num(1, offset_len));
                let mut field = num(value.into(), if kind == 3 { 2 } else { 4 });
                field.resize(offset_len, 0);
                out.extend(field);
            }
            let next = if i + 1 < pages.len() {
                start + page_len + 4
            } else if looped {
                header_len + 4
            } else {
                0
            };
            out.extend(num(next as u64, offset_len));
        }
        out
    }

    #[test]
    fn every_tiff_page_counts() {
        let dir = tempfile::tempdir().unwrap();
        let file = |name: &str, bytes: Vec<u8>| {
            let path = dir.path().join(name);
            std::fs::write(&path, bytes).unwrap();
            path
        };
        let (one, two, three) = ([1, 2, 3, 4], [5, 6, 7, 8], [5, 6, 7, 9]);
        let base = fingerprint_image(&file(
            "a.tif",
            tiff(&[(one, 0), (two, 0)], false, true, false),
        ))
        .unwrap();
        assert_eq!((base.frame_count, base.width, base.height), (2, 2, 2));

        for (i, (big, little)) in [(false, false), (true, true), (true, false)].iter().enumerate() {
            let same = file(
                &format!("same{i}.tif"),
                tiff(&[(one, 0), (two, 0)], *big, *little, false),
            );
            assert_eq!(fingerprint_image(&same).unwrap().hash, base.hash);
        }

        let other = file("b.tif", tiff(&[(one, 0), (three, 0)], false, true, false));
        assert_ne!(fingerprint_image(&other).unwrap().hash, base.hash);
        let single = file("c.tif", tiff(&[(one, 0)], false, true, false));
        assert_ne!(fingerprint_image(&single).unwrap().hash, base.hash);

        // An embedded low-resolution copy is not a page of its own.
        let with_thumb = file(
            "d.tif",
            tiff(&[(one, 0), (three, 1), (two, 0)], false, true, false),
        );
        assert_eq!(fingerprint_image(&with_thumb).unwrap().hash, base.hash);

        let looped = file("e.tif", tiff(&[(one, 0), (two, 0)], false, true, true));
        assert!(fingerprint_image(&looped).is_err());
        let mut cut = tiff(&[(one, 0), (two, 0)], false, true, false);
        cut.truncate(cut.len() - 20);
        assert!(fingerprint_image(&file("f.tif", cut)).is_err());
        assert!(preview_data_url(&other, 64, 64).is_ok());
    }
}
