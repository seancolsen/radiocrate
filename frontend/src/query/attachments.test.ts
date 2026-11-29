import { describe, expect, it } from "vitest";
import {
  attachmentColumns,
  attachmentKind,
  contentUrl,
  downloadName,
  formatBytes,
  formatDimensions,
  hasAttachmentFields,
  hasThumbnail,
  isAttachmentColumn,
  isAttachmentId,
  isDrawableImage,
  lightboxPictures,
  mimeLabel,
  previewPicture,
  THUMBNAIL_RUNGS,
  thumbnailRung,
  thumbnailRungFor,
  thumbnailUrl,
  tooLargeMessage,
  tracesToAttachmentFields,
  viewMode,
} from "./attachments";
import type { SchemaTable } from "./schema";

const ID = "9c41".padEnd(64, "e");

describe("isAttachmentColumn", () => {
  it("holds for a column linking to /app/attachment, and only that", () => {
    const column = { name: "cover", type: "VARCHAR", nullable: true };
    expect(isAttachmentColumn({ ...column, link: "/app/attachment" })).toBe(
      true,
    );
    expect(isAttachmentColumn({ ...column, link: "album" })).toBe(false);
    expect(isAttachmentColumn(column)).toBe(false);
  });
});

describe("isAttachmentId", () => {
  it("takes 64 lowercase hex characters", () => {
    expect(isAttachmentId(ID)).toBe(true);
    expect(isAttachmentId(ID.toUpperCase())).toBe(false);
    expect(isAttachmentId(ID.slice(1))).toBe(false);
    expect(isAttachmentId(`${ID.slice(1)}g`)).toBe(false);
  });
});

describe("thumbnailRung", () => {
  it("rounds up to the ladder, and stops at its top", () => {
    expect(thumbnailRung(1)).toBe(32);
    expect(thumbnailRung(32)).toBe(32);
    expect(thumbnailRung(33)).toBe(64);
    // A 64 px box on a 1.5× screen.
    expect(thumbnailRung(64 * 1.5)).toBe(128);
    expect(thumbnailRung(2048)).toBe(2048);
    expect(thumbnailRung(5000)).toBe(2048);
  });

  it("rounds a fraction of a pixel up before it compares", () => {
    expect(thumbnailRung(64.2)).toBe(128);
  });

  it("is the ladder the server makes", () => {
    expect(THUMBNAIL_RUNGS).toEqual([32, 64, 128, 256, 512, 1024, 2048]);
  });
});

describe("thumbnailRungFor", () => {
  it("covers the box at the screen's density for contain", () => {
    expect(thumbnailRungFor(40, "contain", 1)).toBe(64);
    expect(thumbnailRungFor(40, "contain", 2)).toBe(128);
    expect(thumbnailRungFor(32, "contain", 1)).toBe(32);
  });

  it("goes one rung higher for cover, short of the top", () => {
    expect(thumbnailRungFor(40, "cover", 1)).toBe(128);
    expect(thumbnailRungFor(32, "cover", 1)).toBe(64);
    expect(thumbnailRungFor(512, "cover", 4)).toBe(2048);
  });
});

/** A schema with attachment fields on `album` and on `/lastfm/artist`, and a
 * link of another kind on `track`. */
const TABLES: SchemaTable[] = [
  {
    name: "album",
    columns: [
      { name: "id", type: "UUID", nullable: false },
      {
        name: "cover",
        type: "VARCHAR",
        nullable: true,
        link: "/app/attachment",
      },
      { name: "title", type: "VARCHAR", nullable: true },
    ],
    uniqueConstraints: [],
  },
  {
    name: "track",
    columns: [
      { name: "album", type: "UUID", nullable: true, link: "album" },
      { name: "title", type: "VARCHAR", nullable: true },
    ],
    uniqueConstraints: [],
  },
  {
    name: "/lastfm/artist",
    columns: [
      {
        name: "picture",
        type: "VARCHAR",
        nullable: true,
        link: "/app/attachment",
      },
    ],
    uniqueConstraints: [],
  },
  {
    name: "/app/attachment",
    columns: [{ name: "id", type: "VARCHAR", nullable: false }],
    uniqueConstraints: [],
  },
];

describe("tracing to attachment fields", () => {
  const cover = { table: "album", column: "cover" };
  const picture = { table: "/lastfm/artist", column: "picture" };

  it("finds attachment fields in a schema", () => {
    expect(hasAttachmentFields(TABLES)).toBe(true);
    expect(hasAttachmentFields(TABLES.slice(1, 2))).toBe(false);
    expect(hasAttachmentFields([])).toBe(false);
  });

  it("holds for a column whose every source is an attachment field", () => {
    // `$cover`, `$album.cover`, and one through either of two fields.
    expect(tracesToAttachmentFields([cover], TABLES)).toBe(true);
    expect(tracesToAttachmentFields([cover, picture], TABLES)).toBe(true);
    // Named as lineage may name it.
    expect(
      tracesToAttachmentFields([{ table: "Album", column: "COVER" }], TABLES),
    ).toBe(true);
  });

  it("needs at least one source", () => {
    expect(tracesToAttachmentFields([], TABLES)).toBe(false);
  });

  it("doesn't hold when any source is something else", () => {
    // `$cover.id` traces to the attachment's own id, not the field.
    expect(
      tracesToAttachmentFields(
        [{ table: "/app/attachment", column: "id" }],
        TABLES,
      ),
    ).toBe(false);
    expect(
      tracesToAttachmentFields(
        [cover, { table: "album", column: "title" }],
        TABLES,
      ),
    ).toBe(false);
    // A link, but not into `app.attachment`.
    expect(
      tracesToAttachmentFields([{ table: "track", column: "album" }], TABLES),
    ).toBe(false);
  });

  it("names the output columns that do, by position", () => {
    expect([
      ...attachmentColumns(
        [[cover], [{ table: "album", column: "title" }], [], [picture]],
        TABLES,
      ),
    ]).toEqual([0, 3]);
    expect(attachmentColumns([[cover]], TABLES.slice(1, 2)).size).toBe(0);
  });
});

describe("URLs", () => {
  it("names a thumbnail by its id and rung", () => {
    expect(thumbnailUrl(ID, 128)).toBe(
      `/api/attachments/${ID}/thumbnail?size=128`,
    );
  });

  it("serves the content in place, or as a download under a name", () => {
    expect(contentUrl(ID)).toBe(`/api/attachments/${ID}/content`);
    expect(contentUrl(ID, "Kind of Blue – cover")).toBe(
      `/api/attachments/${ID}/content?download=Kind%20of%20Blue%20%E2%80%93%20cover`,
    );
  });
});

describe("downloadName", () => {
  it("is the record's title, then the field's label", () => {
    expect(downloadName("Kind of Blue", "cover")).toBe("Kind of Blue – cover");
  });

  it("is the field's label alone for a record with no title", () => {
    expect(downloadName("  ", "cover")).toBe("cover");
  });
});

describe("what an attachment is", () => {
  it("draws only the types a browser draws itself", () => {
    for (const mime of [
      "image/jpeg",
      "image/png",
      "image/gif",
      "image/webp",
      "image/avif",
    ]) {
      expect(isDrawableImage(mime)).toBe(true);
    }
    expect(isDrawableImage("image/tiff")).toBe(false);
    expect(isDrawableImage("application/pdf")).toBe(false);
  });

  it("views an image in the lightbox, a PDF in a tab, and nothing else", () => {
    expect(viewMode("image/png")).toBe("lightbox");
    expect(viewMode("image/avif")).toBe("lightbox");
    // Through its thumbnails, though the browser doesn't draw it.
    expect(viewMode("image/tiff")).toBe("lightbox");
    expect(viewMode("application/pdf")).toBe("tab");
    expect(viewMode("image/svg+xml")).toBeNull();
    expect(viewMode("audio/flac")).toBeNull();
  });

  it("has thumbnails of the images the server decodes, which isn't AVIF", () => {
    for (const mime of ["jpeg", "png", "gif", "webp", "bmp", "tiff"]) {
      expect(hasThumbnail(`image/${mime}`)).toBe(true);
    }
    expect(hasThumbnail("image/avif")).toBe(false);
    expect(hasThumbnail("image/svg+xml")).toBe(false);
    expect(hasThumbnail("application/pdf")).toBe(false);
  });

  it("picks an icon's kind from the type", () => {
    expect(attachmentKind("image/tiff")).toBe("image");
    expect(attachmentKind("application/pdf")).toBe("pdf");
    expect(attachmentKind("audio/flac")).toBe("audio");
    expect(attachmentKind("video/webm")).toBe("video");
    expect(attachmentKind("text/plain")).toBe("text");
    expect(attachmentKind("application/zip")).toBe("generic");
  });

  it("names the type in words", () => {
    expect(mimeLabel("image/jpeg")).toBe("JPEG image");
    expect(mimeLabel("application/pdf")).toBe("PDF document");
    expect(mimeLabel("image/x-icon")).toBe("Image");
    expect(mimeLabel("audio/x-aiff")).toBe("Audio");
    expect(mimeLabel("application/octet-stream")).toBe("Binary data");
    expect(mimeLabel("application/x-foo")).toBe("application/x-foo");
  });
});

describe("formatBytes", () => {
  it("counts in decimal units, as the upload limit is given", () => {
    expect(formatBytes(1)).toBe("1 byte");
    expect(formatBytes(640)).toBe("640 bytes");
    expect(formatBytes(1518)).toBe("1.5 KB");
    expect(formatBytes(12_400)).toBe("12 KB");
    expect(formatBytes(2_400_000)).toBe("2.4 MB");
    expect(formatBytes(100_000_000)).toBe("100 MB");
    expect(formatBytes(3_000_000_000)).toBe("3 GB");
  });
});

describe("messages", () => {
  it("writes an image's dimensions", () => {
    expect(formatDimensions(1200, 800)).toBe("1200 × 800");
  });

  it("says what the server takes when content is too large", () => {
    expect(tooLargeMessage(100_000_000)).toBe(
      "Too large to upload: the server takes up to 100 MB",
    );
  });
});

describe("previewPicture", () => {
  it("is the thumbnail on the rung covering the pixels asked for", () => {
    expect(previewPicture({ id: ID, mime: "image/jpeg" }, 64 * 2)).toEqual({
      url: thumbnailUrl(ID, 128),
      original: false,
    });
    expect(previewPicture({ id: ID, mime: "image/tiff" }, 64 * 1.5)).toEqual({
      url: thumbnailUrl(ID, 128),
      original: false,
    });
  });

  it("is the original for an image with no thumbnail the browser draws", () => {
    expect(previewPicture({ id: ID, mime: "image/avif" }, 64)).toEqual({
      url: contentUrl(ID),
      original: true,
    });
  });

  it("is nothing for anything else", () => {
    expect(previewPicture({ id: ID, mime: "application/pdf" }, 64)).toBeNull();
    expect(previewPicture({ id: ID, mime: "image/svg+xml" }, 64)).toBeNull();
  });
});

describe("lightboxPictures", () => {
  const photo = { id: ID, mime: "image/jpeg", width: 3000, height: 2000 };

  it("shows the rung covering the viewport, then the larger original", () => {
    expect(lightboxPictures(photo, 1440)).toEqual({
      first: thumbnailUrl(ID, 2048),
      firstIsOriginal: false,
      original: contentUrl(ID),
    });
    expect(lightboxPictures(photo, 900)).toEqual({
      first: thumbnailUrl(ID, 1024),
      firstIsOriginal: false,
      original: contentUrl(ID),
    });
  });

  it("stops at 2048 however large the viewport", () => {
    expect(lightboxPictures(photo, 5120).first).toBe(thumbnailUrl(ID, 2048));
  });

  it("keeps to the thumbnail when the original is no larger", () => {
    const small = { ...photo, width: 1000, height: 800 };
    expect(lightboxPictures(small, 1440).original).toBeNull();
    expect(lightboxPictures(small, 900).original).toBeNull();
    expect(lightboxPictures(small, 500).original).toBe(contentUrl(ID));
  });

  it("swaps in an original of unknown size", () => {
    const unknown = { ...photo, width: null, height: null };
    expect(lightboxPictures(unknown, 1440).original).toBe(contentUrl(ID));
  });

  it("keeps to the thumbnail of an image the browser doesn't draw", () => {
    const tiff = { ...photo, mime: "image/tiff" };
    expect(lightboxPictures(tiff, 900)).toEqual({
      first: thumbnailUrl(ID, 1024),
      firstIsOriginal: false,
      original: null,
    });
  });

  it("shows the original of an image with no thumbnail", () => {
    const avif = { ...photo, mime: "image/avif", width: null, height: null };
    expect(lightboxPictures(avif, 900)).toEqual({
      first: contentUrl(ID),
      firstIsOriginal: true,
      original: null,
    });
  });
});
