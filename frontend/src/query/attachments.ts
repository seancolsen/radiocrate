// Attachments: content the user stores in a record, each with its record in
// `app.attachment` (`specs/2026-11-attachment-fields`). An attachment field is
// a column that links there, and holds the attachment's id: the lowercase hex
// BLAKE3 hash of its content. Pure, like the rest of `query/`: the URLs the
// server serves an attachment under, and the words the record editor shows for
// one.

import { APP_TABLES } from "./appTables";
import type { ColumnSource, ColumnSources } from "./lineage";
import type { SchemaColumn, SchemaTable } from "./schema";

/** Whether `column` is an attachment field: one that links to
 * `/app/attachment`, which is what makes a column one, whatever its type. */
export const isAttachmentColumn = (column: SchemaColumn): boolean =>
  column.link === APP_TABLES.attachment;

/** Whether any of `tables` has an attachment field. Only then does a query's
 * lineage decide how its columns are shown, and so have to land with its rows
 * (spec §11.2). */
export function hasAttachmentFields(tables: readonly SchemaTable[]): boolean {
  return tables.some((t) => t.columns.some(isAttachmentColumn));
}

/** The attachment fields of `tables`, each as `table.column`, lowercased, as
 * lineage matches names. */
function attachmentFieldKeys(tables: readonly SchemaTable[]): Set<string> {
  const keys = new Set<string>();
  for (const table of tables) {
    for (const column of table.columns) {
      if (isAttachmentColumn(column)) {
        keys.add(`${table.name}.${column.name}`.toLowerCase());
      }
    }
  }
  return keys;
}

/** Whether an output column whose values trace to `sources` traces to
 * attachment fields only: it has at least one source, and every one of them
 * is an attachment field of `tables` (spec §11.2). So `$cover` and
 * `$album.cover` do, and `$cover.id`, which traces to `app.attachment.id`,
 * doesn't. */
export function tracesToAttachmentFields(
  sources: readonly ColumnSource[],
  tables: readonly SchemaTable[],
): boolean {
  return attachmentColumnsIn([sources], attachmentFieldKeys(tables)).has(0);
}

/** The output columns, by position, whose values come from attachment fields
 * only ({@link tracesToAttachmentFields}): those that show thumbnails when
 * their annotation names no formatter. Whether a column is a list, which
 * stays text, is for whoever reads its values to say. */
export function attachmentColumns(
  sources: ColumnSources,
  tables: readonly SchemaTable[],
): Set<number> {
  return attachmentColumnsIn(sources, attachmentFieldKeys(tables));
}

function attachmentColumnsIn(
  sources: ColumnSources,
  fields: ReadonlySet<string>,
): Set<number> {
  const found = new Set<number>();
  if (fields.size === 0) return found;
  sources.forEach((column, i) => {
    if (
      column.length > 0 &&
      column.every((s) => fields.has(`${s.table}.${s.column}`.toLowerCase()))
    ) {
      found.add(i);
    }
  });
  return found;
}

/** Whether `value` has the form of an attachment's id: 64 lowercase hex
 * characters. The server answers anything else `404` without looking. */
export function isAttachmentId(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value);
}

/** The sides, in pixels, the server makes thumbnails at (spec §8.1). Any other
 * size is refused rather than rounded, so one thumbnail has one URL. */
export const THUMBNAIL_RUNGS = [32, 64, 128, 256, 512, 1024, 2048] as const;

export type ThumbnailRung = (typeof THUMBNAIL_RUNGS)[number];

/** The smallest rung covering `px` device pixels, which the browser then
 * scales down; the largest for anything bigger. */
export function thumbnailRung(px: number): ThumbnailRung {
  return THUMBNAIL_RUNGS.find((rung) => rung >= Math.ceil(px)) ?? 2048;
}

/** The rung a thumbnail drawn in a box of `size` CSS px asks for, on a screen
 * of `dpr` device pixels to the CSS px (spec §11.5): the one covering the box
 * for `contain`, and one higher for `cover`, which crops, so that it's sharp
 * for a picture up to 2:1. */
export function thumbnailRungFor(
  size: number,
  fit: "contain" | "cover",
  dpr: number,
): ThumbnailRung {
  const rung = thumbnailRung(size * dpr);
  if (fit === "contain") return rung;
  const next = THUMBNAIL_RUNGS.indexOf(rung) + 1;
  return THUMBNAIL_RUNGS[Math.min(next, THUMBNAIL_RUNGS.length - 1)];
}

/** Where attachment `id`'s thumbnail fitting `rung` × `rung` is served. */
export function thumbnailUrl(id: string, rung: ThumbnailRung): string {
  return `/api/attachments/${id}/thumbnail?size=${rung}`;
}

/** Where attachment `id`'s content is served: shown in place, or, given a
 * `download` name, as a download under that name. The server sanitizes the
 * name and adds the extension its type calls for. */
export function contentUrl(id: string, download?: string): string {
  const base = `/api/attachments/${id}/content`;
  return download === undefined
    ? base
    : `${base}?download=${encodeURIComponent(download)}`;
}

/** The name an attachment downloads under: the record's title as the form's
 * header shows it, then the field's label ("Kind of Blue – cover"). Nothing
 * about an attachment carries a name of its own (spec §4.3). */
export function downloadName(recordTitle: string, fieldLabel: string): string {
  const title = recordTitle.trim();
  return title === "" ? fieldLabel : `${title} – ${fieldLabel}`;
}

/** The image types a browser draws by itself, whose original the lightbox can
 * swap in for a thumbnail, and which stand in for a thumbnail the server can't
 * make (an AVIF's). */
const DRAWABLE = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/avif",
]);

/** Whether the browser can draw an attachment of type `mime` itself. */
export function isDrawableImage(mime: string): boolean {
  return DRAWABLE.has(mime);
}

/** The image types the server makes thumbnails of (spec §8.3). Not AVIF, which
 * it can't decode; the browser draws its original instead. */
const THUMBNAILED = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/tiff",
]);

/** Whether the server makes thumbnails of an attachment of type `mime`. It
 * answers `415` for any other, and for content that turns out not to decode. */
export function hasThumbnail(mime: string): boolean {
  return THUMBNAILED.has(mime);
}

/** A picture of an attachment to show at `px` device pixels: its thumbnail
 * on the rung covering that, or its original where there's no thumbnail but
 * the browser draws it (`original` says which, since only an original's
 * natural size is the attachment's). `null` for anything else, which shows an
 * icon. */
export function previewPicture(
  attachment: { id: string; mime: string },
  px: number,
): { url: string; original: boolean } | null {
  if (hasThumbnail(attachment.mime)) {
    return {
      url: thumbnailUrl(attachment.id, thumbnailRung(px)),
      original: false,
    };
  }
  if (isDrawableImage(attachment.mime)) {
    return { url: contentUrl(attachment.id), original: true };
  }
  return null;
}

/** What the lightbox shows of an image attachment on a viewport whose longer
 * side is `viewportPx` device pixels (spec §4.3): `first`, the thumbnail of the
 * smallest rung covering it (up to 2048), then `original`, swapped in once
 * loaded, when the browser draws the original and it's larger than that
 * thumbnail (or its size isn't known). `firstIsOriginal` for an image with no
 * thumbnail, whose original is shown from the start. */
export function lightboxPictures(
  attachment: {
    id: string;
    mime: string;
    width: number | null;
    height: number | null;
  },
  viewportPx: number,
): { first: string; firstIsOriginal: boolean; original: string | null } {
  const content = contentUrl(attachment.id);
  const drawable = isDrawableImage(attachment.mime);
  if (!hasThumbnail(attachment.mime)) {
    return { first: content, firstIsOriginal: true, original: null };
  }
  const rung = thumbnailRung(viewportPx);
  const { width, height } = attachment;
  const larger =
    width === null || height === null || Math.max(width, height) > rung;
  return {
    first: thumbnailUrl(attachment.id, rung),
    firstIsOriginal: false,
    original: drawable && larger ? content : null,
  };
}

/** What an attachment is, as far as the icon standing for it goes. */
export type AttachmentKind =
  "image" | "pdf" | "audio" | "video" | "text" | "generic";

/** The kind of an attachment of type `mime`. */
export function attachmentKind(mime: string): AttachmentKind {
  if (mime === "application/pdf") return "pdf";
  const top = mime.slice(0, mime.indexOf("/"));
  if (top === "image" || top === "audio" || top === "video" || top === "text") {
    return top;
  }
  return "generic";
}

/** How an attachment of type `mime` can be viewed: an image in the lightbox,
 * a PDF in a browser tab of its own, or not at all (it can still be
 * downloaded). The images the browser draws, and those it's shown thumbnails
 * of (BMP, TIFF). */
export function viewMode(mime: string): "lightbox" | "tab" | null {
  if (isDrawableImage(mime) || hasThumbnail(mime)) return "lightbox";
  if (mime === "application/pdf") return "tab";
  return null;
}

/** The words for the types the user is likeliest to attach. */
const MIME_LABELS: Record<string, string> = {
  "image/jpeg": "JPEG image",
  "image/png": "PNG image",
  "image/gif": "GIF image",
  "image/webp": "WebP image",
  "image/avif": "AVIF image",
  "image/bmp": "BMP image",
  "image/tiff": "TIFF image",
  "image/svg+xml": "SVG image",
  "application/pdf": "PDF document",
  "text/plain": "Plain text",
  "audio/mpeg": "MP3 audio",
  "audio/flac": "FLAC audio",
  "audio/ogg": "Ogg audio",
  "audio/opus": "Opus audio",
  "audio/wav": "WAV audio",
  "audio/mp4": "MP4 audio",
  "video/mp4": "MP4 video",
  "video/webm": "WebM video",
  "application/zip": "ZIP archive",
};

/** An attachment's type in words: "JPEG image", "PDF document", and for a
 * type with no words of its own, its kind ("Audio") or what it says
 * ("application/x-foo"). */
export function mimeLabel(mime: string): string {
  const known = MIME_LABELS[mime];
  if (known) return known;
  switch (attachmentKind(mime)) {
    case "image":
      return "Image";
    case "audio":
      return "Audio";
    case "video":
      return "Video";
    case "text":
      return "Text";
    default:
      return mime === "application/octet-stream" ? "Binary data" : mime;
  }
}

/** A size in bytes, in decimal units as the server's upload limit is given
 * (`--max-upload-size` is in megabytes of 10⁶ bytes): "640 bytes", "12 KB",
 * "2.4 MB". One decimal below ten of a unit, none from there. */
export function formatBytes(n: number): string {
  if (n < 1000) return n === 1 ? "1 byte" : `${n} bytes`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = n;
  let unit = -1;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  const shown = value < 10 ? value.toFixed(1) : Math.round(value).toFixed(0);
  return `${shown.replace(/\.0$/, "")} ${units[unit]}`;
}

/** An image's dimensions in words: "1200 × 1200". */
export function formatDimensions(width: number, height: number): string {
  return `${width} × ${height}`;
}

/** What a refused upload says when the server's limit is what refused it. */
export function tooLargeMessage(maxUploadSize: number): string {
  return `Too large to upload: the server takes up to ${formatBytes(maxUploadSize)}`;
}
