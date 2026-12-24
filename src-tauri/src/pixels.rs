use anyhow::{anyhow, ensure, Result};
use base64::Engine;
use image::{
    metadata::Orientation, AnimationDecoder, DynamicImage, ImageDecoder, ImageFormat, ImageReader,
};
use std::{
    fs::File,
    io::{BufReader, Cursor},
    path::Path,
};

/// Upper bound on decoded RGBA16 pixel data held in memory per image.
pub const MAX_DECODED_BYTES: u64 = 512 * 1024 * 1024;

/// File extensions supported natively in v1 (zero external dependencies).
pub const SUPPORTED_EXTENSIONS: &[&str] = &[
    "jpg", "jpeg", "jpe", "jfif", "png", "apng", "gif", "webp", "bmp", "tif", "tiff",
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

/// Read width and height from image headers without decoding full pixel data.
pub fn read_image_dimensions(path: &Path) -> (u32, u32) {
    open_buf(path)
        .ok()
        .and_then(|buf| ImageReader::new(buf).with_guessed_format().ok())
        .and_then(|reader| reader.into_dimensions().ok())
        .unwrap_or((0, 0))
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
        assert!(!is_supported_extension(Path::new("notes.txt")));
        assert!(!is_supported_extension(Path::new("no_extension")));
    }
}
