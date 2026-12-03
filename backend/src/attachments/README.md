# Attachments

An **attachment** is content the user uploads into an **attachment field**: a
column of their own that links to `app.attachment` (a `metadata.relationship`
row, like any link). The design is `specs/2026-11-attachment-fields/spec.md`;
the backend is `backend/src/attachments.rs`.

**Say "attachment", never "file",** for the stored thing, in code and in UI
copy. "File" already means the `file` table and audio files, and filesystem
operations inside the backend. "Upload" is the act, not a noun for what's
stored.

**The store** lives in the database directory, beside the database, so a
`--db-dir` kept elsewhere keeps its attachments with it:

```
<db-dir>/
  attachments/9c/9c41…e2        the content, named by its BLAKE3 hash (its id), no extension
  attachments/.incoming/<uuid>  an upload in progress
  attachments/.trash/9c41…e2    collected (or being deleted), kept 30 days
  thumbnails/v1/9c/9c41…e2/…    thumbnails: <N>.avif per size, or `failed`; disposable
```

The same content uploaded twice is one attachment: one record, one copy on
disk. The record (`id`, `mime`, `size`, `width`, `height`, `added`) is keyed by
the hash. There's no extension because the scanner takes a file for audio by
its extension, and the scanner skips `<db-dir>` besides. Back up
`attachments/` with the database; `thumbnails/` can always be deleted.

**The routes:**

- `POST /api/attachments`: the body is the content itself (not multipart).
  Streamed to `.incoming`, hashed, then renamed into place and recorded.
  Answers the `AttachmentRow`. `413` past `--max-upload-size` (megabytes,
  default 100), `400` when empty. `mime` comes from the first bytes when they
  match a known signature (`sniff`), else the browser's `Content-Type`, else
  `application/octet-stream`.
- `GET`/`HEAD /api/attachments/{id}/content[?download=<name>]`: the content,
  with ranges, an `ETag` of the id and immutable caching. Only the types on an
  inline list (images, PDF, plain text, audio, video) are served under their own
  type; anything else, SVG and HTML included, goes out as
  `application/octet-stream` to download, since these responses come from the
  app's own origin. Every response carries `Content-Security-Policy:
  sandbox` (Chrome still shows a PDF under it).
- `GET /api/attachments/{id}/thumbnail?size=N`: an AVIF fitting N × N, never
  enlarged, for N on the ladder 32, 64, … 2048 (anything else is `400`). Made
  on first request from JPEG, PNG, GIF, WebP, BMP or TIFF content (EXIF
  orientation applied, transparency kept) and cached under `thumbnails/v1/`;
  `415` with `{"mime": …}`, the sniffed type or `null`, for anything else,
  AVIF included. It reads no database. Encodes run a few at a time (a
  semaphore of the cores less one), and two requests for one thumbnail make it
  once. Content that won't decode gets a `failed` marker and isn't tried
  again. The thumbnail code is a crate of its own, `thumbnails/`, which the
  workspace's `Cargo.toml` optimizes in debug builds along with the image
  crates it drives (at -O0 a 1024 thumbnail took 15–20 s). The encoder
  settings live beside `THUMBNAIL_VERSION` there, with their timings; bump it
  when they change, and collection clears the old version's folder.

An upload records an image's width and height (after its EXIF orientation),
read from its header; startup fills them in for images recorded without
(`backfill_dimensions`).

Try one by hand:

```sh
curl -s --data-binary @cover.jpg http://localhost:3000/api/attachments
curl -s -o back.jpg http://localhost:3000/api/attachments/<id>/content
curl -s -o thumb.avif 'http://localhost:3000/api/attachments/<id>/thumbnail?size=256'
```

**Deleting.** Deleting an `app.attachment` record through `dml` removes its
content and thumbnails, always (moved aside before the commit, as audio files
are). Deleting the record a field still holds is refused like any dangling
link. Records elsewhere never own an attachment, since several can hold one.

**Collection** runs at startup and every 24 hours (`collect_attachments`). It
deletes the records, added more than 7 days ago, that no attachment field
holds, and moves their content to `.trash`. If a relationship into
`app.attachment` names a column that isn't there (one renamed from a DuckDB
client), it deletes no records and logs a warning, rather than take that
column's attachments for unreferenced. Then it sweeps the disk: content with no record
and abandoned uploads (a day old), thumbnails of another version or of content
that's gone, and trash past 30 days. To bring back something collected, move
`.trash/<id>` to `<id[0..2]>/<id>`, or upload the same content again.

**In the frontend,** an attachment field is made on the Data structure page by
choosing **Attachment** as a column's type (`query/ddl.ts`), and is the sixth
kind of record-editor field, `attachment` (`buildFormFields` makes one for a
link into `/app/attachment`). Its value is the id, saved like any column's.
Content uploads the moment it's chosen or dropped (`AppEnv.uploadAttachment`,
an `XMLHttpRequest` for its progress), and the field then holds the new id as
an unsaved edit. The form reads the records of the ids it holds with raw SQL
(`api/attachment.ts`). URLs, labels and sizes are `query/attachments.ts`'s; the
field is `components/record/AttachmentValue.tsx`, the lightbox
`AttachmentLightbox.tsx`. Both show thumbnails, on the rung covering the
pixels they draw (`thumbnailRung`); the lightbox then swaps in the original
where the browser draws it and it's larger (`lightboxPictures`). An AVIF has no
thumbnail, so its original is shown. In the harness, the fixture's picture is
served by the dev server (`harnessAttachments` in `vite.config.ts`), for the
content and every thumbnail alike, since an `<img>` doesn't go through
`mockApi.ts`'s `fetch`.

**In query results,** a column whose lineage traces to attachment fields only
(`attachmentColumns`) shows thumbnails unless its annotation names a
formatter: `buildResultFromArrow` resolves its formatter to `DEFAULT_THUMBNAIL`
(`resolveColumnMetadata`), so the grid only ever sees a `thumbnail` formatter.
`@{formatter:{type:thumbnail size:48 fit:cover place:right}}` adjusts them, on
any column of ids, and `@{formatter:none}` shows the raw value, turning down
every default (a timestamp's local time too). For that to be known before the
rows are laid out, a schema with attachment fields starts the lineage analysis
as the query is sent and lands the rows with it (`runPage` in
`stores/app/actions.ts`); a schema without any doesn't wait. A thumbnail placed
`left` or `right` sits in a slot at that edge of the row, the other columns
flowing beside it (`computeRowLayout` in `query/fieldLayout.ts`); `inline` is a
cell of its own size. The grid asks `grid/thumbnails.ts`'s loader for the rows
near the screen as it draws (at most 4 requests in flight, a 500-thumbnail
cache, `404` and `415` remembered as glyphs) and redraws as each arrives. In
the harness, `window.__thumbnails.idle()` says when they've all landed, which a
snapshot waits for; the dev server also serves `wide.png`, a `415` for the PDF
and a `404` for the one gone.
