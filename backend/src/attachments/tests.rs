use super::*;

use axum::body::to_bytes;
use axum::http::{Method, Request as HttpRequest};
use serde_json::Value;

/// A PNG's signature and a little more: enough for [`sniff`], which is all an upload looks at.
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR not really a picture";
const PDF: &[u8] = b"%PDF-1.4\n% not really a document";

/// A library of its own for one test: a fresh database, and a database directory in a scratch
/// folder that's removed when it's dropped.
struct Library {
    dir: PathBuf,
    state: Arc<AppState>,
}

impl Library {
    fn new() -> Self {
        Self::with_limit(1_000_000)
    }

    fn with_limit(max_upload_size: u64) -> Self {
        let dir =
            std::env::temp_dir().join(format!("radiocrate-attachments-{}", uuid::Uuid::new_v4()));
        let db_dir = dir.join(".radiocrate");
        fs::create_dir_all(&db_dir).unwrap();
        let mut conn = Connection::open_in_memory().unwrap();
        crate::db::migrate_through(&mut conn, u32::MAX);
        let state = crate::server::app_state(
            conn,
            dir.clone(),
            db_dir,
            max_upload_size,
            "test".into(),
            "test".into(),
        );
        Library { dir, state }
    }

    fn store(&self) -> &AttachmentStore {
        &self.state.attachments
    }

    async fn send(&self, request: HttpRequest<Body>) -> Response {
        crate::server::router(Arc::clone(&self.state))
            .oneshot(request)
            .await
            .unwrap()
    }

    /// Uploads `bytes` as a browser would, with their length and the type it guessed.
    async fn upload(&self, bytes: &[u8], content_type: Option<&str>) -> Response {
        let mut request = HttpRequest::post("/attachments")
            .header(header::CONTENT_LENGTH, bytes.len().to_string());
        if let Some(content_type) = content_type {
            request = request.header(header::CONTENT_TYPE, content_type);
        }
        self.send(request.body(Body::from(bytes.to_vec())).unwrap())
            .await
    }

    /// Uploads `bytes`, which must be taken, and answers their record.
    async fn upload_row(&self, bytes: &[u8]) -> AttachmentRow {
        let response = self.upload(bytes, None).await;
        assert_eq!(response.status(), StatusCode::OK);
        serde_json::from_slice(&body(response).await).unwrap()
    }

    async fn get(&self, uri: &str, headers: &[(header::HeaderName, &str)]) -> Response {
        let mut request = HttpRequest::get(uri);
        for (name, value) in headers {
            request = request.header(name, *value);
        }
        self.send(request.body(Body::empty()).unwrap()).await
    }

    fn sql(&self, sql: &str) {
        self.state
            .write(None, &[], |conn| {
                conn.execute_batch(sql).map_err(|e| e.to_string())
            })
            .unwrap();
    }

    fn count(&self, sql: &str) -> i64 {
        self.state
            .read(|conn| conn.query_row(sql, [], |row| row.get(0)))
            .unwrap()
    }

    /// The names in `relative`, a folder of the database directory, sorted; none if it isn't
    /// there.
    fn names(&self, relative: &str) -> Vec<String> {
        let mut names: Vec<String> = entries(&self.state.db_dir.join(relative))
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    /// Makes a thumbnail of `id`, as phase 3 would.
    fn thumbnail(&self, id: &str) -> PathBuf {
        let dir = self.store().thumbnail_dir(id);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("128.avif"), b"avif").unwrap();
        dir
    }

    /// Makes an attachment field: a column `column` on `table` that links to `app.attachment`.
    fn attachment_field(&self, table: &str, column: &str) {
        self.sql(&format!(
            "ALTER TABLE {table} ADD COLUMN {column} VARCHAR; \
             INSERT INTO metadata.relationship \
               (schema_name, table_name, column_name, target_schema_name, target_table_name) \
             VALUES ('main', '{table}', '{column}', 'app', 'attachment');"
        ));
    }

    /// Dates every attachment's record `days` back.
    fn age_records(&self, days: u32) {
        self.sql(&format!(
            "UPDATE app.attachment SET added = CAST(now() AS TIMESTAMP) - INTERVAL {days} DAY"
        ));
    }

    fn dml(&self, params: Value) -> Result<Value, crate::rpc::RpcErr> {
        crate::dml::handle(&self.state, None, params)
    }
}

impl Drop for Library {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

async fn body(response: Response) -> Vec<u8> {
    to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap()
        .to_vec()
}

fn hash(bytes: &[u8]) -> String {
    blake3::hash(bytes).to_hex().to_string()
}

/// Sets `path`'s modified time `days` back.
fn age(path: &Path, days: u64) {
    fs::File::options()
        .append(true)
        .open(path)
        .unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(days * 24 * 60 * 60))
        .unwrap();
}

fn header_of<'a>(response: &'a Response, name: &header::HeaderName) -> Option<&'a str> {
    response.headers().get(name).map(|v| v.to_str().unwrap())
}

// --- Upload ----------------------------------------------------------------------------------

#[tokio::test]
async fn an_upload_is_stored_under_its_hash_and_answers_its_row() {
    let library = Library::new();
    let response = library.upload(PNG, Some("application/octet-stream")).await;
    assert_eq!(response.status(), StatusCode::OK);
    let row: AttachmentRow = serde_json::from_slice(&body(response).await).unwrap();

    let id = hash(PNG);
    assert_eq!(row.id, id);
    // The bytes say PNG, which is authoritative over the browser's guess.
    assert_eq!(row.mime, "image/png");
    assert_eq!(row.size, i64::try_from(PNG.len()).unwrap());
    assert_eq!((row.width, row.height), (None, None));
    assert_eq!(
        row.added.len(),
        "2026-01-15 12:00:00".len(),
        "{}",
        row.added
    );
    assert_eq!(fs::read(library.store().content_path(&id)).unwrap(), PNG);
    assert_eq!(library.names("attachments"), vec![".incoming", &id[..2]]);
    assert!(library.names("attachments/.incoming").is_empty());
    assert_eq!(library.count("SELECT count(*) FROM app.attachment"), 1);
}

#[tokio::test]
async fn the_same_content_again_answers_the_same_row_and_stores_nothing_new() {
    let library = Library::new();
    let first = library.upload_row(b"some notes").await;
    let response = library.upload(b"some notes", Some("text/markdown")).await;
    let again: AttachmentRow = serde_json::from_slice(&body(response).await).unwrap();

    assert_eq!(again, first);
    assert_eq!(library.count("SELECT count(*) FROM app.attachment"), 1);
    assert_eq!(
        library.names(&format!("attachments/{}", &first.id[..2])),
        vec![first.id.clone()]
    );
    assert!(library.names("attachments/.incoming").is_empty());
}

#[tokio::test]
async fn an_empty_upload_is_refused() {
    let library = Library::new();
    assert_eq!(
        library.upload(b"", None).await.status(),
        StatusCode::BAD_REQUEST
    );
    // And with no length to say so up front.
    let response = library
        .send(
            HttpRequest::post("/attachments")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert_eq!(library.count("SELECT count(*) FROM app.attachment"), 0);
    assert!(library.names("attachments/.incoming").is_empty());
}

#[tokio::test]
async fn too_large_by_its_length_is_refused_up_front() {
    let library = Library::with_limit(10);
    let response = library.upload(b"eleven byte", None).await;
    assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let said: Value = serde_json::from_slice(&body(response).await).unwrap();
    assert_eq!(said, json!({ "maxUploadSize": 10 }));
    assert!(library.names("attachments").is_empty());

    // Exactly the limit is taken.
    assert_eq!(
        library.upload(b"ten bytes!", None).await.status(),
        StatusCode::OK
    );
}

#[tokio::test]
async fn too_large_mid_stream_is_refused_and_leaves_nothing() {
    let library = Library::with_limit(10);
    let chunks: Vec<Result<bytes::Bytes, io::Error>> = vec![
        Ok(bytes::Bytes::from_static(b"six by")),
        Ok(bytes::Bytes::from_static(b"six by")),
    ];
    // Streamed, with no `Content-Length` to refuse it by.
    let response = library
        .send(
            HttpRequest::post("/attachments")
                .body(Body::from_stream(tokio_stream::iter(chunks)))
                .unwrap(),
        )
        .await;
    assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let said: Value = serde_json::from_slice(&body(response).await).unwrap();
    assert_eq!(said, json!({ "maxUploadSize": 10 }));
    assert!(library.names("attachments/.incoming").is_empty());
    assert_eq!(library.names("attachments"), vec![".incoming"]);
    assert_eq!(library.count("SELECT count(*) FROM app.attachment"), 0);
}

#[tokio::test]
async fn content_gone_from_disk_is_restored_by_uploading_it_again() {
    let library = Library::new();
    let first = library.upload_row(PNG).await;
    let path = library.store().content_path(&first.id);
    fs::remove_file(&path).unwrap();
    assert_eq!(
        library
            .get(&format!("/attachments/{}/content", first.id), &[])
            .await
            .status(),
        StatusCode::NOT_FOUND
    );

    let again = library.upload_row(PNG).await;
    assert_eq!(again, first);
    assert_eq!(fs::read(&path).unwrap(), PNG);
}

#[tokio::test]
async fn the_browsers_type_is_taken_when_the_bytes_say_nothing() {
    let library = Library::new();
    let response = library
        .upload(b"plain words", Some("Text/Plain; charset=utf-8"))
        .await;
    let row: AttachmentRow = serde_json::from_slice(&body(response).await).unwrap();
    assert_eq!(row.mime, "text/plain");

    let response = library.upload(b"other words", None).await;
    let row: AttachmentRow = serde_json::from_slice(&body(response).await).unwrap();
    assert_eq!(row.mime, "application/octet-stream");
}

// --- Sniffing --------------------------------------------------------------------------------

#[test]
fn each_signature_is_sniffed() {
    let cases: &[(&[u8], &str)] = &[
        (b"\xFF\xD8\xFF\xE0\0\x10JFIF", "image/jpeg"),
        (PNG, "image/png"),
        (b"GIF87a\x01\0", "image/gif"),
        (b"GIF89a\x01\0", "image/gif"),
        (b"RIFF\x24\0\0\0WEBPVP8 ", "image/webp"),
        (b"\0\0\0\x1cftypavif\0\0\0\0avifmif1", "image/avif"),
        (b"\0\0\0\x1cftypavis\0\0\0\0avismsf1", "image/avif"),
        // A still branded by its compatible brands alone.
        (b"\0\0\0\x1cftypmif1\0\0\0\0mif1avif", "image/avif"),
        (b"BM\x36\0\0\0", "image/bmp"),
        (b"II*\0\x08\0\0\0", "image/tiff"),
        (b"MM\0*\0\0\0\x08", "image/tiff"),
        (PDF, "application/pdf"),
    ];
    for (bytes, mime) in cases {
        assert_eq!(sniff(bytes), Some(*mime), "{bytes:?}");
        // Authoritative over whatever the browser said.
        assert_eq!(media_type(bytes, Some("text/html")), *mime);
    }
    for bytes in [
        &b""[..],
        b"\xFF\xD8",
        b"RIFF\x24\0\0\0WAVEfmt ",
        // An MP4 is an ISO media file too, but not an AVIF.
        b"\0\0\0\x18ftypmp42\0\0\0\0mp42isom",
        // A brand past the end of the `ftyp` box isn't one of its brands.
        b"\0\0\0\x10ftypmp42\0\0\0\0avif",
        b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>",
    ] {
        assert_eq!(sniff(bytes), None, "{bytes:?}");
    }
}

#[test]
fn the_browsers_type_is_the_fallback_and_octet_stream_the_last() {
    let text = b"words";
    assert_eq!(media_type(text, Some("text/plain")), "text/plain");
    assert_eq!(
        media_type(text, Some(" Audio/FLAC ; foo=bar")),
        "audio/flac"
    );
    assert_eq!(media_type(text, Some("image/svg+xml")), "image/svg+xml");
    for declared in [
        None,
        Some(""),
        Some("text"),
        Some("text/"),
        Some("/plain"),
        Some("a b/c"),
    ] {
        assert_eq!(
            media_type(text, declared),
            "application/octet-stream",
            "{declared:?}"
        );
    }
}

// --- Content ---------------------------------------------------------------------------------

#[tokio::test]
async fn an_id_of_the_wrong_form_or_with_nothing_behind_it_is_404() {
    let library = Library::new();
    let row = library.upload_row(PNG).await;
    let uppercase = row.id.to_uppercase();
    let unknown = hash(b"never uploaded");
    for id in [
        "abc",
        "../../radiocrate.db",
        uppercase.as_str(),
        unknown.as_str(),
    ] {
        let response = library
            .get(&format!("/attachments/{id}/content"), &[])
            .await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{id}");
    }
    // A record whose content is gone.
    fs::remove_file(library.store().content_path(&row.id)).unwrap();
    let response = library
        .get(&format!("/attachments/{}/content", row.id), &[])
        .await;
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn content_is_served_whole_with_its_headers() {
    let library = Library::new();
    let row = library.upload_row(PNG).await;
    let response = library
        .get(&format!("/attachments/{}/content", row.id), &[])
        .await;

    assert_eq!(response.status(), StatusCode::OK);
    let expected = [
        (header::CONTENT_TYPE, "image/png".to_string()),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_string()),
        (header::CONTENT_DISPOSITION, "inline".to_string()),
        (header::CONTENT_LENGTH, PNG.len().to_string()),
        (header::ACCEPT_RANGES, "bytes".to_string()),
        (header::ETAG, format!("\"{}\"", row.id)),
        (
            header::CACHE_CONTROL,
            "private, max-age=31536000, immutable".to_string(),
        ),
        (header::CONTENT_SECURITY_POLICY, "sandbox".to_string()),
    ];
    for (name, value) in &expected {
        assert_eq!(header_of(&response, name), Some(value.as_str()), "{name}");
    }
    assert!(header_of(&response, &header::LAST_MODIFIED).is_some());
    assert_eq!(body(response).await, PNG);
}

#[tokio::test]
async fn head_answers_the_headers_alone() {
    let library = Library::new();
    let row = library.upload_row(PNG).await;
    let response = library
        .send(
            HttpRequest::builder()
                .method(Method::HEAD)
                .uri(format!("/attachments/{}/content", row.id))
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        header_of(&response, &header::CONTENT_TYPE),
        Some("image/png")
    );
    let length = PNG.len().to_string();
    assert_eq!(
        header_of(&response, &header::CONTENT_LENGTH),
        Some(length.as_str())
    );
    assert!(body(response).await.is_empty());
}

#[tokio::test]
async fn a_range_is_206_and_one_past_the_end_is_416() {
    let library = Library::new();
    let row = library.upload_row(PNG).await;
    let uri = format!("/attachments/{}/content", row.id);

    let response = library.get(&uri, &[(header::RANGE, "bytes=1-3")]).await;
    assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(
        header_of(&response, &header::CONTENT_TYPE),
        Some("image/png")
    );
    let range = format!("bytes 1-3/{}", PNG.len());
    assert_eq!(
        header_of(&response, &header::CONTENT_RANGE),
        Some(range.as_str())
    );
    assert_eq!(body(response).await, &PNG[1..=3]);

    let response = library.get(&uri, &[(header::RANGE, "bytes=1000-")]).await;
    assert_eq!(response.status(), StatusCode::RANGE_NOT_SATISFIABLE);
}

#[tokio::test]
async fn if_none_match_naming_it_is_304() {
    let library = Library::new();
    let row = library.upload_row(PNG).await;
    let uri = format!("/attachments/{}/content", row.id);
    let etag = format!("\"{}\"", row.id);

    for asked in [
        etag.clone(),
        format!("\"other\", W/{etag}"),
        "*".to_string(),
    ] {
        let response = library.get(&uri, &[(header::IF_NONE_MATCH, &asked)]).await;
        assert_eq!(response.status(), StatusCode::NOT_MODIFIED, "{asked}");
        assert_eq!(header_of(&response, &header::ETAG), Some(etag.as_str()));
        assert!(body(response).await.is_empty());
    }
    let response = library
        .get(&uri, &[(header::IF_NONE_MATCH, "\"something else\"")])
        .await;
    assert_eq!(response.status(), StatusCode::OK);
}

#[tokio::test]
async fn a_type_not_shown_in_place_is_downloaded_as_octet_stream() {
    let library = Library::new();
    let svg = b"<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>";
    let response = library.upload(svg, Some("image/svg+xml")).await;
    let row: AttachmentRow = serde_json::from_slice(&body(response).await).unwrap();
    assert_eq!(row.mime, "image/svg+xml");

    let response = library
        .get(&format!("/attachments/{}/content", row.id), &[])
        .await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        header_of(&response, &header::CONTENT_TYPE),
        Some("application/octet-stream")
    );
    let name = format!("attachment-{}", &row.id[..12]);
    assert_eq!(
        header_of(&response, &header::CONTENT_DISPOSITION),
        Some(format!("attachment; filename=\"{name}\"; filename*=UTF-8''{name}").as_str())
    );
    assert_eq!(
        header_of(&response, &header::CONTENT_SECURITY_POLICY),
        Some("sandbox")
    );

    // A type edited by hand to one that would run is a download too.
    library.sql(&format!(
        "UPDATE app.attachment SET mime = 'text/html' WHERE id = '{}'",
        row.id
    ));
    let response = library
        .get(&format!("/attachments/{}/content", row.id), &[])
        .await;
    assert_eq!(
        header_of(&response, &header::CONTENT_TYPE),
        Some("application/octet-stream")
    );
}

#[tokio::test]
async fn a_pdf_is_shown_in_place_in_the_sandbox() {
    let library = Library::new();
    let row = library.upload_row(PDF).await;
    let response = library
        .get(&format!("/attachments/{}/content", row.id), &[])
        .await;
    assert_eq!(
        header_of(&response, &header::CONTENT_TYPE),
        Some("application/pdf")
    );
    assert_eq!(
        header_of(&response, &header::CONTENT_DISPOSITION),
        Some("inline")
    );
    assert_eq!(
        header_of(&response, &header::CONTENT_SECURITY_POLICY),
        Some("sandbox")
    );
}

#[tokio::test]
async fn a_download_is_named_sanitized_with_its_extension() {
    let library = Library::new();
    let row = library.upload_row(PNG).await;
    let short = &row.id[..12];
    let cases = [
        (
            "My%20%22cover%22%2F%20%20art",
            "attachment; filename=\"My cover art.png\"; filename*=UTF-8''My%20cover%20art.png"
                .to_string(),
        ),
        (
            "Caf%C3%A9",
            "attachment; filename=\"Caf_.png\"; filename*=UTF-8''Caf%C3%A9.png".to_string(),
        ),
        (
            "back.PNG",
            "attachment; filename=\"back.PNG\"; filename*=UTF-8''back.PNG".to_string(),
        ),
        (
            "%2F%2F%3A%0A",
            format!(
                "attachment; filename=\"attachment-{short}.png\"; \
                 filename*=UTF-8''attachment-{short}.png"
            ),
        ),
    ];
    for (asked, disposition) in cases {
        let response = library
            .get(
                &format!("/attachments/{}/content?download={asked}", row.id),
                &[],
            )
            .await;
        assert_eq!(response.status(), StatusCode::OK);
        // Still its own type: a download names it, it doesn't change it.
        assert_eq!(
            header_of(&response, &header::CONTENT_TYPE),
            Some("image/png")
        );
        assert_eq!(
            header_of(&response, &header::CONTENT_DISPOSITION),
            Some(disposition.as_str()),
            "{asked}"
        );
    }
}

#[test]
fn a_name_is_sanitized() {
    assert_eq!(sanitize_name("  a\tb  c\u{7}d \n "), "ab cd");
    assert_eq!(sanitize_name(r#"a/b\c:d*e?f"g<h>i|j"#), "abcdefghij");
    // Cut at 150 bytes, on a character boundary: "é" is two.
    let long = format!("a{}", "é".repeat(100));
    let cut = sanitize_name(&long);
    assert_eq!(cut.len(), 149);
    assert!(long.starts_with(&cut));
    // And trimmed again after the cut.
    let spaced = format!("{} b", "a".repeat(149));
    assert_eq!(sanitize_name(&spaced), "a".repeat(149));
}

// --- dml -------------------------------------------------------------------------------------

fn delete_attachment(op: &str, id: &str) -> Value {
    json!({
        "id": op,
        "operation": "delete",
        "schema": "app",
        "table": "attachment",
        "where": { "id": id },
    })
}

#[tokio::test]
async fn deleting_attachment_records_removes_their_content_and_thumbnails() {
    let library = Library::new();
    let gone = library.upload_row(PNG).await;
    let kept = library.upload_row(PDF).await;
    let gone_thumbnails = library.thumbnail(&gone.id);
    let kept_thumbnails = library.thumbnail(&kept.id);
    // Content already missing is no failure.
    let missing = library.upload_row(b"missing").await;
    fs::remove_file(library.store().content_path(&missing.id)).unwrap();

    library
        .dml(json!({ "operations": [
            delete_attachment("a", &gone.id),
            delete_attachment("b", &missing.id),
        ]}))
        .unwrap();

    assert_eq!(library.count("SELECT count(*) FROM app.attachment"), 1);
    assert!(!library.store().content_path(&gone.id).exists());
    assert!(!gone_thumbnails.exists());
    assert!(library.store().content_path(&kept.id).is_file());
    assert!(kept_thumbnails.join("128.avif").is_file());
    assert!(library.names("attachments/.trash").is_empty());
}

#[tokio::test]
async fn a_deletion_that_doesnt_commit_puts_the_content_back() {
    let library = Library::new();
    let row = library.upload_row(PNG).await;
    let thumbnails = library.thumbnail(&row.id);
    let path = library.store().content_path(&row.id);

    let staged = stage(
        library.store(),
        std::slice::from_ref(&row.id),
        Disposal::Remove,
    )
    .unwrap();
    assert!(!path.exists(), "the content wasn't moved aside");
    staged.restore();

    assert_eq!(fs::read(&path).unwrap(), PNG);
    assert!(thumbnails.join("128.avif").is_file());
    assert!(library.names("attachments/.trash").is_empty());
}

#[tokio::test]
async fn deleting_an_attachment_a_field_still_holds_is_refused() {
    let library = Library::new();
    let row = library.upload_row(PNG).await;
    // `album.cover` is the app's own attachment field (migration 0029).
    library.sql(&format!(
        "INSERT INTO album (id, title, cover) VALUES (uuid(), 'Held', '{}')",
        row.id
    ));

    let err = library
        .dml(json!({ "operations": [delete_attachment("a", &row.id)] }))
        .unwrap_err();

    assert!(err.message.contains("album"), "{}", err.message);
    assert_eq!(library.count("SELECT count(*) FROM app.attachment"), 1);
    assert_eq!(
        fs::read(library.store().content_path(&row.id)).unwrap(),
        PNG
    );
}

// --- Collection ------------------------------------------------------------------------------

#[tokio::test]
async fn collection_leaves_an_attachment_within_its_grace_period() {
    let library = Library::new();
    let row = library.upload_row(PNG).await;
    library.age_records(6);

    let collected = collect_attachments(&library.state);

    assert_eq!(collected, Collected::default());
    assert_eq!(library.count("SELECT count(*) FROM app.attachment"), 1);
    assert!(library.store().content_path(&row.id).is_file());
}

#[tokio::test]
async fn collection_trashes_an_unreferenced_attachment_past_its_grace_period() {
    let library = Library::new();
    let row = library.upload_row(PNG).await;
    let thumbnails = library.thumbnail(&row.id);
    age(&library.store().content_path(&row.id), 10);
    library.age_records(8);

    let collected = collect_attachments(&library.state);

    assert_eq!(
        collected,
        Collected {
            records: 1,
            trashed: 1,
            trashed_bytes: PNG.len() as u64,
            ..Collected::default()
        }
    );
    assert_eq!(library.count("SELECT count(*) FROM app.attachment"), 0);
    assert!(!library.store().content_path(&row.id).exists());
    assert!(!thumbnails.exists());
    let trashed = library.store().trash().join(&row.id);
    assert_eq!(fs::read(&trashed).unwrap(), PNG);
    // Dated now, for the trash's 30 days, though the content was older.
    let age = SystemTime::now()
        .duration_since(fs::metadata(&trashed).unwrap().modified().unwrap())
        .unwrap();
    assert!(age < Duration::from_mins(1), "{age:?}");

    // Uploading it again brings it back.
    let again = library.upload_row(PNG).await;
    assert_eq!(again.id, row.id);
    assert_eq!(
        fs::read(library.store().content_path(&row.id)).unwrap(),
        PNG
    );
}

#[tokio::test]
async fn a_reference_through_either_of_two_relationships_keeps_an_attachment() {
    let library = Library::new();
    let cover = library.upload_row(PNG).await;
    let picture = library.upload_row(PDF).await;
    let neither = library.upload_row(b"held by nothing").await;
    // `album.cover` is the app's own; `artist.picture` the user's.
    library.attachment_field("artist", "picture");
    library.sql(&format!(
        "INSERT INTO album (id, title, cover) VALUES (uuid(), 'A', '{}'), (uuid(), 'B', NULL);
         INSERT INTO artist (id, name, picture) VALUES (uuid(), 'C', '{}');",
        cover.id, picture.id
    ));
    library.age_records(30);

    let collected = collect_attachments(&library.state);

    assert_eq!(collected.records, 1);
    let mut left: Vec<String> = library
        .state
        .read(recorded_ids)
        .unwrap()
        .into_iter()
        .collect();
    left.sort();
    let mut expected = vec![cover.id, picture.id];
    expected.sort();
    assert_eq!(left, expected);
    assert_eq!(library.names("attachments/.trash"), vec![neither.id]);
}

#[tokio::test]
async fn a_dangling_relationship_skips_collecting_records() {
    let library = Library::new();
    let row = library.upload_row(PNG).await;
    library.attachment_field("album", "booklet");
    // Renamed from a DuckDB client, which leaves the relationship naming the old column.
    library.sql("ALTER TABLE album RENAME COLUMN booklet TO scans");
    library.age_records(30);

    let collected = collect_attachments(&library.state);

    assert!(collected.skipped_records);
    assert_eq!(collected.records, 0);
    assert_eq!(library.count("SELECT count(*) FROM app.attachment"), 1);
    assert!(library.store().content_path(&row.id).is_file());
}

#[tokio::test]
async fn the_trash_is_kept_30_days() {
    let library = Library::new();
    let trash = library.store().trash();
    fs::create_dir_all(&trash).unwrap();
    let (old, recent) = (hash(b"old"), hash(b"recent"));
    fs::write(trash.join(&old), b"old").unwrap();
    fs::write(trash.join(&recent), b"recent").unwrap();
    age(&trash.join(&old), 31);
    age(&trash.join(&recent), 29);

    let collected = collect_attachments(&library.state);

    assert_eq!((collected.removed, collected.freed_bytes), (1, 3));
    assert_eq!(library.names("attachments/.trash"), vec![recent]);
}

#[tokio::test]
async fn the_sweep_clears_unrecorded_content_stale_uploads_and_stray_thumbnails() {
    let library = Library::new();
    let recorded = library.upload_row(PNG).await;
    age(&library.store().content_path(&recorded.id), 10);
    let recorded_thumbnails = library.thumbnail(&recorded.id);

    // Content with no record: one a day old, and one just arrived, whose record may be on its way.
    let (stale, fresh) = (hash(b"stale"), hash(b"fresh"));
    for (id, bytes) in [(&stale, &b"stale"[..]), (&fresh, &b"fresh"[..])] {
        let path = library.store().content_path(id);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, bytes).unwrap();
    }
    age(&library.store().content_path(&stale), 2);
    // Uploads left in `.incoming`.
    let incoming = library.store().incoming();
    fs::write(incoming.join("abandoned"), b"half an upload").unwrap();
    fs::write(incoming.join("in-progress"), b"an upload").unwrap();
    age(&incoming.join("abandoned"), 2);
    // Thumbnails of another version, and of content that's gone.
    let old_version = library.state.db_dir.join("thumbnails/v0/9c");
    fs::create_dir_all(&old_version).unwrap();
    let orphan_thumbnails = library.thumbnail(&hash(b"long gone"));

    let collected = collect_attachments(&library.state);

    assert_eq!(collected.records, 0);
    assert_eq!((collected.trashed, collected.trashed_bytes), (1, 5));
    assert_eq!((collected.removed, collected.freed_bytes), (1, 14));
    assert_eq!(library.names("attachments/.trash"), vec![stale.clone()]);
    assert!(!library.store().content_path(&stale).exists());
    assert!(library.store().content_path(&fresh).is_file());
    assert!(library.store().content_path(&recorded.id).is_file());
    assert_eq!(library.names("attachments/.incoming"), vec!["in-progress"]);
    assert_eq!(library.names("thumbnails"), vec![THUMBNAIL_VERSION]);
    assert!(!orphan_thumbnails.exists());
    assert!(recorded_thumbnails.join("128.avif").is_file());
}

// --- Thumbnails ------------------------------------------------------------------------------

/// `picture` as a PNG.
fn png(picture: &image::DynamicImage) -> Vec<u8> {
    let mut out = io::Cursor::new(Vec::new());
    picture.write_to(&mut out, image::ImageFormat::Png).unwrap();
    out.into_inner()
}

/// A `width` × `height` picture whose left half is red and right half blue.
fn halves(width: u32, height: u32) -> image::RgbImage {
    image::RgbImage::from_fn(width, height, |x, _| {
        if x < width / 2 {
            image::Rgb([255, 0, 0])
        } else {
            image::Rgb([0, 0, 255])
        }
    })
}

/// A PNG of [`halves`].
fn halves_png(width: u32, height: u32) -> Vec<u8> {
    png(&image::DynamicImage::ImageRgb8(halves(width, height)))
}

/// A JPEG of `picture` whose EXIF says to show it with `orientation` (1 to 8).
fn jpeg_with_orientation(picture: &image::RgbImage, orientation: u16) -> Vec<u8> {
    use image::ImageEncoder as _;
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

/// Whether an AVIF carries an alpha plane: an auxiliary image of the alpha kind.
fn has_alpha_plane(avif: &[u8]) -> bool {
    avif.windows(15).any(|w| w == b"auxiliary:alpha")
}

impl Library {
    async fn thumbnail_of(&self, id: &str, size: &str) -> Response {
        self.get(&format!("/attachments/{id}/thumbnail?size={size}"), &[])
            .await
    }

    /// The thumbnail of `bytes`, uploaded, at `size`, which must be made.
    async fn avif(&self, bytes: &[u8], size: u32) -> Vec<u8> {
        let row = self.upload_row(bytes).await;
        let response = self.thumbnail_of(&row.id, &size.to_string()).await;
        assert_eq!(response.status(), StatusCode::OK);
        body(response).await
    }

    fn decodes(&self) -> usize {
        self.store().thumbnailer.decodes()
    }
}

#[tokio::test]
async fn a_thumbnail_is_an_avif_with_its_headers() {
    let library = Library::new();
    let row = library.upload_row(&halves_png(300, 200)).await;
    let response = library.thumbnail_of(&row.id, "64").await;

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        header_of(&response, &header::CONTENT_TYPE),
        Some("image/avif")
    );
    let etag = format!("\"{}-64-{THUMBNAIL_VERSION}\"", row.id);
    assert_eq!(header_of(&response, &header::ETAG), Some(etag.as_str()));
    assert_eq!(
        header_of(&response, &header::CACHE_CONTROL),
        Some("private, max-age=31536000, immutable")
    );
    assert_eq!(
        header_of(&response, &header::X_CONTENT_TYPE_OPTIONS),
        Some("nosniff")
    );
    let length: usize = header_of(&response, &header::CONTENT_LENGTH)
        .unwrap()
        .parse()
        .unwrap();
    let avif = body(response).await;
    assert_eq!(avif.len(), length);
    assert_eq!(sniff(&avif), Some("image/avif"));
    assert_eq!(avif_size(&avif), (64, 43));
    assert!(
        library
            .store()
            .thumbnail_dir(&row.id)
            .join("64.avif")
            .is_file()
    );

    let again = library
        .get(
            &format!("/attachments/{}/thumbnail?size=64", row.id),
            &[(header::IF_NONE_MATCH, &etag)],
        )
        .await;
    assert_eq!(again.status(), StatusCode::NOT_MODIFIED);
    assert_eq!(header_of(&again, &header::ETAG), Some(etag.as_str()));
}

#[tokio::test]
async fn a_thumbnail_answers_400_404_and_415() {
    let library = Library::new();
    let picture = library.upload_row(&halves_png(40, 40)).await;
    for size in ["", "100", "4096", "abc", "-64"] {
        let response = library.thumbnail_of(&picture.id, size).await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST, "size {size:?}");
    }
    let no_size = library
        .get(&format!("/attachments/{}/thumbnail", picture.id), &[])
        .await;
    assert_eq!(no_size.status(), StatusCode::BAD_REQUEST);

    // An id of the wrong form, and one with no content behind it.
    let wrong = library.thumbnail_of("not-an-id", "64").await;
    assert_eq!(wrong.status(), StatusCode::NOT_FOUND);
    let missing = library.thumbnail_of(&hash(b"never uploaded"), "64").await;
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);

    // Content no thumbnail is made of answers its sniffed type, or null.
    let avif_bytes = b"\0\0\0\x1cftypavif\0\0\0\0avifmif1miaf not really";
    for (bytes, sniffed) in [
        (PDF, json!("application/pdf")),
        (&avif_bytes[..], json!("image/avif")),
        (&b"some notes"[..], Value::Null),
    ] {
        let row = library.upload_row(bytes).await;
        let response = library.thumbnail_of(&row.id, "64").await;
        assert_eq!(response.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);
        let answer: Value = serde_json::from_slice(&body(response).await).unwrap();
        assert_eq!(answer, json!({ "mime": sniffed }));
    }
    // None of them was decoded.
    assert_eq!(library.decodes(), 0);
}

#[tokio::test]
async fn a_thumbnail_fits_its_box_and_is_never_enlarged() {
    let library = Library::new();
    let wide = halves_png(1000, 500);
    assert_eq!(avif_size(&library.avif(&wide, 128).await), (128, 64));
    assert_eq!(avif_size(&library.avif(&wide, 2048).await), (1000, 500));
    let tall = halves_png(50, 100);
    assert_eq!(avif_size(&library.avif(&tall, 32).await), (16, 32));
}

#[tokio::test]
async fn a_photos_exif_orientation_turns_its_thumbnail_and_its_dimensions() {
    let library = Library::new();
    // Orientation 6: stored 40 × 20, shown turned 90° clockwise.
    let photo = jpeg_with_orientation(&halves(40, 20), 6);
    let row = library.upload_row(&photo).await;
    assert_eq!((row.width, row.height), (Some(20), Some(40)));
    let response = library.thumbnail_of(&row.id, "64").await;
    assert_eq!(avif_size(&body(response).await), (20, 40));
}

#[tokio::test]
async fn a_thumbnail_keeps_transparency() {
    let library = Library::new();
    let see_through = image::RgbaImage::from_fn(64, 64, |x, _| {
        image::Rgba([0, 128, 0, if x < 32 { 0 } else { 255 }])
    });
    let avif = library
        .avif(&png(&image::DynamicImage::ImageRgba8(see_through)), 32)
        .await;
    assert!(has_alpha_plane(&avif));
    let opaque = library.avif(&halves_png(64, 64), 32).await;
    assert!(!has_alpha_plane(&opaque));
}

#[tokio::test]
async fn a_thumbnail_is_made_once_and_then_served_from_the_cache() {
    let library = Library::new();
    let row = library.upload_row(&halves_png(300, 200)).await;
    let first = body(library.thumbnail_of(&row.id, "128").await).await;
    let second = body(library.thumbnail_of(&row.id, "128").await).await;
    assert_eq!(first, second);
    assert_eq!(library.decodes(), 1);
    // Another size is another thumbnail.
    let other = library.thumbnail_of(&row.id, "32").await;
    assert_eq!(other.status(), StatusCode::OK);
    assert_eq!(library.decodes(), 2);
    assert_eq!(
        library.names(&format!(
            "thumbnails/{THUMBNAIL_VERSION}/{}/{}",
            &row.id[..2],
            row.id
        )),
        vec!["128.avif", "32.avif"]
    );
}

#[tokio::test]
async fn content_that_wont_decode_is_marked_failed_and_not_decoded_again() {
    let library = Library::new();
    // A PNG's signature with no picture behind it.
    let row = library.upload_row(PNG).await;
    for size in ["64", "128"] {
        let response = library.thumbnail_of(&row.id, size).await;
        assert_eq!(response.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);
        let answer: Value = serde_json::from_slice(&body(response).await).unwrap();
        assert_eq!(answer, json!({ "mime": "image/png" }));
    }
    assert_eq!(library.decodes(), 1);
    assert_eq!(
        library.names(&format!(
            "thumbnails/{THUMBNAIL_VERSION}/{}/{}",
            &row.id[..2],
            row.id
        )),
        vec!["failed"]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_requests_at_once_make_one_thumbnail() {
    let library = Library::new();
    let row = library.upload_row(&halves_png(800, 800)).await;
    let (a, b) = tokio::join!(
        library.thumbnail_of(&row.id, "256"),
        library.thumbnail_of(&row.id, "256"),
    );
    assert_eq!((a.status(), b.status()), (StatusCode::OK, StatusCode::OK));
    assert_eq!(body(a).await, body(b).await);
    assert_eq!(library.decodes(), 1);
}

#[tokio::test]
async fn an_image_upload_records_its_dimensions() {
    let library = Library::new();
    let row = library.upload_row(&halves_png(300, 200)).await;
    assert_eq!((row.width, row.height), (Some(300), Some(200)));
    assert_eq!(
        library.count("SELECT width * 1000 + height FROM app.attachment"),
        300_200
    );
    // Not an image, or an image that won't decode: none.
    for bytes in [PDF, PNG] {
        let row = library.upload_row(bytes).await;
        assert_eq!((row.width, row.height), (None, None));
    }
}

#[tokio::test]
async fn startup_fills_in_the_dimensions_images_were_recorded_without() {
    let library = Library::new();
    let picture = library.upload_row(&halves_png(30, 20)).await;
    let broken = library.upload_row(PNG).await;
    let document = library.upload_row(PDF).await;
    library.sql("UPDATE app.attachment SET width = NULL, height = NULL");

    assert_eq!(backfill_dimensions(&library.state), 1);
    let dimensions = |id: &str| {
        library.state.read(|conn| {
            read_row(conn, id)
                .unwrap()
                .map(|row| (row.width, row.height))
                .unwrap()
        })
    };
    assert_eq!(dimensions(&picture.id), (Some(30), Some(20)));
    assert_eq!(dimensions(&broken.id), (None, None));
    assert_eq!(dimensions(&document.id), (None, None));
    // Nothing more to fill in, but the broken one is tried again.
    assert_eq!(backfill_dimensions(&library.state), 0);
}
