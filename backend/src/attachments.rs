//! Attachments: content the user uploads into an attachment field, stored once on disk under its
//! BLAKE3 hash, with one record in `app.attachment` keyed by that hash. See
//! `specs/2026-11-attachment-fields/spec.md`, and "Attachments" in `DEVELOPMENT.md`.
//!
//! An attachment field is a column of the user's that links to `app.attachment` (a row of
//! `metadata.relationship`), holding the id. Several fields, tables and records can hold the same
//! id, so no record owns an attachment: one nothing holds any more is found by [collection], never
//! by deleting the record that last held it. Deleting an attachment's own record deletes its
//! content (see [`stage`], which the `dml` request uses).
//!
//! **The store** is `<db-dir>/attachments` (the content) and `<db-dir>/thumbnails` (made from it,
//! and disposable):
//!
//! ```text
//! attachments/9c/9c41…e2           one attachment's content: named by its id, no extension
//! attachments/.incoming/<uuid>     an upload in progress
//! attachments/.trash/9c41…e2       collected, or being deleted; kept 30 days
//! thumbnails/v1/9c/9c41…e2/…       its thumbnails: `<N>.avif` per size, or `failed`
//! ```
//!
//! There's no extension because the scanner takes a file for audio by its extension, and it skips
//! the database directory besides.
//!
//! **The routes:** `POST /api/attachments` ([`upload`]), `GET`/`HEAD
//! /api/attachments/{id}/content` ([`content`]) and `GET /api/attachments/{id}/thumbnail?size=N`
//! ([`thumbnail`], made by the `thumbnails` crate).
//!
//! [collection]: collect_attachments

use std::collections::HashSet;
use std::fmt::Write as _;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use api_schema::{AttachmentRow, CLIENT_ID_HEADER};
use axum::Json;
use axum::body::Body;
use axum::extract::{Path as AxumPath, Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use duckdb::{Connection, params};
use serde::Deserialize;
use serde_json::json;
use tokio::io::AsyncWriteExt;
use tokio_stream::StreamExt;
use tower::ServiceExt;
use tower_http::services::ServeFile;
use tracing::{error, info, warn};

use crate::server::AppState;

pub(crate) use thumbnails::THUMBNAIL_VERSION;
use thumbnails::{Outcome, RUNGS, Thumbnailer};

/// The default for `--max-upload-size`, in megabytes of 10⁶ bytes. It stays under the 100 MB a
/// request can carry through Cloudflare's plans below Enterprise.
pub const DEFAULT_MAX_UPLOAD_MB: u64 = 100;

/// What's served, and stored, for content nothing says the type of.
const OCTET_STREAM: &str = "application/octet-stream";

/// How many of the content's first bytes [`sniff`] looks at.
pub(crate) const SNIFF_LEN: usize = 64;

/// How old an attachment's record must be before collection takes it for unreferenced: long enough
/// for an attachment uploaded into a form that hasn't been saved yet.
const GRACE_DAYS: u32 = 7;
/// How old content with no record, or an upload left in `.incoming`, must be before collection
/// clears it away. An upload's content is on disk a moment before its record is.
const STRAY_AGE: Duration = Duration::from_hours(24);
/// How long collected content stays in `.trash`.
const TRASH_KEPT: Duration = Duration::from_hours(30 * 24);
/// How often collection runs, after the run at startup.
const COLLECTION_INTERVAL: Duration = Duration::from_hours(24);

/// Where a library's attachments are kept, and how large an upload it takes.
pub struct AttachmentStore {
    /// `<db-dir>/attachments`.
    content: PathBuf,
    /// `<db-dir>/thumbnails`.
    thumbnails: PathBuf,
    /// The largest upload taken, in bytes (`--max-upload-size`).
    pub max_upload_size: u64,
    /// Makes the thumbnails, a few at a time.
    thumbnailer: Arc<Thumbnailer>,
}

impl AttachmentStore {
    /// The store in the database directory `db_dir`. Nothing is created until something is stored.
    #[must_use]
    pub fn new(db_dir: &Path, max_upload_size: u64) -> Self {
        AttachmentStore {
            content: db_dir.join("attachments"),
            thumbnails: db_dir.join("thumbnails"),
            max_upload_size,
            thumbnailer: Arc::new(Thumbnailer::new()),
        }
    }

    /// Where the content of the attachment `id` is kept. `id` must be one ([`is_id`]).
    pub(crate) fn content_path(&self, id: &str) -> PathBuf {
        self.content.join(&id[..2]).join(id)
    }

    /// Where the thumbnails of the attachment `id` are kept, for this [`THUMBNAIL_VERSION`].
    pub(crate) fn thumbnail_dir(&self, id: &str) -> PathBuf {
        self.thumbnails
            .join(THUMBNAIL_VERSION)
            .join(&id[..2])
            .join(id)
    }

    /// Stores `content`, held in memory (a cover the scanner found), unless the same content is
    /// already there, and answers its id. Its record is the caller's to insert ([`record`]).
    pub(crate) fn put(&self, content: &[u8]) -> io::Result<String> {
        let id = blake3::hash(content).to_hex().to_string();
        let dest = self.content_path(&id);
        if dest.is_file() {
            // Fresh, so that collection doesn't take it for unrecorded before its record is in.
            if let Err(e) = touch(&dest) {
                warn!(path = %dest.display(), "couldn't freshen an attachment's content: {e}");
            }
            return Ok(id);
        }
        let incoming = self.incoming();
        fs::create_dir_all(&incoming)?;
        let temp = incoming.join(uuid::Uuid::new_v4().to_string());
        let written = (|| {
            let mut file = fs::File::create(&temp)?;
            io::Write::write_all(&mut file, content)?;
            file.sync_all()?;
            fs::create_dir_all(dest.parent().expect("content is in a folder"))?;
            fs::rename(&temp, &dest)
        })();
        if written.is_err() {
            let _ = fs::remove_file(&temp);
        }
        written.map(|()| id)
    }

    fn incoming(&self) -> PathBuf {
        self.content.join(".incoming")
    }

    fn trash(&self) -> PathBuf {
        self.content.join(".trash")
    }
}

/// Whether `id` has the form of an attachment's id: 64 lowercase hex characters, a BLAKE3 hash.
/// Checked before any path is built from one.
pub(crate) fn is_id(id: &str) -> bool {
    id.len() == 64 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

// --- Media types -----------------------------------------------------------------------------

/// The type `first`, the content's first bytes (up to [`SNIFF_LEN`] of them), says the content
/// is, by its signature, or `None` if it matches none of them. A match is authoritative: it's
/// what an upload records whatever the browser said, and what thumbnails go by.
pub(crate) fn sniff(first: &[u8]) -> Option<&'static str> {
    if first.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if first.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if first.starts_with(b"GIF87a") || first.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if first.len() >= 12 && first.starts_with(b"RIFF") && &first[8..12] == b"WEBP" {
        Some("image/webp")
    } else if is_avif(first) {
        Some("image/avif")
    } else if first.starts_with(b"BM") {
        Some("image/bmp")
    } else if first.starts_with(b"II*\0") || first.starts_with(b"MM\0*") {
        Some("image/tiff")
    } else if first.starts_with(b"%PDF-") {
        Some("application/pdf")
    } else {
        None
    }
}

/// Whether `first` begins an ISO media file (`….ftyp`) branded AVIF: `avif` (a still) or `avis`
/// (a sequence), as its major brand or one of its compatible ones.
fn is_avif(first: &[u8]) -> bool {
    if first.len() < 12 || &first[4..8] != b"ftyp" {
        return false;
    }
    let box_size = u32::from_be_bytes([first[0], first[1], first[2], first[3]]) as usize;
    let end = box_size.min(first.len());
    let compatible = first.get(16..end).unwrap_or_default().chunks_exact(4);
    std::iter::once(&first[8..12])
        .chain(compatible)
        .any(|brand| brand == b"avif" || brand == b"avis")
}

/// The type an upload records: what [`sniff`] says of `first`, the content's first bytes; else
/// `declared`, the browser's `Content-Type`, as a bare `type/subtype` if it parses as one; else
/// `application/octet-stream`.
pub(crate) fn media_type(first: &[u8], declared: Option<&str>) -> String {
    sniff(first)
        .map(str::to_owned)
        .or_else(|| declared.and_then(bare_media_type))
        .unwrap_or_else(|| OCTET_STREAM.to_owned())
}

/// `value`, a `Content-Type`, as a bare `type/subtype`, lowercased and without its parameters, or
/// `None` if it isn't one.
fn bare_media_type(value: &str) -> Option<String> {
    let essence = value.split(';').next()?.trim();
    let (kind, subtype) = essence.split_once('/')?;
    let token = |part: &str| !part.is_empty() && part.bytes().all(is_token_byte);
    (token(kind) && token(subtype)).then(|| essence.to_ascii_lowercase())
}

/// Whether `b` may be part of an HTTP token (RFC 9110's `tchar`).
fn is_token_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b)
}

/// Whether content of the type `mime` is served under its own type and shown in place. Anything
/// else is sent as `application/octet-stream`, to be downloaded: these responses come from the
/// app's own origin, so an attachment shown as HTML or SVG would run its script as the app.
fn is_inline(mime: &str) -> bool {
    matches!(
        mime,
        "image/jpeg"
            | "image/png"
            | "image/gif"
            | "image/webp"
            | "image/avif"
            | "image/bmp"
            | "image/tiff"
            | "application/pdf"
            | "text/plain"
    ) || mime.starts_with("audio/")
        || mime.starts_with("video/")
}

/// The extension a download of content of the type `mime` is named with, if it has one here.
/// Our own table: `mime_guess` is only a dependency of tower-http's.
fn extension(mime: &str) -> Option<&'static str> {
    Some(match mime {
        "image/jpeg" => "jpg",
        "image/png" => "png",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/avif" => "avif",
        "image/bmp" => "bmp",
        "image/tiff" => "tif",
        "application/pdf" => "pdf",
        "text/plain" => "txt",
        "audio/mpeg" | "audio/mp3" => "mp3",
        "audio/flac" | "audio/x-flac" => "flac",
        "audio/ogg" | "application/ogg" => "ogg",
        "audio/opus" => "opus",
        "audio/mp4" | "audio/x-m4a" | "audio/m4a" => "m4a",
        "audio/wav" | "audio/x-wav" | "audio/wave" | "audio/vnd.wave" => "wav",
        "video/mp4" => "mp4",
        "video/webm" | "audio/webm" => "webm",
        "application/zip" | "application/x-zip-compressed" => "zip",
        _ => return None,
    })
}

// --- Upload ----------------------------------------------------------------------------------

/// `POST /api/attachments`: stores the body, which is the content itself, and answers its
/// [`AttachmentRow`]. Content that's already there answers its existing record.
///
/// The body is streamed to `.incoming/<uuid>`, hashed and counted on the way, so nothing beyond a
/// chunk is held in memory; then renamed to its place by its hash, and its record inserted.
pub(crate) async fn upload(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Body,
) -> Response {
    let limit = state.attachments.max_upload_size;
    let declared_length = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse::<u64>().ok());
    match declared_length {
        Some(length) if length > limit => return too_large(limit),
        Some(0) => return empty_upload(),
        _ => {}
    }
    let declared_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let origin = headers
        .get(CLIENT_ID_HEADER)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);

    let received = match receive(&state.attachments, body).await {
        Ok(received) => received,
        Err(Refusal::TooLarge) => return too_large(limit),
        Err(Refusal::Empty) => return empty_upload(),
        Err(Refusal::BrokenOff(e)) => {
            warn!(error = %e, "an upload broke off");
            return (StatusCode::BAD_REQUEST, "the upload broke off").into_response();
        }
        Err(Refusal::Failed(e)) => {
            error!(error = %e, "couldn't store an upload");
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                "couldn't store the upload",
            )
                .into_response();
        }
    };

    let stored = tokio::task::spawn_blocking(move || {
        place(&state.attachments, &received)?;
        let mime = media_type(&received.first, declared_type.as_deref());
        let dimensions = image_dimensions(&state.attachments, &received.id);
        state.write(origin.as_deref(), &[], |conn| {
            record(conn, &received.id, &mime, received.size, dimensions)
        })
    })
    .await;
    match stored {
        Ok(Ok(row)) => Json(row).into_response(),
        Ok(Err(e)) => {
            error!(error = %e, "couldn't record an upload");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "couldn't record the upload",
            )
                .into_response()
        }
        Err(_) => {
            error!("an upload's task panicked");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "the upload's task panicked",
            )
                .into_response()
        }
    }
}

/// The `413` for an upload over `limit` bytes, saying the limit.
fn too_large(limit: u64) -> Response {
    (
        StatusCode::PAYLOAD_TOO_LARGE,
        Json(json!({ "maxUploadSize": limit })),
    )
        .into_response()
}

fn empty_upload() -> Response {
    (StatusCode::BAD_REQUEST, "the upload is empty").into_response()
}

/// Why an upload wasn't stored.
enum Refusal {
    TooLarge,
    Empty,
    /// The body stopped coming: the client went away, say.
    BrokenOff(String),
    /// The server couldn't write it.
    Failed(String),
}

impl From<io::Error> for Refusal {
    fn from(e: io::Error) -> Self {
        Refusal::Failed(e.to_string())
    }
}

/// An upload written to `.incoming`, not yet in its place.
struct Received {
    temp: PathBuf,
    id: String,
    size: u64,
    /// Its first bytes, up to [`SNIFF_LEN`] of them.
    first: Vec<u8>,
}

/// Streams `body` to a new file in `.incoming`, hashing and counting it. Whatever goes wrong, the
/// file is removed.
async fn receive(store: &AttachmentStore, body: Body) -> Result<Received, Refusal> {
    let incoming = store.incoming();
    tokio::fs::create_dir_all(&incoming).await?;
    let temp = incoming.join(uuid::Uuid::new_v4().to_string());
    let written = write_incoming(&temp, body, store.max_upload_size).await;
    match written {
        Ok((hash, size, first)) => Ok(Received {
            temp,
            id: hash.to_hex().to_string(),
            size,
            first,
        }),
        Err(refusal) => {
            if let Err(e) = tokio::fs::remove_file(&temp).await
                && e.kind() != io::ErrorKind::NotFound
            {
                warn!(path = %temp.display(), "couldn't remove a refused upload: {e}");
            }
            Err(refusal)
        }
    }
}

/// Writes `body` to `temp`, up to `limit` bytes, and `fsync`s it. Its hash, size and first bytes.
async fn write_incoming(
    temp: &Path,
    body: Body,
    limit: u64,
) -> Result<(blake3::Hash, u64, Vec<u8>), Refusal> {
    let mut file = tokio::fs::File::create(temp).await?;
    let mut hasher = blake3::Hasher::new();
    let mut size: u64 = 0;
    let mut first = Vec::with_capacity(SNIFF_LEN);
    let mut stream = body.into_data_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| Refusal::BrokenOff(e.to_string()))?;
        size += chunk.len() as u64;
        if size > limit {
            return Err(Refusal::TooLarge);
        }
        hasher.update(&chunk);
        if first.len() < SNIFF_LEN {
            let take = (SNIFF_LEN - first.len()).min(chunk.len());
            first.extend_from_slice(&chunk[..take]);
        }
        file.write_all(&chunk).await?;
    }
    if size == 0 {
        return Err(Refusal::Empty);
    }
    file.flush().await?;
    file.sync_all().await?;
    Ok((hasher.finalize(), size, first))
}

/// Moves a received upload to its place by its id, or, if that content is already there, removes
/// it. Two identical uploads racing both rename onto the same name with the same bytes, which is
/// harmless.
fn place(store: &AttachmentStore, received: &Received) -> Result<(), String> {
    let dest = store.content_path(&received.id);
    let placed = if dest.is_file() {
        // Fresh, so that collection's sweep, which leaves content less than a day old alone,
        // can't take it for unrecorded before its record is in.
        if let Err(e) = touch(&dest) {
            warn!(path = %dest.display(), "couldn't freshen an attachment's content: {e}");
        }
        fs::remove_file(&received.temp)
    } else {
        fs::create_dir_all(dest.parent().expect("content is in a folder"))
            .and_then(|()| fs::rename(&received.temp, &dest))
    };
    placed.map_err(|e| {
        let _ = fs::remove_file(&received.temp);
        format!("couldn't put an upload in its place: {e}")
    })
}

/// Sets `path`'s modified time to now.
fn touch(path: &Path) -> io::Result<()> {
    fs::File::options()
        .append(true)
        .open(path)?
        .set_modified(SystemTime::now())
}

/// Inserts the record of the content `id`, unless there is one, and answers the record.
/// `dimensions` are its width and height, for an image thumbnails can be made of.
pub(crate) fn record(
    conn: &Connection,
    id: &str,
    mime: &str,
    size: u64,
    dimensions: Option<(i32, i32)>,
) -> Result<AttachmentRow, String> {
    let size = i64::try_from(size).map_err(|e| e.to_string())?;
    let (width, height) = dimensions.unzip();
    conn.execute(
        "INSERT INTO app.attachment (id, mime, size, width, height) VALUES (?, ?, ?, ?, ?) \
         ON CONFLICT DO NOTHING",
        params![id, mime, size, width, height],
    )
    .map_err(|e| format!("couldn't insert the attachment's record: {e}"))?;
    read_row(conn, id)
        .map_err(|e| format!("couldn't read the attachment's record: {e}"))?
        .ok_or_else(|| "the attachment's record went as it was inserted".to_string())
}

/// The record of the attachment `id`, if there is one.
pub(crate) fn read_row(conn: &Connection, id: &str) -> duckdb::Result<Option<AttachmentRow>> {
    let mut stmt = conn.prepare(
        "SELECT id, mime, size, width, height, strftime(added, '%Y-%m-%d %H:%M:%S') \
         FROM app.attachment WHERE id = ?",
    )?;
    let mut rows = stmt.query_map([id], |row| {
        Ok(AttachmentRow {
            id: row.get(0)?,
            mime: row.get(1)?,
            size: row.get(2)?,
            width: row.get(3)?,
            height: row.get(4)?,
            added: row.get(5)?,
        })
    })?;
    rows.next().transpose()
}

// --- Content ---------------------------------------------------------------------------------

#[derive(Deserialize)]
pub(crate) struct ContentParams {
    /// The name to download the content under, which makes the response a download. Sanitized,
    /// and given the extension for the attachment's type.
    download: Option<String>,
}

/// `GET` or `HEAD /api/attachments/{id}/content[?download=<name>]`: the attachment's content,
/// with ranges, under its own type if that's one shown in place ([`is_inline`]), and cached for
/// good, since the bytes behind an id can't change.
pub(crate) async fn content(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(params): Query<ContentParams>,
    request: Request,
) -> Response {
    if !is_id(&id) {
        return (StatusCode::NOT_FOUND, "no such attachment").into_response();
    }
    // On a blocking thread, as every handler's database work is: the connection lock can be held
    // a while.
    let lookup = {
        let state = Arc::clone(&state);
        let id = id.clone();
        tokio::task::spawn_blocking(move || state.read(|conn| read_mime(conn, &id))).await
    };
    let mime = match lookup {
        Ok(Ok(Some(mime))) => mime,
        Ok(Ok(None)) => return (StatusCode::NOT_FOUND, "no such attachment").into_response(),
        Ok(Err(e)) => {
            error!(id, error = %e, "attachment lookup failed");
            return (StatusCode::INTERNAL_SERVER_ERROR, "database error").into_response();
        }
        Err(_) => {
            error!(id, "attachment lookup task panicked");
            return (StatusCode::INTERNAL_SERVER_ERROR, "lookup panicked").into_response();
        }
    };

    let path = state.attachments.content_path(&id);
    if !path.is_file() {
        // The record and the store disagree: collected, or deleted by hand. Only the log says
        // where it was looked for.
        warn!(id, path = %path.display(), "attachment content missing on disk");
        return (StatusCode::NOT_FOUND, "attachment content missing").into_response();
    }

    let etag = format!("\"{id}\"");
    let mut response = if names_etag(request.headers(), &etag) {
        StatusCode::NOT_MODIFIED.into_response()
    } else {
        match ServeFile::new(&path).oneshot(request).await {
            Ok(response) => response.into_response(),
            Err(e) => {
                error!(id, path = %path.display(), error = %e, "serving an attachment failed");
                return (StatusCode::INTERNAL_SERVER_ERROR, "read failed").into_response();
            }
        }
    };

    let status = response.status();
    let inline = is_inline(&mime);
    let headers = response.headers_mut();
    if status == StatusCode::OK || status == StatusCode::PARTIAL_CONTENT {
        let served = if inline { mime.as_str() } else { OCTET_STREAM };
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_str(served).unwrap_or(HeaderValue::from_static(OCTET_STREAM)),
        );
        headers.insert(
            header::CONTENT_DISPOSITION,
            disposition(&id, &mime, inline, params.download.as_deref()),
        );
    }
    headers.insert(header::ETAG, HeaderValue::from_str(&etag).expect("hex"));
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=31536000, immutable"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    // Content shown in place can't run script as the app, even if it's HTML in disguise. A PDF
    // too: Chromium shows one in a sandbox, opened directly, in an iframe or in an `<object>`.
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("sandbox"),
    );
    response
}

/// The recorded type of the attachment `id`, if it has a record.
fn read_mime(conn: &Connection, id: &str) -> duckdb::Result<Option<String>> {
    let mut stmt = conn.prepare("SELECT mime FROM app.attachment WHERE id = ?")?;
    let mut rows = stmt.query_map([id], |row| row.get(0))?;
    rows.next().transpose()
}

/// Whether the request's `If-None-Match` names `etag` (or `*`).
fn names_etag(headers: &HeaderMap, etag: &str) -> bool {
    headers
        .get_all(header::IF_NONE_MATCH)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .map(|tag| tag.trim().trim_start_matches("W/"))
        .any(|tag| tag == etag || tag == "*")
}

/// The `Content-Disposition` of the attachment `id`, of the type `mime`: `inline` for a type
/// shown in place when no download was asked for, else a download under its name.
fn disposition(id: &str, mime: &str, inline: bool, download: Option<&str>) -> HeaderValue {
    if inline && download.is_none() {
        return HeaderValue::from_static("inline");
    }
    let name = download_name(id, mime, download);
    let fallback: String = name
        .chars()
        .map(|c| if c.is_ascii() { c } else { '_' })
        .collect();
    let value = format!(
        "attachment; filename=\"{fallback}\"; filename*=UTF-8''{}",
        percent_encode(&name)
    );
    HeaderValue::from_str(&value).unwrap_or(HeaderValue::from_static("attachment"))
}

/// The name the attachment `id`, of the type `mime`, downloads under: `download` sanitized, or
/// `attachment-<the id's first 12 characters>` if that leaves nothing, with the extension for its
/// type, unless the name already ends with it.
fn download_name(id: &str, mime: &str, download: Option<&str>) -> String {
    let base = download
        .map(sanitize_name)
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| format!("attachment-{}", &id[..12]));
    match extension(mime) {
        Some(ext) if !base.to_lowercase().ends_with(&format!(".{ext}")) => {
            format!("{base}.{ext}")
        }
        _ => base,
    }
}

/// The longest a download's name is before its extension, in bytes.
const NAME_BYTES: usize = 150;

/// `name` fit to name a file: control characters and `/\:*?"<>|` removed, runs of whitespace
/// made one space, trimmed, and cut at [`NAME_BYTES`] on a character boundary.
fn sanitize_name(name: &str) -> String {
    let kept: String = name
        .chars()
        .filter(|c| !c.is_control() && !"/\\:*?\"<>|".contains(*c))
        .collect();
    let mut name = kept.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.len() > NAME_BYTES {
        let mut end = NAME_BYTES;
        while !name.is_char_boundary(end) {
            end -= 1;
        }
        name.truncate(end);
        name.truncate(name.trim_end().len());
    }
    name
}

/// `value` percent-encoded as RFC 8187's `ext-value` wants it: everything but `attr-char`.
fn percent_encode(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for b in value.bytes() {
        if b.is_ascii_alphanumeric() || b"!#$&+-.^_`|~".contains(&b) {
            out.push(char::from(b));
        } else {
            let _ = write!(out, "%{b:02X}");
        }
    }
    out
}

// --- Thumbnails ------------------------------------------------------------------------------

#[derive(Deserialize)]
pub(crate) struct ThumbnailParams {
    /// The side of the box the thumbnail fits, in pixels: one of the [`RUNGS`].
    size: Option<String>,
}

/// `GET /api/attachments/{id}/thumbnail?size=N`: an AVIF of the image attachment `id` fitting
/// `N` × `N`, from the cache or made now (by the `thumbnails` crate). No database: the
/// content's path and the thumbnail's follow from the id, so a page of results asking for dozens
/// waits on no query.
///
/// `400` for a size that isn't a rung, `404` for no content, and `415` for content no thumbnail
/// can be made of, with its sniffed type as `{"mime": …}` (`null` when nothing matched), so that
/// the client can pick an icon. `415` rather than `404`, so that it can become `200` when more
/// kinds get thumbnails.
pub(crate) async fn thumbnail(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Query(params): Query<ThumbnailParams>,
    headers: HeaderMap,
) -> Response {
    if !is_id(&id) {
        return (StatusCode::NOT_FOUND, "no such attachment").into_response();
    }
    let Some(size) = params
        .size
        .and_then(|size| size.parse::<u32>().ok())
        .filter(|size| RUNGS.contains(size))
    else {
        let rungs = RUNGS.map(|rung| rung.to_string()).join(", ");
        return (
            StatusCode::BAD_REQUEST,
            format!("the size must be one of {rungs}"),
        )
            .into_response();
    };
    let store = &state.attachments;
    let content = store.content_path(&id);
    let etag = format!("\"{id}-{size}-{THUMBNAIL_VERSION}\"");
    if !content.is_file() {
        return (StatusCode::NOT_FOUND, "no such attachment").into_response();
    }
    if names_etag(&headers, &etag) {
        return thumbnail_headers(StatusCode::NOT_MODIFIED.into_response(), &etag);
    }

    let first = match first_bytes_async(&content).await {
        Ok(first) => first,
        Err(e) => {
            error!(id, path = %content.display(), error = %e, "reading an attachment failed");
            return (StatusCode::INTERNAL_SERVER_ERROR, "read failed").into_response();
        }
    };
    let sniffed = sniff(&first);
    let Some(format) = sniffed.and_then(thumbnails::decodable) else {
        return no_thumbnail(sniffed);
    };
    let made = store
        .thumbnailer
        .thumbnail(&content, format, &store.thumbnail_dir(&id), size)
        .await;
    let path = match made {
        Outcome::Made(path) => path,
        Outcome::Undecodable => return no_thumbnail(sniffed),
        Outcome::Failed(e) => {
            error!(id, size, error = %e, "making a thumbnail failed");
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                "making the thumbnail failed",
            )
                .into_response();
        }
    };
    match tokio::fs::read(&path).await {
        Ok(avif) => {
            let response = (
                [
                    (header::CONTENT_TYPE, HeaderValue::from_static("image/avif")),
                    (header::CONTENT_LENGTH, HeaderValue::from(avif.len())),
                ],
                avif,
            )
                .into_response();
            thumbnail_headers(response, &etag)
        }
        Err(e) => {
            error!(id, path = %path.display(), error = %e, "reading a thumbnail failed");
            (StatusCode::INTERNAL_SERVER_ERROR, "read failed").into_response()
        }
    }
}

/// The `415` for content no thumbnail can be made of, saying what it was sniffed as.
fn no_thumbnail(sniffed: Option<&str>) -> Response {
    (
        StatusCode::UNSUPPORTED_MEDIA_TYPE,
        Json(json!({ "mime": sniffed })),
    )
        .into_response()
}

/// `response` with the headers a thumbnail is served with: its `etag`, cached for good, since
/// what's behind it can't change.
fn thumbnail_headers(mut response: Response, etag: &str) -> Response {
    let headers = response.headers_mut();
    headers.insert(header::ETAG, HeaderValue::from_str(etag).expect("hex"));
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=31536000, immutable"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    response
}

/// The first bytes of the content at `path`, up to [`SNIFF_LEN`] of them.
async fn first_bytes_async(path: &Path) -> io::Result<Vec<u8>> {
    use tokio::io::AsyncReadExt as _;
    let mut first = Vec::with_capacity(SNIFF_LEN);
    tokio::fs::File::open(path)
        .await?
        .take(SNIFF_LEN as u64)
        .read_to_end(&mut first)
        .await?;
    Ok(first)
}

/// The first bytes of the content at `path`, up to [`SNIFF_LEN`] of them.
fn first_bytes(path: &Path) -> io::Result<Vec<u8>> {
    use std::io::Read as _;
    let mut first = Vec::with_capacity(SNIFF_LEN);
    fs::File::open(path)?
        .take(SNIFF_LEN as u64)
        .read_to_end(&mut first)?;
    Ok(first)
}

/// The width and height of the attachment `id`, as it's shown (after its EXIF orientation), if
/// it's an image thumbnails can be made of; read from its header alone.
fn image_dimensions(store: &AttachmentStore, id: &str) -> Option<(i32, i32)> {
    let path = store.content_path(id);
    let format = thumbnails::decodable(sniff(&first_bytes(&path).ok()?)?)?;
    match thumbnails::dimensions(&path, format) {
        Ok((width, height)) => Some((i32::try_from(width).ok()?, i32::try_from(height).ok()?)),
        Err(e) => {
            warn!(id, "couldn't read an image attachment's dimensions: {e}");
            None
        }
    }
}

/// Fills in the width and height of every image attachment recorded without them: those uploaded
/// before the server read them. One that won't decode stays without, to be tried again next time.
/// Answers how many were filled in.
pub fn backfill_dimensions(state: &AppState) -> usize {
    let ids: Vec<String> = match state.read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id FROM app.attachment \
             WHERE (width IS NULL OR height IS NULL) AND mime LIKE 'image/%' ORDER BY id",
        )?;
        stmt.query_map([], |row| row.get(0))?.collect()
    }) {
        Ok(ids) => ids,
        Err(e) => {
            warn!(error = %e, "couldn't read the attachments lacking dimensions");
            return 0;
        }
    };
    let found: Vec<(String, (i32, i32))> = ids
        .into_iter()
        .filter(|id| is_id(id))
        .filter_map(|id| image_dimensions(&state.attachments, &id).map(|size| (id, size)))
        .collect();
    if found.is_empty() {
        return 0;
    }
    let filled = state.write(None, &[], |conn| {
        let mut stmt = conn
            .prepare("UPDATE app.attachment SET width = ?, height = ? WHERE id = ?")
            .map_err(|e| e.to_string())?;
        for (id, (width, height)) in &found {
            stmt.execute(params![width, height, id])
                .map_err(|e| e.to_string())?;
        }
        Ok(found.len())
    });
    match filled {
        Ok(filled) => {
            info!(filled, "filled in image attachments' dimensions");
            filled
        }
        Err(e) => {
            warn!(error = %e, "couldn't fill in image attachments' dimensions");
            0
        }
    }
}

// --- Removal ---------------------------------------------------------------------------------

/// What becomes of content moved aside by [`stage`] once its records' deletion has committed.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Disposal {
    /// Removed: its record was deleted on purpose (a `dml` request).
    Remove,
    /// Kept in `.trash` for [`TRASH_KEPT`]: collection took it for unreferenced, which a database
    /// restored from an older backup can disagree with.
    Trash,
}

/// Attachments' content moved aside, awaiting the outcome of the transaction that deletes their
/// records.
#[must_use = "moved content is left in the trash unless finished or restored"]
pub(crate) struct Staged<'a> {
    store: &'a AttachmentStore,
    disposal: Disposal,
    /// Every attachment whose record goes, whether its content was there or not.
    ids: Vec<String>,
    /// `(where it was, where it is now, its size)` for the content moved.
    moves: Vec<(PathBuf, PathBuf, u64)>,
}

/// Moves the content of each of the attachments `ids` aside, into `.trash`, while the transaction
/// that deletes their records is still open. Content already missing is passed over. Fails, with
/// everything already moved put back, on content that can't be moved.
pub(crate) fn stage<'a>(
    store: &'a AttachmentStore,
    ids: &[String],
    disposal: Disposal,
) -> Result<Staged<'a>, String> {
    let mut staged = Staged {
        store,
        disposal,
        ids: Vec::with_capacity(ids.len()),
        moves: Vec::new(),
    };
    for id in ids.iter().filter(|id| is_id(id)) {
        staged.ids.push(id.clone());
        let original = store.content_path(id);
        let size = match fs::metadata(&original) {
            Ok(meta) => meta.len(),
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => {
                staged.restore();
                return Err(format!("Couldn’t delete the attachment {id}: {e}."));
            }
        };
        let trashed = store.trash().join(id);
        let moved =
            fs::create_dir_all(store.trash()).and_then(|()| fs::rename(&original, &trashed));
        if let Err(e) = moved {
            staged.restore();
            return Err(format!("Couldn’t delete the attachment {id}: {e}."));
        }
        // A rename keeps the old modified time, and the trash's 30 days count from now.
        if let Err(e) = touch(&trashed) {
            warn!(path = %trashed.display(), "couldn't date trashed content: {e}");
        }
        staged.moves.push((original, trashed, size));
    }
    Ok(staged)
}

impl Staged<'_> {
    /// Puts back what was moved aside, when the records' deletion won't happen after all.
    pub(crate) fn restore(self) {
        for (original, trashed, _) in self.moves.iter().rev() {
            if let Err(e) = fs::rename(trashed, original) {
                error!(
                    path = %original.display(),
                    trashed = %trashed.display(),
                    "couldn't put back an attachment's content after a deletion failed: {e}"
                );
            }
        }
    }

    /// Once the records' deletion has committed: removes the content moved aside, unless it's
    /// [`Disposal::Trash`], and each attachment's thumbnails. Answers how many were moved, and
    /// their bytes.
    pub(crate) fn finish(self) -> (usize, u64) {
        if self.disposal == Disposal::Remove {
            for (original, trashed, _) in &self.moves {
                if let Err(e) = fs::remove_file(trashed)
                    && e.kind() != io::ErrorKind::NotFound
                {
                    warn!(
                        path = %original.display(),
                        trashed = %trashed.display(),
                        "couldn't remove a deleted attachment's content: {e}"
                    );
                }
            }
        }
        for id in &self.ids {
            remove_all(&self.store.thumbnail_dir(id));
        }
        let bytes = self.moves.iter().map(|(_, _, size)| size).sum();
        (self.moves.len(), bytes)
    }
}

/// Removes `path`, a folder with everything in it or a file, logging any failure but its being
/// gone already.
fn remove_all(path: &Path) {
    let removed = if path.is_dir() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    };
    if let Err(e) = removed
        && e.kind() != io::ErrorKind::NotFound
    {
        warn!(path = %path.display(), "couldn't remove from the attachment store: {e}");
    }
}

// --- Collection ------------------------------------------------------------------------------

/// What one run of [`collect_attachments`] did.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Collected {
    /// Whether the database part was skipped, for a relationship naming a column that isn't there.
    pub skipped_records: bool,
    /// Records of unreferenced attachments deleted.
    pub records: usize,
    /// Content moved to the trash, for those records or for having none, and its bytes.
    pub trashed: usize,
    pub trashed_bytes: u64,
    /// What was removed from the disk for good: expired trash and abandoned uploads.
    pub removed: usize,
    pub freed_bytes: u64,
}

/// Runs collection now, before the server takes requests, and then every 24 hours.
pub fn start_collection(state: &Arc<AppState>) {
    collect_attachments(state);
    let state = Arc::clone(state);
    tokio::spawn(async move {
        let start = tokio::time::Instant::now() + COLLECTION_INTERVAL;
        let mut timer = tokio::time::interval_at(start, COLLECTION_INTERVAL);
        timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            timer.tick().await;
            let state = Arc::clone(&state);
            if tokio::task::spawn_blocking(move || collect_attachments(&state))
                .await
                .is_err()
            {
                error!("attachment collection panicked");
            }
        }
    });
}

/// Collects unreferenced attachments, then sweeps the store.
///
/// 1. Reads every `metadata.relationship` row into `app.attachment`. If any names a table or
///    column that isn't there (one renamed from a `DuckDB` client, say), the database part is
///    skipped: that column's attachments would be taken for unreferenced.
/// 2. Deletes the records, added over [`GRACE_DAYS`] ago, that no such column holds, under
///    [`AppState::write`] so that no upload's insert interleaves, and moves their content to the
///    trash.
/// 3. Sweeps the disk: content with no record and abandoned uploads, a day old; thumbnails of
///    another version or of content that's gone; trash past [`TRASH_KEPT`].
pub fn collect_attachments(state: &AppState) -> Collected {
    let store = &state.attachments;
    let mut collected = Collected::default();
    match state.write_mut(None, &[], |conn| collect_records(conn, store)) {
        Ok(Some((records, trashed, bytes))) => {
            collected.records = records;
            collected.trashed = trashed;
            collected.trashed_bytes = bytes;
        }
        Ok(None) => collected.skipped_records = true,
        Err(e) => {
            warn!(error = %e, "couldn't collect unreferenced attachments");
            collected.skipped_records = true;
        }
    }
    match state.read(recorded_ids) {
        Ok(recorded) => sweep(store, &recorded, &mut collected),
        Err(e) => warn!(error = %e, "couldn't read the attachments' records to sweep the store"),
    }
    if collected.records + collected.trashed + collected.removed > 0 {
        info!(
            records = collected.records,
            trashed = collected.trashed,
            trashed_bytes = collected.trashed_bytes,
            removed = collected.removed,
            freed_bytes = collected.freed_bytes,
            "collected attachments"
        );
    }
    collected
}

/// A link into `app.attachment`: the schema, table and column holding attachments' ids.
struct AttachmentLink {
    schema: String,
    table: String,
    column: String,
}

/// Deletes unreferenced attachments' records and trashes their content: the records deleted, the
/// content moved, and its bytes. `None` if a relationship into `app.attachment` dangles.
fn collect_records(
    conn: &mut Connection,
    store: &AttachmentStore,
) -> Result<Option<(usize, usize, u64)>, String> {
    let links = attachment_links(conn).map_err(|e| e.to_string())?;
    let mut dangling = Vec::new();
    for link in &links {
        if !column_exists(conn, link).map_err(|e| e.to_string())? {
            dangling.push(format!("{}.{}.{}", link.schema, link.table, link.column));
        }
    }
    if !dangling.is_empty() {
        warn!(
            ?dangling,
            "a relationship into app.attachment names a column that isn't there, so no \
             attachment's record is collected until it's fixed"
        );
        return Ok(None);
    }

    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let ids: Vec<String> = {
        let mut stmt = tx
            .prepare(&unreferenced_sql(&links))
            .map_err(|e| e.to_string())?;
        stmt.query_map([], |row| row.get(0))
            .and_then(Iterator::collect)
            .map_err(|e| format!("couldn't delete unreferenced attachments: {e}"))?
    };
    let staged = stage(store, &ids, Disposal::Trash)?;
    if let Err(e) = tx.commit() {
        staged.restore();
        return Err(e.to_string());
    }
    let (trashed, bytes) = staged.finish();
    Ok(Some((ids.len(), trashed, bytes)))
}

/// Every relationship into `app.attachment`.
fn attachment_links(conn: &Connection) -> duckdb::Result<Vec<AttachmentLink>> {
    let mut stmt = conn.prepare(
        "SELECT schema_name, table_name, column_name FROM metadata.relationship \
         WHERE target_schema_name = 'app' AND target_table_name = 'attachment' \
         ORDER BY ALL",
    )?;
    stmt.query_map([], |row| {
        Ok(AttachmentLink {
            schema: row.get(0)?,
            table: row.get(1)?,
            column: row.get(2)?,
        })
    })?
    .collect()
}

fn column_exists(conn: &Connection, link: &AttachmentLink) -> duckdb::Result<bool> {
    conn.query_row(
        "SELECT count(*) > 0 FROM duckdb_columns() \
         WHERE database_name = current_database() \
           AND schema_name = ? AND table_name = ? AND column_name = ?",
        params![link.schema, link.table, link.column],
        |row| row.get(0),
    )
}

/// The statement deleting every record of `app.attachment` added over [`GRACE_DAYS`] ago that no
/// column of `links` holds, returning their ids.
fn unreferenced_sql(links: &[AttachmentLink]) -> String {
    use crate::dml::quote_ident;
    let mut sql = format!(
        "DELETE FROM app.attachment \
         WHERE added < CAST(now() AS TIMESTAMP) - INTERVAL {GRACE_DAYS} DAY"
    );
    for link in links {
        let _ = write!(
            sql,
            " AND NOT EXISTS (SELECT 1 FROM {}.{} AS referrer \
             WHERE CAST(referrer.{} AS VARCHAR) = attachment.id)",
            quote_ident(&link.schema),
            quote_ident(&link.table),
            quote_ident(&link.column),
        );
    }
    sql.push_str(" RETURNING id");
    sql
}

fn recorded_ids(conn: &Connection) -> duckdb::Result<HashSet<String>> {
    let mut stmt = conn.prepare("SELECT id FROM app.attachment")?;
    stmt.query_map([], |row| row.get(0))?.collect()
}

/// Whether `meta`'s modified time is more than `age` before `now`.
fn older_than(meta: &fs::Metadata, age: Duration, now: SystemTime) -> bool {
    meta.modified()
        .ok()
        .and_then(|modified| now.duration_since(modified).ok())
        .is_some_and(|elapsed| elapsed > age)
}

/// The entries of `dir`, or none if it can't be read (as when it isn't there yet).
fn entries(dir: &Path) -> impl Iterator<Item = fs::DirEntry> {
    fs::read_dir(dir).into_iter().flatten().flatten()
}

/// Sweeps the store's disk, given the ids `recorded`.
fn sweep(store: &AttachmentStore, recorded: &HashSet<String>, collected: &mut Collected) {
    let now = SystemTime::now();

    // Trash past its time, first, so nothing trashed below is looked at.
    for entry in entries(&store.trash()) {
        let Ok(meta) = entry.metadata() else { continue };
        if older_than(&meta, TRASH_KEPT, now) {
            remove_all(&entry.path());
            collected.removed += 1;
            collected.freed_bytes += meta.len();
        }
    }

    // Uploads abandoned in `.incoming`.
    for entry in entries(&store.incoming()) {
        let Ok(meta) = entry.metadata() else { continue };
        if older_than(&meta, STRAY_AGE, now) {
            remove_all(&entry.path());
            collected.removed += 1;
            collected.freed_bytes += meta.len();
        }
    }

    // Content with no record: an insert that failed, or a record deleted from a DuckDB client.
    for shard in entries(&store.content) {
        if shard.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        for entry in entries(&shard.path()) {
            let name = entry.file_name().to_string_lossy().into_owned();
            if !is_id(&name) || recorded.contains(&name) {
                continue;
            }
            let Ok(meta) = entry.metadata() else { continue };
            if !older_than(&meta, STRAY_AGE, now) {
                continue;
            }
            let trashed = store.trash().join(&name);
            match fs::create_dir_all(store.trash())
                .and_then(|()| fs::rename(entry.path(), &trashed))
            {
                Ok(()) => {
                    if let Err(e) = touch(&trashed) {
                        warn!(path = %trashed.display(), "couldn't date trashed content: {e}");
                    }
                    collected.trashed += 1;
                    collected.trashed_bytes += meta.len();
                }
                Err(e) => warn!(
                    path = %entry.path().display(),
                    "couldn't trash an attachment's content with no record: {e}"
                ),
            }
        }
    }

    // Thumbnails of another version, or of content that's gone.
    for entry in entries(&store.thumbnails) {
        if entry.file_name() != THUMBNAIL_VERSION {
            remove_all(&entry.path());
        }
    }
    for shard in entries(&store.thumbnails.join(THUMBNAIL_VERSION)) {
        for entry in entries(&shard.path()) {
            let name = entry.file_name().to_string_lossy().into_owned();
            if !is_id(&name) || !store.content_path(&name).is_file() {
                remove_all(&entry.path());
            }
        }
    }
}

#[cfg(test)]
mod tests;
