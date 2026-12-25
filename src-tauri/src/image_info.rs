//! What an image file says besides its pixels: colour profile, photo information, and file format.
//! Only read when the user asked to compare it.
//!
//! Anything that cannot be read reliably falls back to the bytes of the whole file, so a doubtful
//! case keeps files apart instead of offering them for removal.

use crate::pixels::tiff_color_profiles;
use anyhow::Result;
use image::{ImageDecoder, ImageReader};
use std::{collections::BTreeSet, io::Cursor, path::Path};

type Item = (&'static str, Vec<u8>);

fn is_isobmff(bytes: &[u8]) -> bool {
    bytes.get(4..8) == Some(b"ftyp")
}

fn is_tiff(bytes: &[u8]) -> bool {
    matches!(
        bytes.get(..4),
        Some(b"II\x2a\0" | b"MM\0\x2a" | b"II\x2b\0" | b"MM\0\x2b")
    )
}

/// Format by content, since extensions are often wrong.
pub fn format_name(bytes: &[u8]) -> &'static str {
    if is_isobmff(bytes) {
        let avif = matches!(bytes.get(8..12), Some(b"avif" | b"avis"));
        return if avif { "avif" } else { "heif" };
    }
    match bytes {
        [0xff, 0xd8, ..] => "jpeg",
        [0x89, b'P', b'N', b'G', ..] => "png",
        [b'G', b'I', b'F', ..] => "gif",
        [b'R', b'I', b'F', b'F', ..] => "webp",
        [b'B', b'M', ..] => "bmp",
        _ if is_tiff(bytes) => "tiff",
        _ => "",
    }
}

fn hash_items(mut items: Vec<Item>) -> blake3::Hash {
    // Programs store the same information in different orders.
    items.sort();
    let mut hasher = blake3::Hasher::new();
    for (kind, data) in &items {
        hasher.update(kind.as_bytes());
        hasher.update(&(data.len() as u64).to_le_bytes());
        hasher.update(data);
    }
    hasher.finalize()
}

/// Colour signalled by code points instead of a profile. Plain sRGB says nothing new.
fn coded_color(primaries: u16, transfer: u16) -> Option<Item> {
    let standard = matches!(primaries, 1 | 2) && matches!(transfer, 1 | 2 | 6 | 13);
    (!standard).then(|| ("cicp", vec![primaries as u8, transfer as u8]))
}

/// `colr` boxes of a HEIC/AVIF file, found by signature.
fn isobmff_color(bytes: &[u8]) -> Vec<Item> {
    let mut items = Vec::new();
    for at in 4..bytes.len().saturating_sub(12) {
        if &bytes[at..at + 4] != b"colr" {
            continue;
        }
        let size = u32::from_be_bytes(bytes[at - 4..at].try_into().unwrap()) as usize;
        let item = match &bytes[at + 4..at + 8] {
            b"nclx" => coded_color(
                u16::from_be_bytes([bytes[at + 8], bytes[at + 9]]),
                u16::from_be_bytes([bytes[at + 10], bytes[at + 11]]),
            ),
            b"prof" | b"rICC" if size > 12 => bytes
                .get(at + 8..at - 4 + size)
                .map(|profile| ("icc", profile.to_vec())),
            _ => None,
        };
        items.extend(item);
    }
    items.sort();
    items.dedup();
    items
}

/// Profile embedded in a BMP with a version 5 header.
fn bmp_profile(bytes: &[u8]) -> Option<Vec<u8>> {
    let field = |at: usize| Some(u32::from_le_bytes(bytes.get(at..at + 4)?.try_into().ok()?));
    if field(14)? < 124 || field(14 + 56)? != u32::from_be_bytes(*b"MBED") {
        return None;
    }
    let start = 14 + field(14 + 112)? as usize;
    bytes.get(start..start.checked_add(field(14 + 116)? as usize)?).map(<[u8]>::to_vec)
}

pub fn color_profile(path: &Path, bytes: &[u8]) -> Result<blake3::Hash> {
    let profile = |icc: Vec<u8>| (!icc.is_empty()).then_some(("icc", icc));
    let items = match format_name(bytes) {
        "avif" | "heif" => isobmff_color(bytes),
        "bmp" => bmp_profile(bytes).and_then(profile).into_iter().collect(),
        "tiff" => {
            let mut pages = tiff_color_profiles(path)?;
            pages.dedup();
            pages.into_iter().filter_map(profile).collect()
        }
        _ => {
            let reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
            let icc = reader.into_decoder()?.icc_profile()?.unwrap_or_default();
            let mut items: Vec<Item> = profile(icc).into_iter().collect();
            if let Some([primaries, transfer, ..]) = png_chunks(bytes)
                .unwrap_or_default()
                .iter()
                .find(|(kind, _)| *kind == b"cICP")
                .map(|(_, data)| *data)
            {
                items.extend(coded_color(u16::from(*primaries), u16::from(*transfer)));
            }
            items
        }
    };
    Ok(hash_items(items))
}

/// EXIF, XMP, IPTC, and text comments; `None` when they cannot be told apart from the rest.
fn read_photo_info(bytes: &[u8]) -> Option<Vec<Item>> {
    match format_name(bytes) {
        "jpeg" => jpeg_info(bytes),
        "png" => png_info(bytes),
        "gif" => gif_info(bytes),
        "webp" => webp_info(bytes),
        "bmp" => Some(Vec::new()),
        "avif" | "heif" => heifer::read_metadata_reader(Cursor::new(bytes)).ok().map(|meta| {
            let named = [("exif", meta.exif), ("xmp", meta.xmp), ("iptc", meta.iptc)];
            named.into_iter().filter_map(|(kind, data)| Some((kind, data?))).collect()
        }),
        // TIFF spreads this over the same tags that describe the pixels.
        _ => None,
    }
}

pub fn photo_info(bytes: &[u8]) -> blake3::Hash {
    read_photo_info(bytes).map_or_else(|| blake3::hash(bytes), hash_items)
}

const DETAIL_ORDER: [&str; 11] = [
    "Date taken",
    "Location",
    "Camera",
    "Lens",
    "Exposure",
    "Description",
    "Keywords",
    "Rating",
    "Artist",
    "Copyright",
    "Comment",
];

/// Names of the photo information fields that are filled in.
pub fn photo_details(bytes: &[u8]) -> Vec<String> {
    // A TIFF file is laid out like an EXIF block.
    let items = match read_photo_info(bytes) {
        Some(items) => items,
        None if is_tiff(bytes) => vec![("exif", bytes.to_vec())],
        None => Vec::new(),
    };
    let mut found = BTreeSet::new();
    for (kind, data) in &items {
        match *kind {
            "exif" => {
                exif_details(data, &mut found);
            }
            "xmp" => xmp_details(&String::from_utf8_lossy(data), &mut found),
            "iptc" => iptc_details(data, &mut found),
            "text" | "itxt" | "ztxt" => {
                found.extend(match data.split(|b| *b == 0).next().unwrap_or_default() {
                    b"Title" | b"Description" => Some("Description"),
                    b"Author" => Some("Artist"),
                    b"Copyright" => Some("Copyright"),
                    b"Creation Time" => Some("Date taken"),
                    b"Comment" => Some("Comment"),
                    _ => None,
                });
            }
            "comment" if data.iter().any(|b| *b > b' ') => {
                found.insert("Comment");
            }
            _ => {}
        }
    }
    DETAIL_ORDER.iter().filter(|name| found.contains(*name)).map(|n| n.to_string()).collect()
}

/// `None` only means that a damaged block ended the search early.
fn exif_details(data: &[u8], found: &mut BTreeSet<&'static str>) -> Option<()> {
    let little = data.starts_with(b"II");
    let u16_at = |at: usize| {
        let raw = data.get(at..at.checked_add(2)?)?.try_into().ok()?;
        Some(if little { u16::from_le_bytes(raw) } else { u16::from_be_bytes(raw) })
    };
    let u32_at = |at: usize| {
        let raw = data.get(at..at.checked_add(4)?)?.try_into().ok()?;
        Some(if little { u32::from_le_bytes(raw) } else { u32::from_be_bytes(raw) } as usize)
    };
    if u16_at(2)? != 42 {
        return None;
    }
    // Directories linked from the main one: (offset, is GPS).
    let mut pending = vec![(u32_at(4)?, false)];
    let mut visited = 0;
    while let Some((start, gps)) = pending.pop() {
        visited += 1;
        for index in 0..usize::from(u16_at(start)?) {
            let at = start + 2 + index * 12;
            let tag = u16_at(at)?;
            if gps {
                if tag == 2 {
                    found.insert("Location");
                }
                continue;
            }
            // Cameras leave unused text fields filled with spaces, and dates with zeros.
            let filled = u16_at(at + 2)? != 2 || {
                let size = u32_at(at + 4)?;
                let from = if size <= 4 { at + 8 } else { u32_at(at + 8)? };
                let text = data.get(from..from.checked_add(size)?).unwrap_or_default();
                text.iter().any(|b| *b > b' ' && !matches!(b, b'0' | b':'))
            };
            if !filled {
                continue;
            }
            found.extend(match tag {
                0x010e => Some("Description"),
                0x010f | 0x0110 => Some("Camera"),
                0x013b => Some("Artist"),
                0x8298 => Some("Copyright"),
                0x829a => Some("Exposure"),
                0x9003 | 0x9004 => Some("Date taken"),
                0xa434 => Some("Lens"),
                _ => None,
            });
            if matches!(tag, 0x8769 | 0x8825) && visited < 3 {
                pending.push((u32_at(at + 8)?, tag == 0x8825));
            }
        }
    }
    Some(())
}

fn xmp_details(xmp: &str, found: &mut BTreeSet<&'static str>) {
    for (needle, name) in [
        ("exif:DateTimeOriginal", "Date taken"),
        ("photoshop:DateCreated", "Date taken"),
        ("exif:GPSLatitude", "Location"),
        ("dc:description", "Description"),
        ("dc:subject", "Keywords"),
        ("dc:creator", "Artist"),
        ("dc:rights", "Copyright"),
    ] {
        if xmp.contains(needle) {
            found.insert(name);
        }
    }
    let rated = xmp.split("xmp:Rating").skip(1).any(|rest| {
        rest.trim_start_matches(['=', '"', '\'', '>']).starts_with(|c| ('1'..='5').contains(&c))
    });
    if rated {
        found.insert("Rating");
    }
}

fn iptc_details(data: &[u8], found: &mut BTreeSet<&'static str>) {
    for field in data.windows(5) {
        if field[..2] == [0x1c, 2] && field[3..] != [0, 0] {
            found.extend(match field[2] {
                25 => Some("Keywords"),
                55 => Some("Date taken"),
                80 => Some("Artist"),
                116 => Some("Copyright"),
                120 => Some("Description"),
                _ => None,
            });
        }
    }
}

fn strip<'a>(data: &'a [u8], prefix: &[u8]) -> &'a [u8] {
    data.strip_prefix(prefix).unwrap_or(data)
}

fn jpeg_info(bytes: &[u8]) -> Option<Vec<Item>> {
    let mut items = Vec::new();
    let mut at = 2;
    loop {
        if *bytes.get(at)? != 0xff {
            return None;
        }
        let marker = *bytes.get(at + 1)?;
        if marker == 0xff {
            at += 1;
            continue;
        }
        if matches!(marker, 0xda | 0xd9) {
            return Some(items);
        }
        if matches!(marker, 0x01 | 0xd0..=0xd7) {
            at += 2;
            continue;
        }
        let size = usize::from(u16::from_be_bytes([*bytes.get(at + 2)?, *bytes.get(at + 3)?]));
        let data = bytes.get(at + 4..at + 2 + size)?;
        const XMP: &[u8] = b"http://ns.adobe.com/xap/1.0/\0";
        match marker {
            0xe1 if data.starts_with(b"Exif\0\0") => items.push(("exif", data[6..].to_vec())),
            0xe1 if data.starts_with(XMP) => items.push(("xmp", data[XMP.len()..].to_vec())),
            0xe1 => items.push(("app1", data.to_vec())),
            0xed => items.push(("iptc", data.to_vec())),
            0xfe => items.push(("comment", data.to_vec())),
            _ => {}
        }
        at += 2 + size;
    }
}

type PngChunk<'a> = (&'a [u8; 4], &'a [u8]);

fn png_chunks(bytes: &[u8]) -> Option<Vec<PngChunk<'_>>> {
    if format_name(bytes) != "png" {
        return None;
    }
    let mut chunks = Vec::new();
    let mut at = 8;
    loop {
        let size = u32::from_be_bytes(bytes.get(at..at + 4)?.try_into().ok()?) as usize;
        let kind: &[u8; 4] = bytes.get(at + 4..at + 8)?.try_into().ok()?;
        if kind == b"IEND" {
            return Some(chunks);
        }
        chunks.push((kind, bytes.get(at + 8..(at + 8).checked_add(size)?)?));
        at += 12 + size;
    }
}

fn png_info(bytes: &[u8]) -> Option<Vec<Item>> {
    const XMP: &[u8] = b"XML:com.adobe.xmp\0\0\0\0\0";
    let mut items = Vec::new();
    for (kind, data) in png_chunks(bytes)? {
        match kind {
            b"eXIf" => items.push(("exif", data.to_vec())),
            b"iTXt" if data.starts_with(XMP) => items.push(("xmp", data[XMP.len()..].to_vec())),
            b"iTXt" => items.push(("itxt", data.to_vec())),
            b"tEXt" => items.push(("text", data.to_vec())),
            b"zTXt" => items.push(("ztxt", data.to_vec())),
            b"tIME" => items.push(("time", data.to_vec())),
            _ => {}
        }
    }
    Some(items)
}

fn gif_info(bytes: &[u8]) -> Option<Vec<Item>> {
    let table = |flags: u8| if flags & 0x80 != 0 { 3usize << ((flags & 7) + 1) } else { 0 };
    let sub_blocks = |at: &mut usize| -> Option<Vec<u8>> {
        let mut data = Vec::new();
        loop {
            let size = usize::from(*bytes.get(*at)?);
            data.extend_from_slice(bytes.get(*at + 1..*at + 1 + size)?);
            *at += 1 + size;
            if size == 0 {
                return Some(data);
            }
        }
    };
    let mut items = Vec::new();
    let mut at = 13 + table(*bytes.get(10)?);
    loop {
        match *bytes.get(at)? {
            0x21 => {
                let label = *bytes.get(at + 1)?;
                at += 2;
                let data = sub_blocks(&mut at)?;
                // Looping and colour profiles are not photo information.
                let known: [&[u8]; 3] = [b"NETSCAPE2.0", b"ANIMEXTS1.0", b"ICCRGBG1012"];
                match label {
                    0xfe => items.push(("comment", data)),
                    0xff if !known.iter().any(|id| data.starts_with(id)) => {
                        items.push(("app", data));
                    }
                    _ => {}
                }
            }
            0x2c => {
                at += 11 + table(*bytes.get(at + 9)?);
                sub_blocks(&mut at)?;
            }
            0x3b => return Some(items),
            _ => return None,
        }
    }
}

fn webp_info(bytes: &[u8]) -> Option<Vec<Item>> {
    let mut items = Vec::new();
    let mut at = 12;
    while at + 8 <= bytes.len() {
        let size = u32::from_le_bytes(bytes[at + 4..at + 8].try_into().ok()?) as usize;
        let data = bytes.get(at + 8..(at + 8).checked_add(size)?)?;
        match &bytes[at..at + 4] {
            b"EXIF" => items.push(("exif", strip(data, b"Exif\0\0").to_vec())),
            b"XMP " => items.push(("xmp", data.to_vec())),
            _ => {}
        }
        at += 8 + size + size % 2;
    }
    Some(items)
}

#[cfg(test)]
mod tests {
    use crate::pixels::fingerprint_image;
    use duplicate_cleaner_core::CompareOptions;
    use image::{
        codecs::{gif::GifEncoder, jpeg::JpegEncoder, png::PngEncoder},
        Delay, ExtendedColorType, Frame, ImageEncoder, Rgba, RgbaImage,
    };
    use std::path::{Path, PathBuf};

    fn hash(path: &Path, compare: &[&str]) -> blake3::Hash {
        fingerprint_image(path, &CompareOptions::new(compare)).unwrap().hash
    }

    /// `a` and `b` match by default and only the option called `name` tells them apart.
    fn only_splits(a: &Path, b: &Path, name: &str) {
        assert_eq!(hash(a, &[]), hash(b, &[]), "{name}: must match by default");
        for option in [
            "color_profile",
            "photo_info",
            "file_format",
            "animation_timing",
            "hidden_colors",
        ] {
            let same = hash(a, &[option]) == hash(b, &[option]);
            assert_eq!(same, option != name, "{option} on files differing in {name}");
        }
    }

    fn save(dir: &Path, name: &str, bytes: Vec<u8>) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, bytes).unwrap();
        path
    }

    const RGB: [u8; 12] = [9, 80, 200, 40, 50, 60, 70, 80, 90, 1, 2, 3];

    fn png(icc: Option<&[u8]>, exif: Option<&[u8]>) -> Vec<u8> {
        let mut out = Vec::new();
        let mut encoder = PngEncoder::new(&mut out);
        if let Some(icc) = icc {
            encoder.set_icc_profile(icc.to_vec()).unwrap();
        }
        if let Some(exif) = exif {
            encoder.set_exif_metadata(exif.to_vec()).unwrap();
        }
        encoder.write_image(&RGB, 2, 2, ExtendedColorType::Rgb8).unwrap();
        out
    }

    fn jpeg(icc: Option<&[u8]>, exif: Option<&[u8]>) -> Vec<u8> {
        let mut out = Vec::new();
        let mut encoder = JpegEncoder::new(&mut out);
        if let Some(icc) = icc {
            encoder.set_icc_profile(icc.to_vec()).unwrap();
        }
        if let Some(exif) = exif {
            encoder.set_exif_metadata(exif.to_vec()).unwrap();
        }
        encoder.write_image(&RGB, 2, 2, ExtendedColorType::Rgb8).unwrap();
        out
    }

    /// Minimal EXIF block holding one `Software` value.
    fn exif(text: &[u8; 4]) -> Vec<u8> {
        let mut out = b"II\x2a\0\x08\0\0\0\x01\0\x31\x01\x02\0\x04\0\0\0".to_vec();
        out.extend(text);
        out.extend([0; 4]);
        out
    }

    #[test]
    fn profile_and_photo_info_count_only_on_request() {
        let dir = tempfile::tempdir().unwrap();
        let dir = dir.path();
        type Make = fn(Option<&[u8]>, Option<&[u8]>) -> Vec<u8>;
        for (ext, make) in [("png", png as Make), ("jpg", jpeg as Make)] {
            let file = |name: &str, icc: Option<&[u8]>, exif: Option<&[u8]>| {
                save(dir, &format!("{name}.{ext}"), make(icc, exif))
            };
            let plain = file("plain", None, None);
            let p3 = file("p3", Some(b"profile one"), None);
            let adobe = file("adobe", Some(b"profile two"), None);
            only_splits(&plain, &p3, "color_profile");
            only_splits(&p3, &adobe, "color_profile");
            let (one, two) = (exif(b"one\0"), exif(b"two\0"));
            let (one, two) = (file("one", None, Some(&one)), file("two", None, Some(&two)));
            only_splits(&plain, &one, "photo_info");
            only_splits(&one, &two, "photo_info");
            let all = ["color_profile", "photo_info", "file_format", "hidden_colors"];
            let copy = file("copy", Some(b"profile one"), None);
            assert_eq!(hash(&p3, &all), hash(&copy, &all), "true copies always match");
        }
    }

    #[test]
    fn format_and_hidden_colors_count_only_on_request() {
        let dir = tempfile::tempdir().unwrap();
        let dir = dir.path();
        let image = |hidden: u8| {
            let mut image = RgbaImage::from_pixel(3, 2, Rgba([10, 20, 30, 255]));
            image.put_pixel(1, 1, Rgba([hidden, 0, 0, 0]));
            image
        };
        let path = |name: &str| dir.join(name);
        image(1).save(path("a.png")).unwrap();
        image(1).save(path("a.webp")).unwrap();
        image(200).save(path("b.png")).unwrap();
        only_splits(&path("a.png"), &path("b.png"), "hidden_colors");

        let opaque = RgbaImage::from_pixel(3, 2, Rgba([10, 20, 30, 255]));
        opaque.save(path("o.png")).unwrap();
        opaque.save(path("o.webp")).unwrap();
        only_splits(&path("o.png"), &path("o.webp"), "file_format");
        // The extension does not decide the format.
        std::fs::copy(path("o.png"), path("renamed.jpg")).unwrap();
        assert_eq!(
            hash(&path("o.png"), &["file_format"]),
            hash(&path("renamed.jpg"), &["file_format"])
        );
    }

    #[test]
    fn animation_speed_and_comments_count_only_on_request() {
        let dir = tempfile::tempdir().unwrap();
        let gif = |name: &str, delay: u32, comment: &str| {
            let mut out = Vec::new();
            {
                let mut encoder = GifEncoder::new(&mut out);
                for shade in [0, 255] {
                    let image = RgbaImage::from_pixel(4, 4, Rgba([shade, shade, shade, 255]));
                    let delay = Delay::from_numer_denom_ms(delay, 1);
                    encoder.encode_frame(Frame::from_parts(image, 0, 0, delay)).unwrap();
                }
            }
            if !comment.is_empty() {
                assert_eq!(out.pop(), Some(0x3b));
                out.extend([0x21, 0xfe, comment.len() as u8]);
                out.extend(comment.as_bytes());
                out.extend([0, 0x3b]);
            }
            save(dir.path(), name, out)
        };
        let slow = gif("slow.gif", 500, "");
        only_splits(&slow, &gif("fast.gif", 100, ""), "animation_timing");
        only_splits(&slow, &gif("note.gif", 500, "hello"), "photo_info");
    }

    #[test]
    fn heif_color_boxes_are_found() {
        let mut bytes = b"\0\0\0\x14ftypavif\0\0\0\0mif1".to_vec();
        bytes.extend(b"\0\0\0\x13colrnclx\0\x0c\0\x0d\0\x06\x80");
        bytes.extend(b"\0\0\0\x10colrprofABCD");
        bytes.extend(b"\0\0\0\x13colrnclx\0\x01\0\x0d\0\x06\x80");
        assert_eq!(
            super::isobmff_color(&bytes),
            vec![("cicp", vec![12, 13]), ("icc", b"ABCD".to_vec())]
        );
        assert_eq!(super::format_name(&bytes), "avif");
    }

    /// EXIF with camera, blank description, capture date, and position.
    fn full_exif() -> Vec<u8> {
        let entry = |tag: u16, kind: u16, count: u32, value: u32| {
            let mut out = tag.to_le_bytes().to_vec();
            out.extend(kind.to_le_bytes());
            out.extend(count.to_le_bytes());
            out.extend(value.to_le_bytes());
            out
        };
        let text = |t: &[u8; 4]| u32::from_le_bytes(*t);
        let mut out = b"II\x2a\0\x08\0\0\0\x04\0".to_vec();
        out.extend(entry(0x010e, 2, 4, text(b"   \0")));
        out.extend(entry(0x010f, 2, 4, text(b"Cam\0")));
        out.extend(entry(0x8769, 4, 1, 62));
        out.extend(entry(0x8825, 4, 1, 80));
        out.extend([0; 4]);
        assert_eq!(out.len(), 62);
        out.extend([1, 0]);
        out.extend(entry(0x9003, 2, 4, text(b"202\0")));
        out.extend([0; 4]);
        assert_eq!(out.len(), 80);
        out.extend([1, 0]);
        out.extend(entry(2, 5, 3, 0));
        out.extend([0; 4]);
        out
    }

    #[test]
    fn details_list_filled_photo_info_only() {
        let expected = ["Date taken", "Location", "Camera"];
        for bytes in [png(None, Some(&full_exif())), jpeg(None, Some(&full_exif())), full_exif()] {
            assert_eq!(super::photo_details(&bytes), expected);
        }
        assert!(super::photo_details(&png(Some(b"profile"), None)).is_empty());
        for cut in 0..full_exif().len() {
            super::photo_details(&full_exif()[..cut]);
        }
        let mut found = super::BTreeSet::new();
        super::xmp_details("<x xmp:Rating=\"0\"/>", &mut found);
        assert!(found.is_empty());
        super::xmp_details("<xmp:Rating>4</xmp:Rating><dc:subject>", &mut found);
        super::iptc_details(&[0x1c, 2, 120, 0, 1, b'x', 0x1c, 2, 80, 0, 0], &mut found);
        assert_eq!(found.into_iter().collect::<Vec<_>>(), ["Description", "Keywords", "Rating"]);
    }
}
