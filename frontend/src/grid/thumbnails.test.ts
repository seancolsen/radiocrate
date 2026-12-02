import { describe, expect, it, vi } from "vitest";
import {
  createThumbnailLoader,
  fitPicture,
  glyphFor,
  glyphSide,
  type ThumbnailBitmap,
} from "./thumbnails";

/** A fetch whose answers the test hands out one at a time, by URL. */
function fakeServer() {
  const pending = new Map<string, (response: Response) => void>();
  const requested: string[] = [];
  const fetch = vi.fn(
    (url: string) =>
      new Promise<Response>((resolve) => {
        requested.push(url);
        pending.set(url, resolve);
      }),
  );
  return {
    fetch,
    requested,
    inFlight: () => [...pending.keys()],
    answer(url: string, response: Response) {
      const resolve = pending.get(url);
      if (!resolve) throw new Error(`${url} wasn't requested`);
      pending.delete(url);
      resolve(response);
    },
  };
}

/** A picture's stand-in: the bytes it was decoded from, and whether it has
 * been closed. */
class FakeBitmap implements ThumbnailBitmap {
  readonly width = 4;
  readonly height = 2;
  closed = false;
  constructor(readonly text: string) {}
  close() {
    this.closed = true;
  }
}

const decode = async (blob: Blob) => new FakeBitmap(await blob.text());

const picture = (text: string) => new Response(text, { status: 200 });

/** Lets the loader's promise chains run. */
const settle = () => new Promise((r) => setTimeout(r, 0));

const urls = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => `/t/${from + i}`);

/** The grids asking for thumbnails: any object will do. */
const grid = {};
const gridA = {};
const gridB = {};

describe("the thumbnail loader", () => {
  it("fetches what's wanted, nearest first, and keeps the pictures", async () => {
    const server = fakeServer();
    const loader = createThumbnailLoader({ fetch: server.fetch, decode });
    const onLoad = vi.fn();
    loader.want(grid, ["/t/a", "/t/b"], onLoad);
    expect(server.requested).toEqual(["/t/a", "/t/b"]);
    expect(loader.get("/t/a")).toBeUndefined();

    server.answer("/t/a", picture("a"));
    await settle();
    expect(onLoad).toHaveBeenCalledTimes(1);
    const got = loader.get("/t/a");
    expect(got?.kind).toBe("picture");
    expect(got?.kind === "picture" && (got.bitmap as FakeBitmap).text).toBe(
      "a",
    );

    // Wanted again, it isn't fetched again.
    loader.want(grid, ["/t/a"], onLoad);
    expect(server.fetch).toHaveBeenCalledTimes(2);
  });

  it("has at most 4 requests in flight", async () => {
    const server = fakeServer();
    const loader = createThumbnailLoader({ fetch: server.fetch, decode });
    loader.want(grid, urls(6), () => {});
    expect(server.inFlight()).toEqual(urls(4));
    server.answer("/t/1", picture("1"));
    await settle();
    expect(server.inFlight()).toEqual(["/t/0", "/t/2", "/t/3", "/t/4"]);
  });

  it("drops what's no longer wanted before its request starts", async () => {
    const server = fakeServer();
    const loader = createThumbnailLoader({ fetch: server.fetch, decode });
    loader.want(grid, urls(6), () => {});
    // Scrolled on: rows 4 and 5 are gone, 10 and 11 have come.
    loader.want(grid, ["/t/10", "/t/11"], () => {});
    for (const url of urls(4)) server.answer(url, picture(url));
    await settle();
    expect(server.requested).toEqual([...urls(4), "/t/10", "/t/11"]);
    // What was under way when it went is kept all the same.
    expect(loader.get("/t/0")?.kind).toBe("picture");
  });

  it("remembers a 404 as missing, and a 415 as a document", async () => {
    const server = fakeServer();
    const loader = createThumbnailLoader({ fetch: server.fetch, decode });
    loader.want(grid, ["/t/gone", "/t/pdf", "/t/zip", "/t/odd"], () => {});
    server.answer("/t/gone", new Response(null, { status: 404 }));
    server.answer(
      "/t/pdf",
      Response.json({ mime: "application/pdf" }, { status: 415 }),
    );
    server.answer("/t/zip", Response.json({ mime: null }, { status: 415 }));
    server.answer("/t/odd", new Response("not json", { status: 415 }));
    await settle();
    expect(loader.get("/t/gone")).toEqual({ kind: "missing" });
    expect(loader.get("/t/pdf")).toEqual({ kind: "document", pdf: true });
    expect(loader.get("/t/zip")).toEqual({ kind: "document", pdf: false });
    expect(loader.get("/t/odd")).toEqual({ kind: "document", pdf: false });
    // Remembered: wanted again, none is asked for again.
    loader.want(grid, ["/t/gone", "/t/pdf"], () => {});
    expect(server.fetch).toHaveBeenCalledTimes(4);
  });

  it("takes a failure to fetch or decode as missing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const loader = createThumbnailLoader({
      fetch: (url) =>
        url === "/t/offline"
          ? Promise.reject(new TypeError("Failed to fetch"))
          : Promise.resolve(picture("garbage")),
      decode: () => Promise.reject(new Error("undecodable")),
    });
    loader.want(grid, ["/t/offline", "/t/garbage"], () => {});
    await loader.idle();
    expect(loader.get("/t/offline")).toEqual({ kind: "missing" });
    expect(loader.get("/t/garbage")).toEqual({ kind: "missing" });
    warn.mockRestore();
  });

  it("keeps the most recently used, closing what it evicts", async () => {
    const loader = createThumbnailLoader({
      fetch: (url) => Promise.resolve(picture(url)),
      decode,
      capacity: 3,
    });
    loader.want(grid, urls(3), () => {});
    await loader.idle();
    const first = loader.get("/t/0");
    const second = loader.get("/t/1");
    // `/t/0` was used last, so `/t/2` is the least recent.
    loader.get("/t/0");
    loader.want(grid, ["/t/3"], () => {});
    await loader.idle();
    expect(loader.get("/t/2")).toBeUndefined();
    expect(loader.get("/t/0")).toBe(first);
    loader.want(grid, ["/t/4"], () => {});
    await loader.idle();
    // Now `/t/1` was.
    expect(loader.get("/t/1")).toBeUndefined();
    expect(
      second?.kind === "picture" && (second.bitmap as FakeBitmap).closed,
    ).toBe(true);
    expect(
      first?.kind === "picture" && (first.bitmap as FakeBitmap).closed,
    ).toBe(false);
  });

  it("is idle once nothing is queued or in flight", async () => {
    const server = fakeServer();
    const loader = createThumbnailLoader({ fetch: server.fetch, decode });
    await loader.idle();
    loader.want(grid, urls(5), () => {});
    let idle = false;
    void loader.idle().then(() => (idle = true));
    for (const url of urls(4)) server.answer(url, picture(url));
    await settle();
    // The fifth has only just started.
    expect(idle).toBe(false);
    server.answer("/t/4", picture("4"));
    await settle();
    expect(idle).toBe(true);
  });

  it("serves each grid what it wants, and forgets one that's gone", async () => {
    const server = fakeServer();
    const loader = createThumbnailLoader({
      fetch: server.fetch,
      decode,
      maxInFlight: 1,
    });
    const a = vi.fn();
    const b = vi.fn();
    loader.want(gridA, ["/t/a1", "/t/a2"], a);
    loader.want(gridB, ["/t/b1"], b);
    loader.forget(gridA);
    server.answer("/t/a1", picture("a1"));
    await settle();
    // Each grid hears of a thumbnail arriving, so it can redraw.
    expect(b).toHaveBeenCalledTimes(1);
    expect(a).not.toHaveBeenCalled();
    expect(server.requested).toEqual(["/t/a1", "/t/b1"]);
  });
});

describe("glyphFor", () => {
  it("names the glyph standing for each answer with no picture", () => {
    expect(glyphFor({ kind: "missing" })).toBe("missing");
    expect(glyphFor({ kind: "document", pdf: true })).toBe("pdf");
    expect(glyphFor({ kind: "document", pdf: false })).toBe("document");
  });
});

describe("fitPicture", () => {
  it("fits a picture inside its box, centred, for contain", () => {
    expect(fitPicture(300, 100, 30, "contain")).toEqual({
      x: 0,
      y: 10,
      w: 30,
      h: 10,
    });
  });

  it("covers the box, overflowing it evenly, for cover", () => {
    expect(fitPicture(300, 100, 30, "cover")).toEqual({
      x: -30,
      y: 0,
      w: 90,
      h: 30,
    });
  });

  it("places nothing for a picture with no area", () => {
    expect(fitPicture(0, 100, 30, "contain")).toBeUndefined();
  });
});

describe("glyphSide", () => {
  it("is a share of the box, up to a limit", () => {
    expect(glyphSide(20)).toBe(12);
    expect(glyphSide(200)).toBe(24);
  });
});
