//! `GET /api/tracks/{id}/waveform`: the shape of a track's audio file, for the timeline manager to
//! draw.
//!
//! The answer covers the whole *file*, whatever stretch of it the track is (its `start_position`
//! and `end_position`): the timeline manager shows the file, with every track on it marked out.
//!
//! ## The format
//!
//! Eight bytes of header, then one pair of bytes for each stretch of audio, start to end:
//!
//! | bytes | holds |
//! | --- | --- |
//! | 0..4 | `RCW1` |
//! | 4..8 | pairs per second of audio, a little-endian `u32` |
//! | 8.. | a pair for each stretch: its lowest sample, then its highest, as `i8` (−127..=127) |
//!
//! A pair is the extremes over every channel, so a stretch is as tall as its loudest channel.
//!
//! ## Sent as it's decoded
//!
//! Decoding an hour of audio takes a while, the more so on a small server. The pairs are sent as
//! they're worked out, so the page can draw the start of the file while the rest is still being
//! decoded; the body then has no `Content-Length`. A client that goes away stops the decoding.
//!
//! A file decoded to its end is kept in memory (see [`Cache`]) and answered whole the next time,
//! and the answer carries an `ETag` of the file's identity, so a browser that already holds it is
//! told it still stands without anything being decoded.

use std::collections::VecDeque;
use std::path::Path;
use std::sync::{Arc, Mutex};

use axum::body::Body;
use axum::extract::{Path as AxumPath, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use bytes::Bytes;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;
use tracing::{debug, error, warn};

use crate::server::AppState;
use crate::stream::find_track;

/// What the body starts with. The digit is the format's version.
const MAGIC: &[u8; 4] = b"RCW1";

/// How many pairs a second of audio gets: one every five milliseconds, which is finer than a
/// marker can be heard to be placed.
const PAIRS_PER_SECOND: u32 = 200;

/// The fewest pairs a second a very long file is brought down to.
const MIN_PAIRS_PER_SECOND: u32 = 20;

/// About how many pairs the longest answer holds. Past it (nearly three hours of audio), a file
/// gets fewer pairs a second rather than a bigger answer.
const MAX_PAIRS: f64 = 2_000_000.0;

/// How many bytes of pairs go out in one chunk: 2.56 seconds of audio at the full rate.
const CHUNK_BYTES: usize = 1024;

/// How many bytes of finished answers [`Cache`] keeps.
const CACHE_BYTES: usize = 16 * 1024 * 1024;

/// How many pairs a second a file of `duration` seconds gets.
fn pairs_per_second(duration: Option<f64>) -> u32 {
    let Some(duration) = duration.filter(|d| d.is_finite() && *d > 0.0) else {
        return PAIRS_PER_SECOND;
    };
    ((MAX_PAIRS / duration) as u32).clamp(MIN_PAIRS_PER_SECOND, PAIRS_PER_SECOND)
}

/// The eight bytes an answer starts with.
fn header_bytes(rate: u32) -> [u8; 8] {
    let mut bytes = [0; 8];
    bytes[..4].copy_from_slice(MAGIC);
    bytes[4..].copy_from_slice(&rate.to_le_bytes());
    bytes
}

/// A sample (−1.0..=1.0) as the byte it's sent as.
fn quantize(sample: f32) -> i8 {
    (sample.clamp(-1.0, 1.0) * 127.0).round() as i8
}

/// Gathers a file's frames into pairs, in order, handing them on a chunk at a time.
struct Pairs<F: FnMut(&[u8]) -> bool> {
    /// The source's sample rate.
    rate: u64,
    per_second: u64,
    /// The stretch being gathered, and its extremes so far.
    index: u64,
    low: f32,
    high: f32,
    /// Whether the stretch being gathered has any frames yet.
    any: bool,
    chunk: Vec<u8>,
    /// Takes each chunk; `false` once nobody is listening.
    emit: F,
    gone: bool,
}

impl<F: FnMut(&[u8]) -> bool> Pairs<F> {
    fn new(rate: u32, pairs_per_second: u32, emit: F) -> Self {
        Pairs {
            rate: u64::from(rate),
            per_second: u64::from(pairs_per_second),
            index: 0,
            low: 0.0,
            high: 0.0,
            any: false,
            chunk: Vec::with_capacity(CHUNK_BYTES),
            emit,
            gone: false,
        }
    }

    /// Which stretch frame `frame` falls in.
    fn stretch_of(&self, frame: u64) -> u64 {
        (u128::from(frame) * u128::from(self.per_second) / u128::from(self.rate)) as u64
    }

    /// Closes the stretch being gathered and moves on to `index`, with silence for any stretch in
    /// between (a gap in the file's timestamps, or packets that wouldn't decode).
    fn advance_to(&mut self, index: u64) {
        while self.index < index && !self.gone {
            self.push(quantize(self.low), quantize(self.high));
            self.index += 1;
            self.low = 0.0;
            self.high = 0.0;
            self.any = false;
        }
    }

    fn push(&mut self, low: i8, high: i8) {
        self.chunk.push(low.cast_unsigned());
        self.chunk.push(high.cast_unsigned());
        if self.chunk.len() >= CHUNK_BYTES {
            self.flush();
        }
    }

    fn flush(&mut self) {
        if !self.chunk.is_empty() && !(self.emit)(&self.chunk) {
            self.gone = true;
        }
        self.chunk.clear();
    }

    /// Takes interleaved `samples` of `channels` channels, the first of them frame `at`.
    fn add(&mut self, at: u64, samples: &[f32], channels: usize) {
        for (i, frame) in samples.chunks_exact(channels).enumerate() {
            let index = self.stretch_of(at + i as u64);
            if index > self.index {
                self.advance_to(index);
                if self.gone {
                    return;
                }
            }
            for &sample in frame {
                if self.any {
                    self.low = self.low.min(sample);
                    self.high = self.high.max(sample);
                } else {
                    self.low = sample;
                    self.high = sample;
                    self.any = true;
                }
            }
        }
    }

    /// Hands on whatever is still held, the last stretch included.
    fn finish(&mut self) {
        if self.any && !self.gone {
            self.push(quantize(self.low), quantize(self.high));
        }
        self.flush();
    }
}

/// How a decode ended.
#[derive(Debug, PartialEq)]
enum Outcome {
    /// The file was read to its end.
    Completed,
    /// The file stopped decoding part-way: what came before it was handed on.
    CutShort,
    /// Nobody was listening any more.
    ClientGone,
}

/// Decodes the file at `path` and hands its pairs to `emit`, a chunk at a time, until the file
/// ends or `emit` says nobody is listening. The header isn't part of what it hands on.
fn decode(
    path: &Path,
    pairs_per_second: u32,
    emit: impl FnMut(&[u8]) -> bool,
) -> Result<Outcome, String> {
    let file = std::fs::File::open(path).map_err(|e| format!("open failed: {e}"))?;
    let mss = MediaSourceStream::new(
        Box::new(file),
        symphonia::core::io::MediaSourceStreamOptions::default(),
    );
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }
    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|e| format!("probe failed: {e}"))?;
    let mut format = probed.format;
    let track = format.default_track().ok_or("no audio track found")?;
    let track_id = track.id;
    let params = track.codec_params.clone();
    let rate = params.sample_rate.ok_or("unknown sample rate")?;
    let mut decoder = symphonia::default::get_codecs()
        .make(&params, &DecoderOptions::default())
        .map_err(|e| format!("decoder creation failed: {e}"))?;

    // A timestamp in the track's time base, as a frame count.
    let frames_of = |ts: u64| match params.time_base {
        Some(tb) => {
            (u128::from(ts) * u128::from(tb.numer) * u128::from(rate) / u128::from(tb.denom)) as u64
        }
        None => ts,
    };

    let mut pairs = Pairs::new(rate, pairs_per_second, emit);
    let mut sample_buf: Option<SampleBuffer<f32>> = None;
    // Where the next packet is expected to begin, for a container whose packets carry no
    // timestamps.
    let mut position = 0;
    let outcome = loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(SymphoniaError::IoError(ref e))
                if e.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break Outcome::Completed;
            }
            Err(e) => {
                warn!(path = %path.display(), error = %e, "waveform source ended early");
                break Outcome::CutShort;
            }
        };
        if packet.track_id() != track_id {
            continue;
        }
        let at = if params.time_base.is_some() {
            frames_of(packet.ts())
        } else {
            position
        };
        match decoder.decode(&packet) {
            Ok(audio) => {
                let spec = *audio.spec();
                let channels = spec.channels.count();
                let capacity = audio.capacity();
                if sample_buf
                    .as_ref()
                    .is_none_or(|b| b.capacity() < capacity * channels)
                {
                    sample_buf = Some(SampleBuffer::new(capacity as u64, spec));
                }
                let buf = sample_buf.as_mut().unwrap();
                buf.copy_interleaved_ref(audio);
                let samples = buf.samples();
                if channels > 0 {
                    pairs.add(at, samples, channels);
                    position = at + (samples.len() / channels) as u64;
                }
            }
            // A packet that won't decode is silence of its own length, so what follows it stays
            // where it belongs.
            Err(SymphoniaError::DecodeError(e)) => {
                debug!(path = %path.display(), error = e, "waveform packet failed to decode");
                position = at + frames_of(packet.dur());
                pairs.advance_to(pairs.stretch_of(position));
            }
            Err(e) => {
                warn!(path = %path.display(), error = %e, "waveform decoding stopped early");
                break Outcome::CutShort;
            }
        }
        if pairs.gone {
            return Ok(Outcome::ClientGone);
        }
    };
    pairs.finish();
    Ok(if pairs.gone {
        Outcome::ClientGone
    } else {
        outcome
    })
}

/// What identifies an answer: the file's path, size and modification time, the rate it was worked
/// out at and the format's version, so it changes whenever the bytes could.
fn etag(path: &Path, meta: &std::fs::Metadata, rate: u32) -> String {
    let mut h = blake3::Hasher::new();
    h.update(path.as_os_str().as_encoded_bytes());
    h.update(&meta.len().to_le_bytes());
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos());
    h.update(&mtime.to_le_bytes());
    h.update(&rate.to_le_bytes());
    h.update(MAGIC);
    format!("\"{}\"", &h.finalize().to_hex()[..16])
}

/// The answers worked out lately, whole, by their `ETag`: the most recently used at the back, and
/// the least recently used dropped once they hold more than [`CACHE_BYTES`] between them.
///
/// In memory only. A file's answer is a few hundred kilobytes, and the user manages one file's
/// timeline at a time, closing and reopening it as they go, which is what this is for.
struct Cache {
    entries: VecDeque<(String, Bytes)>,
}

static CACHE: Mutex<Cache> = Mutex::new(Cache {
    entries: VecDeque::new(),
});

impl Cache {
    fn get(&mut self, etag: &str) -> Option<Bytes> {
        let at = self.entries.iter().position(|(key, _)| key == etag)?;
        let entry = self.entries.remove(at)?;
        let bytes = entry.1.clone();
        self.entries.push_back(entry);
        Some(bytes)
    }

    fn put(&mut self, etag: String, bytes: Bytes) {
        self.entries.retain(|(key, _)| *key != etag);
        self.entries.push_back((etag, bytes));
        let mut held: usize = self.entries.iter().map(|(_, b)| b.len()).sum();
        // The newest stays, however big it is.
        while held > CACHE_BYTES && self.entries.len() > 1 {
            if let Some((_, dropped)) = self.entries.pop_front() {
                held -= dropped.len();
            }
        }
    }
}

/// Whether an `If-None-Match` header names `etag`.
fn names_etag(header: Option<&str>, etag: &str) -> bool {
    header.is_some_and(|value| {
        value
            .split(',')
            .map(|candidate| candidate.trim().trim_start_matches("W/"))
            .any(|candidate| candidate == etag || candidate == "*")
    })
}

pub async fn track_waveform(
    State(state): State<Arc<AppState>>,
    AxumPath(track_id): AxumPath<String>,
    headers: HeaderMap,
) -> Response {
    let track = match find_track(&state, &track_id).await {
        Ok(track) => track,
        Err(response) => return response,
    };
    let meta = match std::fs::metadata(&track.path) {
        Ok(meta) => meta,
        Err(e) => {
            error!(track_id, path = %track.path.display(), error = %e, "waveform stat failed");
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("stat failed: {e}"),
            )
                .into_response();
        }
    };
    let rate = pairs_per_second(track.duration);
    let etag = etag(&track.path, &meta, rate);
    let response = Response::builder()
        .header(header::ETAG, &etag)
        // Kept by the browser, but asked about each time: the file may have changed.
        .header(header::CACHE_CONTROL, "private, no-cache");

    let asked = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok());
    if names_etag(asked, &etag) {
        return response
            .status(StatusCode::NOT_MODIFIED)
            .body(Body::empty())
            .unwrap();
    }
    let response = response.header(header::CONTENT_TYPE, "application/octet-stream");

    if let Some(bytes) = CACHE.lock().unwrap().get(&etag) {
        return response
            .header(header::CONTENT_LENGTH, bytes.len())
            .body(Body::from(bytes))
            .unwrap();
    }

    let (tx, rx) = mpsc::channel::<std::io::Result<Bytes>>(8);
    let path = track.path.clone();
    tokio::task::spawn_blocking(move || {
        let mut whole = header_bytes(rate).to_vec();
        if tx
            .blocking_send(Ok(Bytes::copy_from_slice(&whole)))
            .is_err()
        {
            return;
        }
        let outcome = decode(&path, rate, |chunk| {
            whole.extend_from_slice(chunk);
            tx.blocking_send(Ok(Bytes::copy_from_slice(chunk))).is_ok()
        });
        match outcome {
            // Only a file read to its end is worth keeping: one cut short may read further the
            // next time.
            Ok(Outcome::Completed) => CACHE.lock().unwrap().put(etag, Bytes::from(whole)),
            Ok(Outcome::CutShort | Outcome::ClientGone) => {}
            Err(msg) => {
                error!(path = %path.display(), error = %msg, "waveform failed");
                // The headers have gone, so all that's left is to break the body off.
                let _ = tx.blocking_send(Err(std::io::Error::other(msg)));
            }
        }
    });

    response
        .body(Body::from_stream(ReceiverStream::new(rx)))
        .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// A directory of its own for one test's files, removed when dropped.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> TempDir {
            let dir = std::env::temp_dir()
                .join(format!("radiocrate-waveform-{}-{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }

        fn path(&self, file: &str) -> PathBuf {
            self.0.join(file)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// Writes a 16-bit PCM WAV of `frames` frames, each sample given by `sample(frame, channel)`.
    fn write_wav(
        path: &Path,
        rate: u32,
        channels: usize,
        frames: u64,
        sample: impl Fn(u64, usize) -> f32,
    ) {
        let data_len = (frames as usize * channels * 2) as u32;
        let mut bytes = Vec::with_capacity(44 + data_len as usize);
        bytes.extend_from_slice(b"RIFF");
        bytes.extend_from_slice(&(36 + data_len).to_le_bytes());
        bytes.extend_from_slice(b"WAVEfmt ");
        bytes.extend_from_slice(&16_u32.to_le_bytes());
        bytes.extend_from_slice(&1_u16.to_le_bytes()); // PCM
        bytes.extend_from_slice(&(channels as u16).to_le_bytes());
        bytes.extend_from_slice(&rate.to_le_bytes());
        bytes.extend_from_slice(&(rate * channels as u32 * 2).to_le_bytes());
        bytes.extend_from_slice(&(channels as u16 * 2).to_le_bytes());
        bytes.extend_from_slice(&16_u16.to_le_bytes());
        bytes.extend_from_slice(b"data");
        bytes.extend_from_slice(&data_len.to_le_bytes());
        for i in 0..frames {
            for c in 0..channels {
                let v = (f64::from(sample(i, c)) * 32767.0).round() as i16;
                bytes.extend_from_slice(&v.to_le_bytes());
            }
        }
        std::fs::write(path, bytes).unwrap();
    }

    /// The pairs of the file at `path`, as (lowest, highest).
    fn pairs_of(path: &Path, rate: u32) -> Vec<(i8, i8)> {
        let mut bytes = Vec::new();
        let outcome = decode(path, rate, |chunk| {
            bytes.extend_from_slice(chunk);
            true
        })
        .unwrap();
        assert_eq!(outcome, Outcome::Completed);
        bytes
            .chunks_exact(2)
            .map(|pair| (pair[0].cast_signed(), pair[1].cast_signed()))
            .collect()
    }

    #[test]
    fn a_file_gets_a_pair_for_each_stretch_of_its_length() {
        let dir = TempDir::new("length");
        let path = dir.path("two-seconds.wav");
        write_wav(&path, 8000, 1, 16_000, |_, _| 0.0);
        assert_eq!(pairs_of(&path, 200).len(), 400);
        assert_eq!(pairs_of(&path, 20).len(), 40);
    }

    #[test]
    fn a_pair_holds_its_stretchs_lowest_and_highest_samples() {
        let dir = TempDir::new("extremes");
        let path = dir.path("steps.wav");
        // A second of silence, a second swinging between -0.5 and 1, and a second held at 0.25.
        write_wav(&path, 8000, 1, 24_000, |i, _| match i / 8000 {
            0 => 0.0,
            1 if i % 2 == 0 => -0.5,
            1 => 1.0,
            _ => 0.25,
        });
        let pairs = pairs_of(&path, 100);
        assert_eq!(pairs.len(), 300);
        assert!(pairs[..100].iter().all(|&pair| pair == (0, 0)));
        assert!(pairs[100..200].iter().all(|&pair| pair == (-64, 127)));
        assert!(pairs[200..].iter().all(|&pair| pair == (32, 32)));
    }

    #[test]
    fn a_pair_spans_every_channel() {
        let dir = TempDir::new("channels");
        let path = dir.path("stereo.wav");
        write_wav(&path, 8000, 2, 8000, |_, channel| {
            if channel == 0 { -0.25 } else { 0.75 }
        });
        assert!(pairs_of(&path, 50).iter().all(|&pair| pair == (-32, 95)));
    }

    #[test]
    fn a_stretch_that_isnt_a_whole_number_of_frames_still_lands_in_order() {
        let dir = TempDir::new("uneven");
        let path = dir.path("uneven.wav");
        // 44.1 kHz at 200 pairs a second is 220.5 frames to a pair. A spike on frame 22_050, half
        // a second in, belongs to pair 100 and no other.
        write_wav(&path, 44_100, 1, 44_100, |i, _| {
            if i == 22_050 { 1.0 } else { 0.0 }
        });
        let pairs = pairs_of(&path, 200);
        assert_eq!(pairs.len(), 200);
        let loud: Vec<usize> = (0..pairs.len()).filter(|&i| pairs[i].1 > 0).collect();
        assert_eq!(loud, [100]);
    }

    #[test]
    fn decoding_stops_once_nobody_is_listening() {
        let dir = TempDir::new("gone");
        let path = dir.path("long.wav");
        write_wav(&path, 8000, 1, 80_000, |_, _| 0.0);
        let mut chunks = 0;
        let outcome = decode(&path, 200, |_| {
            chunks += 1;
            false
        })
        .unwrap();
        assert_eq!(outcome, Outcome::ClientGone);
        assert_eq!(chunks, 1);
    }

    #[test]
    fn a_file_that_isnt_audio_is_refused() {
        let dir = TempDir::new("not-audio");
        let path = dir.path("notes.flac");
        std::fs::write(&path, b"not audio at all").unwrap();
        assert!(decode(&path, 200, |_| true).is_err());
    }

    #[test]
    fn a_long_file_gets_fewer_pairs_a_second() {
        assert_eq!(pairs_per_second(None), 200);
        assert_eq!(pairs_per_second(Some(240.0)), 200);
        // Three hours: past the most an answer holds at the full rate.
        assert_eq!(pairs_per_second(Some(4.0 * 3600.0)), 138);
        assert_eq!(pairs_per_second(Some(100.0 * 3600.0)), 20);
        // A length that isn't one says nothing.
        assert_eq!(pairs_per_second(Some(f64::NAN)), 200);
        assert_eq!(pairs_per_second(Some(0.0)), 200);
    }

    #[test]
    fn the_answer_starts_with_its_format_and_rate() {
        assert_eq!(header_bytes(200), *b"RCW1\xc8\0\0\0");
    }

    #[test]
    fn the_cache_drops_the_least_recently_used_answer_first() {
        let mut cache = Cache {
            entries: VecDeque::new(),
        };
        let big = || Bytes::from(vec![0; CACHE_BYTES / 2]);
        cache.put("a".into(), big());
        cache.put("b".into(), big());
        // Reading `a` makes `b` the one that has gone longest unread.
        assert!(cache.get("a").is_some());
        cache.put("c".into(), big());
        assert!(cache.get("b").is_none());
        assert!(cache.get("a").is_some());
        assert!(cache.get("c").is_some());
    }

    #[test]
    fn if_none_match_is_read_as_a_list() {
        assert!(names_etag(Some("\"abc\""), "\"abc\""));
        assert!(names_etag(Some("\"x\", W/\"abc\""), "\"abc\""));
        assert!(names_etag(Some("*"), "\"abc\""));
        assert!(!names_etag(Some("\"x\""), "\"abc\""));
        assert!(!names_etag(None, "\"abc\""));
    }
}
