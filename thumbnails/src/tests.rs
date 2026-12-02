use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

use image::{DynamicImage, ImageEncoder, Rgb, RgbImage, Rgba, RgbaImage};

use crate::{Outcome, Thumbnailer, decodable, dimensions, dimensions_of, encode, fitted};

struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("thumbnails-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }
    fn write(&self, name: &str, bytes: &[u8]) -> PathBuf {
        let path = self.0.join(name);
        fs::write(&path, bytes).unwrap();
        path
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn png(picture: &DynamicImage) -> Vec<u8> {
    let mut out = std::io::Cursor::new(Vec::new());
    picture.write_to(&mut out, image::ImageFormat::Png).unwrap();
    out.into_inner()
}

/// A JPEG of `picture` whose EXIF says to show it with `orientation` (1 to 8).
fn jpeg_with_orientation(picture: &RgbImage, orientation: u16) -> Vec<u8> {
    // A TIFF header and one IFD holding one entry: Orientation (0x0112), a SHORT.
    let mut exif = b"II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0".to_vec();
    exif.extend_from_slice(&orientation.to_le_bytes());
    exif.extend_from_slice(&[0, 0, 0, 0, 0, 0]);
    let mut out = Vec::new();
    let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 95);
    encoder.set_exif_metadata(exif).unwrap();
    encoder
        .write_image(
            picture.as_raw(),
            picture.width(),
            picture.height(),
            image::ExtendedColorType::Rgb8,
        )
        .unwrap();
    out
}

/// The width and height an AVIF's `ispe` box gives its picture.
fn avif_size(avif: &[u8]) -> (u32, u32) {
    let at = avif.windows(4).position(|w| w == b"ispe").unwrap();
    let int = |i: usize| u32::from_be_bytes(avif[i..i + 4].try_into().unwrap());
    (int(at + 8), int(at + 12))
}

fn has_alpha_plane(avif: &[u8]) -> bool {
    avif.windows(15).any(|w| w == b"auxiliary:alpha")
}

/// Left half red, right half blue.
fn halves(width: u32, height: u32) -> RgbImage {
    RgbImage::from_fn(width, height, |x, _| {
        if x < width / 2 {
            Rgb([255, 0, 0])
        } else {
            Rgb([0, 0, 255])
        }
    })
}

#[test]
fn a_picture_is_fit_keeping_its_proportions_and_never_enlarged() {
    let scratch = Scratch::new();
    let wide = scratch.write("wide", &png(&DynamicImage::ImageRgb8(halves(1000, 500))));
    let format = decodable("image/png").unwrap();
    let fit = fitted(&wide, format, 128).unwrap();
    assert_eq!((fit.width(), fit.height()), (128, 64));
    assert_eq!(avif_size(&encode(&fit).unwrap()), (128, 64));

    let small = scratch.write("small", &png(&DynamicImage::ImageRgb8(halves(100, 50))));
    let fit = fitted(&small, format, 128).unwrap();
    assert_eq!((fit.width(), fit.height()), (100, 50));
    assert_eq!(dimensions(&small, format).unwrap(), (100, 50));
}

#[test]
fn the_exif_orientation_is_applied() {
    let scratch = Scratch::new();
    // Orientation 6: shown turned 90° clockwise, so the red left half ends up on top.
    let photo = scratch.write("photo", &jpeg_with_orientation(&halves(40, 20), 6));
    let format = decodable("image/jpeg").unwrap();
    assert_eq!(dimensions(&photo, format).unwrap(), (20, 40));
    let upright = fitted(&photo, format, 64).unwrap().to_rgb8();
    assert_eq!(upright.dimensions(), (20, 40));
    let top = upright.get_pixel(10, 5);
    let bottom = upright.get_pixel(10, 35);
    assert!(top[0] > 200 && top[2] < 60, "{top:?}");
    assert!(bottom[2] > 200 && bottom[0] < 60, "{bottom:?}");
}

#[test]
fn transparency_is_kept() {
    let scratch = Scratch::new();
    let see_through = RgbaImage::from_fn(64, 64, |x, _| {
        Rgba([0, 128, 0, if x < 32 { 0 } else { 255 }])
    });
    let path = scratch.write("alpha", &png(&DynamicImage::ImageRgba8(see_through)));
    let fit = fitted(&path, decodable("image/png").unwrap(), 32).unwrap();
    assert!(fit.color().has_alpha());
    assert!(has_alpha_plane(&encode(&fit).unwrap()));

    let opaque = scratch.write("opaque", &png(&DynamicImage::ImageRgb8(halves(64, 64))));
    let fit = fitted(&opaque, decodable("image/png").unwrap(), 32).unwrap();
    assert!(!has_alpha_plane(&encode(&fit).unwrap()));
}

/// The fixtures' JPEGs: [`halves`] at 64 × 32, saved by Pillow as CMYK (with Adobe's inverted
/// channels, as Photoshop writes them), as progressive, and as both.
fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
}

#[test]
fn cmyk_and_progressive_jpegs_decode_in_their_colours() {
    for name in ["cmyk.jpg", "progressive.jpg", "cmyk-progressive.jpg"] {
        let path = fixture(name);
        let jpeg = decodable("image/jpeg").unwrap();
        assert_eq!(dimensions(&path, jpeg).unwrap(), (64, 32), "{name}");
        let picture = fitted(&path, jpeg, 64).unwrap().to_rgb8();
        let near = |at: Rgb<u8>, want: [u8; 3]| {
            at.0.iter()
                .zip(want)
                .all(|(&got, want)| got.abs_diff(want) < 40)
        };
        assert!(near(*picture.get_pixel(8, 16), [255, 0, 0]), "{name}: left");
        assert!(
            near(*picture.get_pixel(56, 16), [0, 0, 255]),
            "{name}: right"
        );
    }
}

/// A PNG whose header declares `width` × `height`, with no pixels behind it: an empty `IDAT`.
fn png_header(width: u32, height: u32) -> Vec<u8> {
    let mut ihdr = width.to_be_bytes().to_vec();
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.extend_from_slice(&[8, 2, 0, 0, 0]); // 8-bit RGB
    let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
    for (kind, data) in [(b"IHDR", &ihdr[..]), (b"IDAT", &[]), (b"IEND", &[])] {
        png.extend_from_slice(&(data.len() as u32).to_be_bytes());
        let mut chunk = kind.to_vec();
        chunk.extend_from_slice(data);
        png.extend_from_slice(&chunk);
        png.extend_from_slice(&crc32(&chunk).to_be_bytes());
    }
    png
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFF_u32;
    for &byte in bytes {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            crc = if crc & 1 == 1 {
                (crc >> 1) ^ 0xEDB8_8320
            } else {
                crc >> 1
            };
        }
    }
    !crc
}

#[test]
fn a_picture_declaring_a_huge_size_is_refused_from_its_header() {
    let png = decodable("image/png").unwrap();
    assert_eq!(
        dimensions_of(&png_header(800, 600), png).unwrap(),
        (800, 600)
    );
    // A decompression bomb: a few bytes claiming 50,000 × 50,000 pixels.
    assert!(dimensions_of(&png_header(50_000, 50_000), png).is_err());
    let scratch = Scratch::new();
    let bomb = scratch.write("bomb.png", &png_header(50_000, 50_000));
    assert!(dimensions(&bomb, png).is_err());
    assert!(fitted(&bomb, png, 128).is_err());
}

#[test]
fn avif_is_not_decodable() {
    assert_eq!(decodable("image/avif"), None);
    assert_eq!(decodable("application/pdf"), None);
}

#[tokio::test]
async fn a_thumbnail_is_made_once_and_then_read_from_the_cache() {
    let scratch = Scratch::new();
    let content = scratch.write("content", &png(&DynamicImage::ImageRgb8(halves(300, 200))));
    let dir = scratch.0.join("thumbs");
    let thumbnailer = Arc::new(Thumbnailer::new());
    let format = decodable("image/png").unwrap();
    let first = thumbnailer.thumbnail(&content, format, &dir, 64).await;
    assert_eq!(first, Outcome::Made(dir.join("64.avif")));
    let second = thumbnailer.thumbnail(&content, format, &dir, 64).await;
    assert_eq!(second, first);
    assert_eq!(thumbnailer.decodes(), 1);
    assert_eq!(avif_size(&fs::read(dir.join("64.avif")).unwrap()), (64, 43));
}

#[tokio::test]
async fn content_that_wont_decode_is_marked_and_not_decoded_again() {
    let scratch = Scratch::new();
    let content = scratch.write(
        "content",
        b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR not really a picture",
    );
    let dir = scratch.0.join("thumbs");
    let thumbnailer = Arc::new(Thumbnailer::new());
    let format = decodable("image/png").unwrap();
    assert_eq!(
        thumbnailer.thumbnail(&content, format, &dir, 64).await,
        Outcome::Undecodable
    );
    assert!(dir.join("failed").is_file());
    assert_eq!(
        thumbnailer.thumbnail(&content, format, &dir, 128).await,
        Outcome::Undecodable
    );
    assert_eq!(thumbnailer.decodes(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_requests_at_once_make_one_thumbnail() {
    let scratch = Scratch::new();
    let content = scratch.write("content", &png(&DynamicImage::ImageRgb8(halves(800, 800))));
    let dir = scratch.0.join("thumbs");
    let thumbnailer = Arc::new(Thumbnailer::new());
    let format = decodable("image/png").unwrap();
    let (a, b) = tokio::join!(
        thumbnailer.thumbnail(&content, format, &dir, 256),
        thumbnailer.thumbnail(&content, format, &dir, 256),
    );
    assert_eq!(a, Outcome::Made(dir.join("256.avif")));
    assert_eq!(a, b);
    assert_eq!(thumbnailer.decodes(), 1);
}
