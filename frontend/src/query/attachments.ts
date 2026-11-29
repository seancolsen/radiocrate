// Attachments: content the user stores in a record, each with its record in
// `app.attachment` (`specs/2026-11-attachment-fields`). An attachment field is
// a column that links there, and holds the attachment's id: the lowercase hex
// BLAKE3 hash of its content. Pure, like the rest of `query/`: the URLs the
// server serves an attachment under, and the words the record editor shows for
// one.

import { APP_TABLES } from "./appTables";
import type { SchemaColumn } from "./schema";

/** Whether `column` is an attachment field: one that links to
 * `/app/attachment`, which is what makes a column one, whatever its type. */
export const isAttachmentColumn = (column: SchemaColumn): boolean =>
  column.link === APP_TABLES.attachment;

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

/** The image types a browser draws by itself, which the form and the lightbox
 * can show from the original until there are thumbnails of every image. */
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
 * downloaded). Only the images the browser draws, until phase 3's thumbnails
 * stand in for the rest. */
export function viewMode(mime: string): "lightbox" | "tab" | null {
  if (isDrawableImage(mime)) return "lightbox";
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
