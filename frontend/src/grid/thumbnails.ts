// Loads attachments' thumbnails for the results grid
// (`specs/2026-11-attachment-fields` §11.6). Framework-free: the grid is handed
// a loader (`CanvasGrid.setThumbnailLoader`), asks it each time it draws for
// the thumbnails its rows near the screen show (`want`), and draws whatever
// `get` has for each, asking for a redraw as each one arrives.
//
// - A cache of the 500 most recently used thumbnails, URL → `ImageBitmap`
//   (decoded off the main thread by `createImageBitmap`); an evicted bitmap is
//   closed. It also remembers the answers that have no picture: `404` (and
//   any other failure), drawn as the missing glyph, and `415`, drawn as a
//   document glyph.
// - At most 4 requests in flight. Over HTTP/1.1 a browser opens 6 connections
//   to a host: the event stream holds one and playback another, and a play
//   request mustn't queue behind thumbnails.
// - What a grid wants replaces what it wanted, so a row scrolled away before
//   its request started is dropped from the queue. A request under way runs
//   on, and its thumbnail is cached.
//
// The URLs are immutable (`thumbnailUrl`), so the browser's HTTP cache does the
// rest.

/** What the loader has for a thumbnail's URL: the picture, or the glyph that
 * stands for it. */
export type Thumbnail =
  | { kind: "picture"; bitmap: ThumbnailBitmap }
  /** No such attachment (`404`), or no thumbnail to be had at all. */
  | { kind: "missing" }
  /** Content the server makes no thumbnail of (`415`): a PDF, or another
   * kind of document. */
  | { kind: "document"; pdf: boolean };

/** A decoded picture, as the grid draws it: an `ImageBitmap`, or a stand-in
 * for one in a test. */
export interface ThumbnailBitmap {
  readonly width: number;
  readonly height: number;
  close(): void;
}

/** Where a grid's thumbnails come from. */
export interface ThumbnailLoader {
  /** What's known of `url`'s thumbnail; `undefined` until it has arrived.
   * Counts as a use, for the cache. */
  get(url: string): Thumbnail | undefined;
  /** Says which thumbnails `client` (a grid) wants, nearest the screen first,
   * replacing what it wanted before. Those not yet known are fetched, in that
   * order; `onLoad` is called as each one arrives. */
  want(client: object, urls: readonly string[], onLoad: () => void): void;
  /** Forgets `client`, which wants nothing more. */
  forget(client: object): void;
  /** Resolves once nothing is queued or in flight. What the harness waits on
   * before a snapshot. */
  idle(): Promise<void>;
}

/** How a loader reaches the network and decodes what it gets, injectable for
 * tests. */
export interface ThumbnailLoaderOptions {
  fetch?: (url: string) => Promise<Response>;
  decode?: (blob: Blob) => Promise<ThumbnailBitmap>;
  /** How many thumbnails the cache keeps. */
  capacity?: number;
  /** How many requests may be in flight at once. */
  maxInFlight?: number;
}

/** How many thumbnails a loader keeps by default. */
export const THUMBNAIL_CACHE_SIZE = 500;
/** How many requests a loader has in flight at once, by default. */
export const THUMBNAILS_IN_FLIGHT = 4;

interface Client {
  queue: string[];
  onLoad: () => void;
}

/** A loader over `fetch` and `createImageBitmap`, or what `options` gives. */
export function createThumbnailLoader(
  options: ThumbnailLoaderOptions = {},
): ThumbnailLoader {
  const fetchUrl = options.fetch ?? ((url: string) => fetch(url));
  const decode =
    options.decode ??
    ((blob: Blob): Promise<ThumbnailBitmap> => createImageBitmap(blob));
  const capacity = options.capacity ?? THUMBNAIL_CACHE_SIZE;
  const maxInFlight = options.maxInFlight ?? THUMBNAILS_IN_FLIGHT;

  // In order of use, least recent first: a `Map` keeps insertion order, and a
  // use moves its entry to the end.
  const cache = new Map<string, Thumbnail>();
  const inFlight = new Set<string>();
  const clients = new Map<object, Client>();
  let waiting: (() => void)[] = [];

  const remember = (url: string, thumbnail: Thumbnail) => {
    cache.delete(url);
    cache.set(url, thumbnail);
    while (cache.size > capacity) {
      const [oldest, evicted] = cache.entries().next().value as [
        string,
        Thumbnail,
      ];
      cache.delete(oldest);
      if (evicted.kind === "picture") evicted.bitmap.close();
    }
  };

  const queued = () => {
    for (const client of clients.values()) {
      if (client.queue.length > 0) return true;
    }
    return false;
  };

  const settleIdle = () => {
    if (inFlight.size > 0 || queued()) return;
    const resolve = waiting;
    waiting = [];
    for (const r of resolve) r();
  };

  /** The next URL to fetch, taken off its queue: the first of the first
   * client's queue that has one. One already known, or on its way for another
   * client, is passed over. */
  const next = (): string | undefined => {
    for (const client of clients.values()) {
      while (client.queue.length > 0) {
        const url = client.queue.shift()!;
        if (!cache.has(url) && !inFlight.has(url)) return url;
      }
    }
    return undefined;
  };

  const load = async (url: string): Promise<Thumbnail> => {
    try {
      const response = await fetchUrl(url);
      if (response.ok) {
        return {
          kind: "picture",
          bitmap: await decode(await response.blob()),
        };
      }
      if (response.status === 415) {
        let mime: unknown = null;
        try {
          mime = ((await response.json()) as { mime?: unknown } | null)?.mime;
        } catch {
          // No body to read the type from: a generic document.
        }
        return { kind: "document", pdf: mime === "application/pdf" };
      }
    } catch (err) {
      console.warn("thumbnail failed to load", url, err);
    }
    return { kind: "missing" };
  };

  const pump = () => {
    while (inFlight.size < maxInFlight) {
      const url = next();
      if (url === undefined) break;
      inFlight.add(url);
      void load(url).then((thumbnail) => {
        inFlight.delete(url);
        remember(url, thumbnail);
        for (const client of clients.values()) client.onLoad();
        pump();
      });
    }
    settleIdle();
  };

  return {
    get(url) {
      const thumbnail = cache.get(url);
      if (thumbnail !== undefined) {
        cache.delete(url);
        cache.set(url, thumbnail);
      }
      return thumbnail;
    },
    want(client, urls, onLoad) {
      const queue = urls.filter((url) => !cache.has(url) && !inFlight.has(url));
      clients.set(client, { queue, onLoad });
      pump();
    },
    forget(client) {
      clients.delete(client);
      settleIdle();
    },
    idle() {
      if (inFlight.size === 0 && !queued()) return Promise.resolve();
      return new Promise((resolve) => waiting.push(resolve));
    },
  };
}

let shared: ThumbnailLoader | undefined;

/** The loader the app's grids share, made on first use. */
export function thumbnailLoader(): ThumbnailLoader {
  shared ??= createThumbnailLoader();
  return shared;
}

/** Where a `width` × `height` picture goes in a `size`-wide square box, from
 * the box's top left: scaled to fit inside it, centred (`contain`), or to
 * cover it, overflowing it evenly for the box to crop (`cover`). `undefined`
 * for a picture with no area. */
export function fitPicture(
  width: number,
  height: number,
  size: number,
  fit: "contain" | "cover",
): { x: number; y: number; w: number; h: number } | undefined {
  if (width <= 0 || height <= 0) return undefined;
  const scale =
    fit === "cover"
      ? Math.max(size / width, size / height)
      : Math.min(size / width, size / height);
  const w = width * scale;
  const h = height * scale;
  return { x: (size - w) / 2, y: (size - h) / 2, w, h };
}

// ── Glyphs ───────────────────────────────────────────────────────────────────
//
// Drawn in a thumbnail's box when there's no picture to draw: the record
// editor's icons for the same cases (`icons.tsx`'s `AttachmentMissing`,
// `AttachmentPdf` and `AttachmentGeneric`, Material Symbols), on their 24 × 24
// grid. Made on first use, since `Path2D` is the browser's.

/** The side of the grid the glyphs' paths are drawn on. */
export const GLYPH_GRID = 24;

const GLYPH_PATHS = {
  missing:
    "M5 21q-.825 0-1.412-.587T3 19v-6.6l3 3l4-4l4 4l4-4l3 3V19q0 .825-.587 1.413T19 21zM5 3h14q.825 0 1.413.588T21 5v6.575l-3-3l-4 4l-4-4l-4 4l-3-3V5q0-.825.588-1.412T5 3",
  pdf: "M9 12.5h1v-2h1q.425 0 .713-.288T12 9.5v-1q0-.425-.288-.712T11 7.5H9zm1-3v-1h1v1zm3 3h2q.425 0 .713-.288T16 11.5v-3q0-.425-.288-.712T15 7.5h-2zm1-1v-3h1v3zm3 1h1v-2h1v-1h-1v-1h1v-1h-2zM8 18q-.825 0-1.412-.587T6 16V4q0-.825.588-1.412T8 2h12q.825 0 1.413.588T22 4v12q0 .825-.587 1.413T20 18zm-4 4q-.825 0-1.412-.587T2 20V6h2v14h14v2z",
  document:
    "M6 22q-.825 0-1.412-.587T4 20V4q0-.825.588-1.412T6 2h8l6 6v12q0 .825-.587 1.413T18 22zm7-13h5l-5-5z",
} as const;

/** Which glyph stands for a thumbnail with no picture. */
export type GlyphName = keyof typeof GLYPH_PATHS;

/** A glyph's side, as a share of its box's, and at most. */
const GLYPH_SHARE = 0.6;
const GLYPH_MAX = 24;

/** The side of the glyph drawn in a `size`-wide thumbnail's box. */
export const glyphSide = (size: number): number =>
  Math.min(GLYPH_MAX, size * GLYPH_SHARE);

const glyphs = new Map<GlyphName, Path2D>();

/** The glyph's path, on a {@link GLYPH_GRID}-wide grid. */
export function glyphPath(name: GlyphName): Path2D {
  let path = glyphs.get(name);
  if (!path) {
    path = new Path2D(GLYPH_PATHS[name]);
    glyphs.set(name, path);
  }
  return path;
}

/** The glyph a thumbnail with no picture shows. */
export function glyphFor(
  thumbnail: Exclude<Thumbnail, { kind: "picture" }>,
): GlyphName {
  if (thumbnail.kind === "missing") return "missing";
  return thumbnail.pdf ? "pdf" : "document";
}
