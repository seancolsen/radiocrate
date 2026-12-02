import fs from "node:fs";
import path from "node:path";
import { test, expect, look } from "./fixtures";
import { E2E_NOW } from "./support/paths";
import { definitionToStored } from "../../src/query/definition";

// Thumbnails in the results grid, against the real server (spec
// `specs/2026-11-attachment-fields`, §11 and §12's phase 4 journey): a query of
// tracks shows their album's cover with no annotation, because the lineage
// traces its column to an attachment field, and the grid draws the server's
// thumbnail of it. How each place and fit looks is `tests/visual`'s
// (`results/thumbnails-*`), and what the scan finds is `covers.spec.ts`'s.

/** The cover: a 300 × 200 PNG, a test asset rather than part of the sample
 * library. */
const COVER = path.join(import.meta.dirname, "assets", "cover.png");

/** The query: Rumours's tracks, given a cover, then Thriller's, whose cover
 * is taken away. Its display names no formatter. */
const DISPLAY = "$album.cover\n$title";
const FILTER = '[\nalbum.title:="Rumours"\nalbum.title:="Thriller"\n]';
const SORT = "\\\\album.title \\\\title";

test("a query of tracks shows their album's cover, with no annotation", async ({
  app,
  page,
  api,
  db,
  request,
}) => {
  let cover = "";

  await test.step("arrange a cover on Rumours, and a query of tracks", async () => {
    // `album.cover` is the app's own attachment field, and the scan has
    // filled it from the sample's pictures. Rumours gets the test's picture
    // instead, and Thriller none.
    const uploaded = await request.post("/api/attachments", {
      data: fs.readFileSync(COVER),
      headers: { "Content-Type": "image/png" },
    });
    expect(uploaded.ok()).toBe(true);
    cover = ((await uploaded.json()) as { id: string }).id;
    const [rumours] = await db.query(
      "SELECT id::VARCHAR AS id FROM album WHERE title = 'Rumours'",
    );
    const [thriller] = await db.query(
      "SELECT id::VARCHAR AS id FROM album WHERE title = 'Thriller'",
    );
    await api.rpc("dml", {
      operations: [
        {
          operation: "update",
          id: "cover",
          table: "album",
          where: { id: rumours.id as string },
          values: { cover },
        },
        {
          operation: "update",
          id: "none",
          table: "album",
          where: { id: thriller.id as string },
          values: { cover: null },
        },
      ],
    });
    const now = Math.floor(E2E_NOW.getTime() / 1000);
    await api.rpc("query.add", {
      id: crypto.randomUUID(),
      kind: "query",
      name: "Covers",
      createdAt: now,
      modifiedAt: now,
      lastPlay: now,
      definition: definitionToStored({
        base: "track",
        filter: { custom: FILTER, presets: [] },
        sort: { custom: SORT },
        display: { custom: DISPLAY },
      }),
      parent: null,
      position: -1,
      queryId: crypto.randomUUID(),
      playlistId: null,
    });
    // The app learns of the field and the query as it loads.
    await app.reload();
  });

  await test.step("open the query: its first column is thumbnails", async () => {
    const thumbnail = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === `/api/attachments/${cover}/thumbnail`,
    );
    await app.openSource("Covers");
    // Rumours has 11 tracks, Thriller 9.
    await expect.poll(() => app.grid.rowCount()).toBe(20);
    // The column's values came from the attachment field, so it shows them
    // as thumbnails, with every default, though nothing asked for it.
    expect(
      await page.evaluate(() => {
        const s = window.__appStore;
        const id = s.activeTabId()!;
        return s.state.pages[id]?.result?.visible.map((c) => c.meta.formatter);
      }),
    ).toEqual([
      { type: "thumbnail", size: 40, fit: "contain", place: "left" },
      undefined,
    ]);
    // The 40 px box at 1×: the 64 px rung, an AVIF the server made.
    const response = await thumbnail;
    expect(response.status()).toBe(200);
    expect(new URL(response.url()).searchParams.get("size")).toBe("64");
    expect(response.headers()["content-type"]).toBe("image/avif");
    await look(page, "covers");
  });

  await test.step("the grid draws the cover beside Rumours's tracks, and nothing beside Thriller's", async () => {
    await page.evaluate(() => document.fonts.ready);
    await expect(app.grid.canvas).toHaveScreenshot("covers.png");
  });
});
