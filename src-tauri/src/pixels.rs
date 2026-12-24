use anyhow::{anyhow, ensure, Result};
use base64::Engine;
use image::{
    metadata::Orientation, AnimationDecoder, DynamicImage, ImageDecoder, ImageFormat, ImageReader,
};
use std::{
    fs::File,
    io::{BufReader, Cursor, Read},
    path::Path,
};

/// Upper bound on decoded RGBA16 pixel data held in memory per image.
pub const MAX_DECODED_BYTES: u64 = 512 * 1024 * 1024;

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

/// Canonical RGBA16 frame sequence with orientation already applied.
/// Layout: repeated `[width: u32 LE][height: u32 LE][rgba16 pixels LE...]`.
/// Playback timing is intentionally excluded so identical frame sequences match.
#[derive(Debug, Clone)]
pub struct DecodedImage {
    pub width: u32,
    pub height: u32,
    pub frame_count: u32,
    pub data: Vec<u8>,
}

impl DecodedImage {
    fn new() -> Self {
        Self {
            width: 0,
            height: 0,
            frame_count: 0,
            data: Vec::new(),
        }
    }

    fn push_frame(&mut self, image: DynamicImage) -> Result<()> {
        let (w, h) = (image.width(), image.height());
        ensure!(w > 0 && h > 0, "Image has zero dimension");

        let pixel_bytes = (w as u64)
            .checked_mul(h as u64)
            .and_then(|px| px.checked_mul(8))
            .ok_or_else(|| anyhow!("Image dimensions overflow memory budget"))?;
        let frame_total = pixel_bytes
            .checked_add(8)
            .ok_or_else(|| anyhow!("Image frame size overflow"))?;
        let next_len = (self.data.len() as u64)
            .checked_add(frame_total)
            .ok_or_else(|| anyhow!("Decoded image size overflow"))?;
        ensure!(
            next_len <= MAX_DECODED_BYTES,
            "Decoded image exceeds 512 MiB memory limit"
        );

        if self.frame_count == 0 {
            self.width = w;
            self.height = h;
        }
        self.frame_count += 1;

        self.data.reserve(frame_total as usize);
        self.data.extend_from_slice(&w.to_le_bytes());
        self.data.extend_from_slice(&h.to_le_bytes());
        let raw = image.into_rgba16().into_raw();
        for pixel in raw.chunks_exact(4) {
            if pixel[3] == 0 {
                // Zero invisible RGB channels under full transparency so identical cutouts match.
                self.data.extend_from_slice(&[0u8; 8]);
            } else {
                for &sample in pixel {
                    self.data.extend_from_slice(&sample.to_le_bytes());
                }
            }
        }
        Ok(())
    }

    fn push_heif_frame(&mut self, img: heifer::Image) -> Result<()> {
        let (w, h) = (img.width, img.height);
        ensure!(w > 0 && h > 0, "Image has zero dimension");

        let pixel_bytes = (w as u64)
            .checked_mul(h as u64)
            .and_then(|px| px.checked_mul(8))
            .ok_or_else(|| anyhow!("Image dimensions overflow memory budget"))?;
        let frame_total = pixel_bytes
            .checked_add(8)
            .ok_or_else(|| anyhow!("Image frame size overflow"))?;
        let next_len = (self.data.len() as u64)
            .checked_add(frame_total)
            .ok_or_else(|| anyhow!("Decoded image size overflow"))?;
        ensure!(
            next_len <= MAX_DECODED_BYTES,
            "Decoded image exceeds 512 MiB memory limit"
        );

        let expected_samples = (w as usize)
            .checked_mul(h as usize)
            .and_then(|px| px.checked_mul(4))
            .ok_or_else(|| anyhow!("Image dimensions overflow sample buffer"))?;
        ensure!(
            img.data.len() == expected_samples,
            "Corrupt HEIF/AVIF frame buffer"
        );

        if self.frame_count == 0 {
            self.width = w;
            self.height = h;
        }
        self.frame_count += 1;

        let max = u32::from(img.max_value().max(1));
        self.data.reserve(frame_total as usize);
        self.data.extend_from_slice(&w.to_le_bytes());
        self.data.extend_from_slice(&h.to_le_bytes());
        for pixel in img.data.chunks_exact(4) {
            if pixel[3] == 0 {
                // Zero invisible RGB channels under full transparency so identical cutouts match.
                self.data.extend_from_slice(&[0u8; 8]);
            } else {
                for &sample in pixel {
                    let scaled = ((u32::from(sample) * 65535 + max / 2) / max) as u16;
                    self.data.extend_from_slice(&scaled.to_le_bytes());
                }
            }
        }
        Ok(())
    }

    pub fn hash(&self) -> blake3::Hash {
        blake3::hash(&self.data)
    }

    /// Encode the first frame as a bounded PNG data URL preserving aspect ratio.
    pub fn first_frame_thumbnail(&self, max_w: u32, max_h: u32) -> Result<String> {
        ensure!(self.frame_count > 0, "Empty image");
        let byte_len = (self.width as usize)
            .checked_mul(self.height as usize)
            .and_then(|px| px.checked_mul(8))
            .ok_or_else(|| anyhow!("Thumbnail dimensions overflow"))?;
        ensure!(self.data.len() >= 8 + byte_len, "Corrupt frame buffer");

        // Downsample little-endian u16 samples to 8-bit by taking the high byte.
        let rgba8: Vec<u8> = self.data[8..8 + byte_len]
            .chunks_exact(2)
            .map(|pair| pair[1])
            .collect();
        let buffer = image::RgbaImage::from_raw(self.width, self.height, rgba8)
            .ok_or_else(|| anyhow!("Failed to construct preview image"))?;

        let mut png_bytes = Cursor::new(Vec::new());
        DynamicImage::ImageRgba8(buffer)
            .thumbnail(max_w, max_h)
            .write_to(&mut png_bytes, ImageFormat::Png)?;
        let encoded = base64::engine::general_purpose::STANDARD.encode(png_bytes.into_inner());
        Ok(format!("data:image/png;base64,{encoded}"))
    }

    /// Encode the first frame as a geometrically centered square PNG thumbnail.
    pub fn first_frame_square_thumbnail(&self, size: u32) -> Result<String> {
        ensure!(self.frame_count > 0, "Empty image");
        let byte_len = (self.width as usize)
            .checked_mul(self.height as usize)
            .and_then(|px| px.checked_mul(8))
            .ok_or_else(|| anyhow!("Thumbnail dimensions overflow"))?;
        ensure!(self.data.len() >= 8 + byte_len, "Corrupt frame buffer");

        let rgba8: Vec<u8> = self.data[8..8 + byte_len]
            .chunks_exact(2)
            .map(|pair| pair[1])
            .collect();
        let buffer = image::RgbaImage::from_raw(self.width, self.height, rgba8)
            .ok_or_else(|| anyhow!("Failed to construct thumbnail image"))?;

        let mut png_bytes = Cursor::new(Vec::new());
        DynamicImage::ImageRgba8(buffer)
            .resize_to_fill(size, size, image::imageops::FilterType::Triangle)
            .write_to(&mut png_bytes, ImageFormat::Png)?;
        let encoded = base64::engine::general_purpose::STANDARD.encode(png_bytes.into_inner());
        Ok(format!("data:image/png;base64,{encoded}"))
    }
}

/// Detect ISOBMFF HEIC/HEIF/AVIF containers via the `ftyp` magic box.
fn is_heif_or_avif_magic(path: &Path) -> bool {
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

/// Read width and height from image headers without decoding full pixel data.
pub fn read_image_dimensions(path: &Path) -> (u32, u32) {
    if is_heif_or_avif_magic(path) {
        return open_buf(path)
            .ok()
            .and_then(|buf| heifer::read_info_reader(buf).ok())
            .map(|info| (info.width, info.height))
            .unwrap_or((0, 0));
    }
    open_buf(path)
        .ok()
        .and_then(|buf| ImageReader::new(buf).with_guessed_format().ok())
        .and_then(|reader| reader.into_dimensions().ok())
        .unwrap_or((0, 0))
}

fn decode_heif_or_avif(path: &Path) -> Result<DecodedImage> {
    let opts = heifer::Options::new()
        .with_max_threads(1)
        .with_max_pixels(MAX_DECODED_BYTES / 8);
    let mut out = DecodedImage::new();

    if matches!(heifer::read_sequence_reader(open_buf(path)?), Ok(Some(_))) {
        let frames = heifer::decode_sequence_reader_with_options(open_buf(path)?, &opts)
            .map_err(|e| anyhow!("HEIF/AVIF sequence decode failed: {e}"))?;
        for frame in frames {
            out.push_heif_frame(frame.map_err(|e| anyhow!("HEIF/AVIF frame decode failed: {e}"))?)?;
        }
    } else {
        let info = heifer::read_info_reader(open_buf(path)?)
            .map_err(|e| anyhow!("HEIF/AVIF header read failed: {e}"))?;
        let frame_bytes = (info.width as u64)
            .checked_mul(info.height as u64)
            .and_then(|px| px.checked_mul(8))
            .and_then(|b| b.checked_add(8))
            .ok_or_else(|| anyhow!("Image dimensions overflow memory budget"))?;
        ensure!(
            frame_bytes <= MAX_DECODED_BYTES,
            "Decoded image exceeds 512 MiB memory limit"
        );
        let img = heifer::decode_reader_with_options(open_buf(path)?, &opts)
            .map_err(|e| anyhow!("HEIF/AVIF decode failed: {e}"))?;
        out.push_heif_frame(img)?;
    }

    ensure!(out.frame_count > 0 && !out.data.is_empty(), "Empty image");
    Ok(out)
}

fn open_buf(path: &Path) -> Result<BufReader<File>> {
    Ok(BufReader::new(File::open(path)?))
}

fn decode_frames<'a, D: AnimationDecoder<'a>>(
    decoder: D,
    orientation: Orientation,
    out: &mut DecodedImage,
) -> Result<()> {
    for frame_result in decoder.into_frames() {
        let mut frame = DynamicImage::ImageRgba8(frame_result?.into_buffer());
        frame.apply_orientation(orientation);
        out.push_frame(frame)?;
    }
    Ok(())
}

/// Decode a supported image file into an oriented RGBA16 frame sequence.
pub fn decode_image(path: &Path) -> Result<DecodedImage> {
    if is_heif_or_avif_magic(path) {
        return decode_heif_or_avif(path);
    }

    let reader = ImageReader::new(open_buf(path)?).with_guessed_format()?;
    let format = reader
        .format()
        .ok_or_else(|| anyhow!("Unrecognized image format"))?;

    let mut out = DecodedImage::new();

    match format {
        ImageFormat::Gif => {
            let decoder = image::codecs::gif::GifDecoder::new(open_buf(path)?)?;
            decode_frames(decoder, Orientation::NoTransforms, &mut out)?;
        }
        ImageFormat::Png => {
            let mut decoder = image::codecs::png::PngDecoder::new(open_buf(path)?)?;
            let orientation = decoder.orientation()?;
            if decoder.is_apng()? {
                let ct = decoder.color_type();
                ensure!(
                    ct.bytes_per_pixel() <= ct.channel_count(),
                    "16-bit animated PNG is not supported"
                );
                decode_frames(decoder.apng()?, orientation, &mut out)?;
            } else {
                let mut img = DynamicImage::from_decoder(decoder)?;
                img.apply_orientation(orientation);
                out.push_frame(img)?;
            }
        }
        ImageFormat::WebP => {
            let mut decoder = image::codecs::webp::WebPDecoder::new(open_buf(path)?)?;
            let orientation = decoder.orientation()?;
            if decoder.has_animation() {
                decode_frames(decoder, orientation, &mut out)?;
            } else {
                let mut img = DynamicImage::from_decoder(decoder)?;
                img.apply_orientation(orientation);
                out.push_frame(img)?;
            }
        }
        ImageFormat::Jpeg | ImageFormat::Bmp | ImageFormat::Tiff => {
            let mut decoder = reader.into_decoder()?;
            let orientation = decoder.orientation()?;
            let mut img = DynamicImage::from_decoder(decoder)?;
            img.apply_orientation(orientation);
            out.push_frame(img)?;
        }
        other => {
            return Err(anyhow!("Unsupported format in v1: {other:?}"));
        }
    }

    ensure!(out.frame_count > 0 && !out.data.is_empty(), "Empty image");
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageBuffer, Rgba};

    #[test]
    fn distinguishes_sample_values_and_dimensions() {
        let build = |w, h, value| {
            let mut img = DecodedImage::new();
            let buf: ImageBuffer<Rgba<u16>, Vec<u16>> =
                ImageBuffer::from_pixel(w, h, Rgba([value, 100, 200, 65535]));
            img.push_frame(DynamicImage::ImageRgba16(buf)).unwrap();
            img.data
        };
        assert_ne!(build(2, 3, 256), build(2, 3, 257));
        assert_ne!(build(2, 3, 256), build(3, 2, 256));
    }

    #[test]
    fn normalizes_fully_transparent_pixels() {
        let build = |r, g, b, a| {
            let mut img = DecodedImage::new();
            let buf: ImageBuffer<Rgba<u16>, Vec<u16>> =
                ImageBuffer::from_pixel(2, 2, Rgba([r, g, b, a]));
            img.push_frame(DynamicImage::ImageRgba16(buf)).unwrap();
            img.data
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

        let png = decode_image(&png_path).unwrap();
        let heic = decode_image(&heic_path).unwrap();
        let avif = decode_image(&avif_path).unwrap();

        assert_eq!(png.hash(), heic.hash(), "HEIC lossless pixels should match PNG");
        assert_eq!(png.hash(), avif.hash(), "AVIF lossless pixels should match PNG");

        assert!(heic
            .first_frame_thumbnail(128, 128)
            .unwrap()
            .starts_with("data:image/png;base64,"));
        assert!(heic
            .first_frame_square_thumbnail(64)
            .unwrap()
            .starts_with("data:image/png;base64,"));
        assert!(avif
            .first_frame_thumbnail(128, 128)
            .unwrap()
            .starts_with("data:image/png;base64,"));
        assert!(avif
            .first_frame_square_thumbnail(64)
            .unwrap()
            .starts_with("data:image/png;base64,"));
    }
}
