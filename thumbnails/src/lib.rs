//! Thumbnails of image attachments: AVIF pictures fitting one of the [`RUNGS`], made on demand
//! from the content and cached on disk. See §8 of `specs/2026-11-attachment-fields/spec.md`; the
//! route serving them is the backend's (`attachments::thumbnail`).
//!
//! A crate of its own so that a debug build can optimize it (the workspace's `Cargo.toml`):
//! `ravif`'s encode is `#[inline]`, so rav1e's pixel-generic code is compiled into whichever crate
//! calls it, and at -O0 a 1024 thumbnail took 15–20 s.
//!
//! An attachment's thumbnails are in its own folder, `thumbnails/<version>/<id[0..2]>/<id>/`,
//! one `<N>.avif` per size asked for, plus an empty `failed` when its content wouldn't decode, so
//! that it isn't decoded again. Nothing here reads the database: the content's path and the
//! thumbnails' both follow from the id.

use std::collections::HashMap;
use std::fs;
use std::io::{self, BufRead, BufReader, Cursor, Seek};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use image::codecs::avif::AvifEncoder;
use image::imageops::FilterType;
use image::metadata::Orientation;
use image::{DynamicImage, ImageDecoder, ImageEncoder, ImageFormat, ImageReader, Limits};
use tokio::sync::{Semaphore, watch};
use tracing::{error, warn};

/// The encoder settings' version, which names the thumbnails' folder under `thumbnails/`. Bump it
/// when [`SPEED`], [`QUALITY`] or anything else about how a thumbnail is made changes: collection
/// removes the folders of other versions.
///
/// v1 (2026-11-29): speed 10, quality 75, 8-bit, Lanczos3, rav1e without its assembly (no
/// `nasm`). Timed on a release build in the dev container (x86-64, 4 cores, under some load), from
/// a 3000 × 3000 photo-like JPEG of 4 MB:
///
/// | Size | Decode and fit | Encode | Total | Bytes |
/// | --- | --- | --- | --- | --- |
/// | 128 | 310–375 ms | 18–21 ms | 330–400 ms | 4.0 kB |
/// | 1024 | 385–450 ms | 540–635 ms | 0.93–1.06 s | 56 kB |
///
/// Speed 8, where the spec started, took 1.9–2.1 s to encode the 1024 (45 kB) and 65–90 ms the
/// 128, for no difference seen at 1×; speed 9 took 0.93–1.03 s. Quality 60 smoothed the 1024
/// a little more, and 85 nearly doubled its bytes.
pub const THUMBNAIL_VERSION: &str = "v1";

/// rav1e's speed, 1 (slowest, smallest) to 10 (fastest).
const SPEED: u8 = 10;
/// The quality, 1 to 100, of the colour and of the alpha alike.
const QUALITY: u8 = 75;

/// The sides, in pixels, thumbnails are made at. Any other size is refused rather than rounded,
/// so that one thumbnail has one URL.
pub const RUNGS: [u32; 7] = [32, 64, 128, 256, 512, 1024, 2048];

/// The largest side a picture may have to be decoded.
const MAX_SIDE: u32 = 16_384;
/// The most a decoder may allocate: a small upload that expands to a gigapixel picture is refused.
const MAX_ALLOC: u64 = 512 * 1024 * 1024;

/// The marker left in an attachment's thumbnail folder when its content wouldn't decode.
const FAILED: &str = "failed";

/// The format a picture of the type `mime`, as sniffed from its content, is decoded as, if it's
/// one thumbnails can be made of. AVIF isn't: decoding it needs a native AV1 decoder.
#[must_use]
pub fn decodable(mime: &str) -> Option<ImageFormat> {
    Some(match mime {
        "image/jpeg" => ImageFormat::Jpeg,
        "image/png" => ImageFormat::Png,
        "image/gif" => ImageFormat::Gif,
        "image/webp" => ImageFormat::WebP,
        "image/bmp" => ImageFormat::Bmp,
        "image/tiff" => ImageFormat::Tiff,
        _ => return None,
    })
}

/// A decoder of the picture at `path`, as `format`, under the limits.
fn decoder(path: &Path, format: ImageFormat) -> image::ImageResult<impl ImageDecoder> {
    let file = fs::File::open(path)?;
    decoder_of(BufReader::new(file), format)
}

/// A decoder of the picture `source` holds, as `format`, under the limits. A header declaring a
/// side over [`MAX_SIDE`] is refused here, before anything is decoded.
fn decoder_of<'a, R: BufRead + Seek + 'a>(
    source: R,
    format: ImageFormat,
) -> image::ImageResult<impl ImageDecoder + 'a> {
    let mut reader = ImageReader::with_format(source, format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_SIDE);
    limits.max_image_height = Some(MAX_SIDE);
    limits.max_alloc = Some(MAX_ALLOC);
    reader.limits(limits);
    reader.into_decoder()
}

/// The width and height of the picture at `path`, as `format`, as it's shown: after its EXIF
/// orientation, so a photo taken on its side has them swapped. From its header alone.
pub fn dimensions(path: &Path, format: ImageFormat) -> image::ImageResult<(u32, u32)> {
    oriented_dimensions(decoder(path, format)?)
}

/// [`dimensions`], of a picture held in memory (one embedded in an audio file's tags, say).
pub fn dimensions_of(content: &[u8], format: ImageFormat) -> image::ImageResult<(u32, u32)> {
    oriented_dimensions(decoder_of(Cursor::new(content), format)?)
}

fn oriented_dimensions(mut decoder: impl ImageDecoder) -> image::ImageResult<(u32, u32)> {
    let (width, height) = decoder.dimensions();
    Ok(match decoder.orientation()? {
        Orientation::Rotate90
        | Orientation::Rotate270
        | Orientation::Rotate90FlipH
        | Orientation::Rotate270FlipH => (height, width),
        _ => (width, height),
    })
}

/// The picture at `path`, as `format`, upright (its EXIF orientation applied) and fit within
/// `size` × `size`, keeping its proportions and never enlarged. An animation gives its first
/// frame. Its metadata is dropped.
pub fn fitted(path: &Path, format: ImageFormat, size: u32) -> image::ImageResult<DynamicImage> {
    let mut decoder = decoder(path, format)?;
    let orientation = decoder.orientation()?;
    let mut picture = DynamicImage::from_decoder(decoder)?;
    picture.apply_orientation(orientation);
    if picture.width() > size || picture.height() > size {
        picture = picture.resize(size, size, FilterType::Lanczos3);
    }
    Ok(picture)
}

/// `picture` as an AVIF, in 8-bit RGB, or RGBA if it has alpha. Its colour profile, if it had one,
/// is ignored: the pixels are taken for sRGB.
pub fn encode(picture: &DynamicImage) -> image::ImageResult<Vec<u8>> {
    let mut avif = Vec::new();
    let encoder = AvifEncoder::new_with_speed_quality(&mut avif, SPEED, QUALITY);
    if picture.color().has_alpha() {
        let rgba = picture.to_rgba8();
        encoder.write_image(
            rgba.as_raw(),
            rgba.width(),
            rgba.height(),
            image::ExtendedColorType::Rgba8,
        )?;
    } else {
        let rgb = picture.to_rgb8();
        encoder.write_image(
            rgb.as_raw(),
            rgb.width(),
            rgb.height(),
            image::ExtendedColorType::Rgb8,
        )?;
    }
    Ok(avif)
}

/// What asking for a thumbnail came to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// The thumbnail, cached at this path.
    Made(PathBuf),
    /// The content wouldn't decode, now or on an earlier try (its `failed` marker).
    Undecodable,
    /// The thumbnail couldn't be made for another reason: the cache couldn't be written, say.
    Failed(String),
}

impl Default for Thumbnailer {
    fn default() -> Self {
        Self::new()
    }
}

/// One thumbnail being made, which every request for it waits on: its outcome, once there is one.
type Job = watch::Receiver<Option<Outcome>>;

/// Makes thumbnails, a few at a time, each once.
pub struct Thumbnailer {
    /// One permit per encode that may run at once.
    permits: Semaphore,
    /// The thumbnails being made, by their path in the cache.
    in_flight: Mutex<HashMap<PathBuf, Job>>,
    /// How many pictures have been decoded to make a thumbnail, which tests read.
    decodes: AtomicUsize,
}

impl Thumbnailer {
    /// A thumbnailer encoding on all the cores but one, or on one if that's all there is.
    #[must_use]
    pub fn new() -> Self {
        let cores = std::thread::available_parallelism().map_or(1, std::num::NonZero::get);
        Thumbnailer {
            permits: Semaphore::new(cores.saturating_sub(1).max(1)),
            in_flight: Mutex::new(HashMap::new()),
            decodes: AtomicUsize::new(0),
        }
    }

    /// How many pictures have been decoded to make a thumbnail so far, for tests.
    #[must_use]
    pub fn decodes(&self) -> usize {
        self.decodes.load(Ordering::Relaxed)
    }

    /// The thumbnail fitting `size` × `size` of the picture at `content`, as `format`, cached in
    /// `dir`: from the cache, or made now. A request for one that's being made waits for it
    /// rather than making another, and one that goes away leaves it to be made all the same.
    pub async fn thumbnail(
        self: &Arc<Self>,
        content: &Path,
        format: ImageFormat,
        dir: &Path,
        size: u32,
    ) -> Outcome {
        let path = dir.join(format!("{size}.avif"));
        let mut job = {
            let mut in_flight = self.in_flight.lock().unwrap();
            // Under the lock: a job puts its thumbnail in place before it's taken off the map.
            if path.is_file() {
                return Outcome::Made(path);
            }
            if dir.join(FAILED).is_file() {
                return Outcome::Undecodable;
            }
            if let Some(job) = in_flight.get(&path) {
                job.clone()
            } else {
                let (done, job) = watch::channel(None);
                in_flight.insert(path.clone(), job.clone());
                let this = Arc::clone(self);
                let content = content.to_owned();
                let dir = dir.to_owned();
                // A task of its own, so that it runs to the end whoever is still waiting.
                tokio::spawn(async move {
                    let outcome = this.make(content, format, dir, size, path.clone()).await;
                    this.in_flight.lock().unwrap().remove(&path);
                    let _ = done.send(Some(outcome));
                });
                job
            }
        };
        match job.wait_for(Option::is_some).await {
            Ok(outcome) => outcome.clone().expect("waited for an outcome"),
            Err(_) => Outcome::Failed("the thumbnail's job went away".into()),
        }
    }

    /// Makes the thumbnail at `path`, on a blocking thread once a permit is free.
    async fn make(
        self: &Arc<Self>,
        content: PathBuf,
        format: ImageFormat,
        dir: PathBuf,
        size: u32,
        path: PathBuf,
    ) -> Outcome {
        let Ok(_permit) = self.permits.acquire().await else {
            return Outcome::Failed("the thumbnailer is closed".into());
        };
        let this = Arc::clone(self);
        let made = tokio::task::spawn_blocking(move || {
            this.decodes.fetch_add(1, Ordering::Relaxed);
            match fitted(&content, format, size).and_then(|picture| encode(&picture)) {
                Ok(avif) => match store(&dir, &path, &avif) {
                    Ok(()) => Outcome::Made(path),
                    Err(e) => {
                        error!(path = %path.display(), "couldn't cache a thumbnail: {e}");
                        Outcome::Failed(e.to_string())
                    }
                },
                Err(image::ImageError::IoError(e)) if e.kind() == io::ErrorKind::NotFound => {
                    Outcome::Failed(format!("the content is gone: {e}"))
                }
                Err(e) => {
                    warn!(content = %content.display(), "couldn't make a thumbnail: {e}");
                    if let Err(e) =
                        fs::create_dir_all(&dir).and_then(|()| fs::write(dir.join(FAILED), b""))
                    {
                        error!(dir = %dir.display(), "couldn't mark a thumbnail as failed: {e}");
                    }
                    Outcome::Undecodable
                }
            }
        })
        .await;
        made.unwrap_or_else(|_| Outcome::Failed("making a thumbnail panicked".into()))
    }
}

/// Writes `avif` to `path` in `dir`: to a temporary file beside it, then renamed in, so that no
/// request reads half of one.
fn store(dir: &Path, path: &Path, avif: &[u8]) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    let name = path
        .file_name()
        .expect("a thumbnail has a name")
        .to_string_lossy();
    let temp = dir.join(format!("{name}.{}.tmp", uuid::Uuid::new_v4()));
    let written = fs::write(&temp, avif).and_then(|()| fs::rename(&temp, path));
    if written.is_err() {
        let _ = fs::remove_file(&temp);
    }
    written
}

#[cfg(test)]
mod tests;
