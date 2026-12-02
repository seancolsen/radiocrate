import type { Page } from "@playwright/test";
import { test, expect, look } from "./fixtures";
import type { App } from "./support/app";
import type { Db } from "./support/api";

// Album covers against the real server: what the scan found for the sample's
// six albums, the playing track's cover in the now-playing bar, and "Find
// cover art" putting covers back. How the bar and the dialog look in each
// state is `tests/visual`'s (`now-playing/cover`, `find-cover/*`); the search's
// rules, case by case, are `backend/src/covers.rs`'s tests.
//
// The sample's covers (`sample-data/realistic/generator/collection.yaml`):
// Sgt. Pepper's and The Velvet Underground & Nico's are in their folders only;
// The Dark Side of the Moon's and Rumours's are in their tracks only;
// Thriller's is in both; and Purple Rain's folder has a copy too small to
// use, so the scan takes the one in its tracks, a PNG.

/** Opens Albums and waits for all six. */
async function openAlbums(app: App): Promise<void> {
  if ((await app.activeTabName()) !== "Albums") await app.openSource("Albums");
  await expect.poll(() => app.grid.rowCount()).toBe(6);
}

/** Each album's cover, by title: its type and size, as the scan recorded
 * them, or null. */
async function covers(db: Db): Promise<Record<string, string | null>> {
  const rows = await db.query(
    `SELECT a.title, CASE WHEN a.cover IS NULL THEN NULL
       ELSE pic.mime || ' ' || pic.width || '×' || pic.height END AS cover
     FROM album a LEFT JOIN app.attachment pic ON pic.id = a.cover`,
  );
  return Object.fromEntries(
    rows.map((r) => [
      String(r.title),
      r.cover === null ? null : String(r.cover),
    ]),
  );
}

/** The "Find cover art" dialog. */
const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "Find cover art" });

test("the scan finds each album's cover in its folder or its tracks", async ({
  app,
  page,
  db,
}) => {
  await test.step("every album has the cover the sample gives it", async () => {
    expect(await covers(db)).toEqual({
      "Sgt. Pepper’s Lonely Hearts Club Band": "image/jpeg 600×600",
      "The Velvet Underground & Nico": "image/jpeg 600×600",
      "The Dark Side of the Moon": "image/jpeg 600×600",
      Rumours: "image/jpeg 600×600",
      Thriller: "image/jpeg 600×600",
      // Not the 200 px copy in its folder.
      "Purple Rain": "image/png 600×600",
    });
  });

  await test.step("Albums shows them as thumbnails, first after the hidden id", async () => {
    let thumbnails = 0;
    page.on("response", (r) => {
      if (
        /\/api\/attachments\/\w+\/thumbnail$/.test(new URL(r.url()).pathname)
      ) {
        thumbnails += r.ok() ? 1 : 0;
      }
    });
    await openAlbums(app);
    // The built-in display names `$cover` with no annotation: its values come
    // from an attachment field, so they're thumbnails.
    expect(
      await page.evaluate(() => {
        const s = window.__appStore;
        const id = s.activeTabId()!;
        return s.state.pages[id]?.result?.visible[0]?.meta.formatter;
      }),
    ).toEqual({ type: "thumbnail", size: 40, fit: "contain", place: "left" });
    await expect.poll(() => thumbnails).toBe(6);
    await page.evaluate(() => document.fonts.ready);
    await look(page, "albums");
    await expect(app.grid.canvas).toHaveScreenshot("albums.png");
  });
});

test("the now-playing bar shows the playing track's album cover", async ({
  app,
  page,
  db,
}) => {
  const cover = String(
    await db.value(
      `SELECT a.cover FROM album a JOIN track t ON t.album = a.id
       WHERE t.title = 'Dreams'`,
    ),
  );
  await app.openSource("Tracks");
  await expect.poll(() => app.grid.rowCount()).toBe(63);
  await (await app.grid.row("Dreams")).dblclick();
  const bar = page.getByTestId("now-playing");
  await expect(bar.getByText("Dreams", { exact: true })).toBeVisible();
  const picture = bar.getByRole("img", { name: "Album cover" });
  await expect(picture).toHaveAttribute(
    "src",
    new RegExp(`/api/attachments/${cover}/thumbnail\\?size=\\d+$`),
  );
  await expect
    .poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  // Left of the play button.
  const pictureBox = (await picture.boundingBox())!;
  const playBox = (await bar
    .getByRole("button", { name: /^(Pause|Play)$/ })
    .boundingBox())!;
  expect(pictureBox.x + pictureBox.width).toBeLessThan(playBox.x);
  await look(page, "playing");
});

test("Find cover art puts back covers from a folder and from tracks", async ({
  app,
  page,
  api,
  db,
}) => {
  const scanned = await covers(db);
  const titles = ["Rumours", "The Velvet Underground & Nico", "Thriller"];

  await test.step("arrange: two albums without their covers", async () => {
    const rows = await db.query(
      `SELECT id::VARCHAR AS id FROM album
       WHERE title IN ('Rumours', 'The Velvet Underground & Nico')`,
    );
    await api.rpc("dml", {
      operations: rows.map((r, i) => ({
        operation: "update",
        id: `clear-${i}`,
        table: "album",
        where: { id: r.id as string },
        values: { cover: null },
      })),
    });
  });

  await test.step("choose three albums: the one with a cover is left out", async () => {
    await openAlbums(app);
    await (await app.grid.row(titles[0])).click();
    for (const title of titles.slice(1)) {
      await (await app.grid.row(title)).click({ modifiers: ["Control"] });
    }
    await (await app.grid.row(titles[2])).openMenu();
    await page.getByRole("menuitem", { name: "Find cover art…" }).click();
    await expect(dialog(page).getByText("3 albums")).toBeVisible();
    await expect(
      dialog(page).getByRole("checkbox", { name: "Re-fetch covers" }),
    ).not.toBeChecked();
    await expect(
      dialog(page).getByRole("checkbox", { name: "Folder" }),
    ).toBeChecked();
    await expect(
      dialog(page).getByRole("checkbox", { name: "Track metadata" }),
    ).toBeChecked();
    const albums = dialog(page).getByRole("list", { name: "Albums" });
    await expect(albums.getByRole("listitem")).toHaveCount(2);
    await expect(albums).not.toContainText("Thriller");
    await look(page, "choosing");
  });

  await test.step("re-fetching lists it too, with the cover it has", async () => {
    await dialog(page).getByText("Re-fetch covers", { exact: true }).click();
    const albums = dialog(page).getByRole("list", { name: "Albums" });
    await expect(albums.getByRole("listitem")).toHaveCount(3);
    const thriller = albums
      .getByRole("listitem")
      .filter({ hasText: "Thriller" });
    await expect(thriller.locator("img")).toHaveAttribute(
      "src",
      /\/api\/attachments\/\w+\/thumbnail/,
    );
    await dialog(page).getByText("Re-fetch covers", { exact: true }).click();
    await expect(albums.getByRole("listitem")).toHaveCount(2);
  });

  await test.step("search both channels", async () => {
    await dialog(page).getByRole("button", { name: "Search" }).click();
    await expect(dialog(page).getByRole("status")).toHaveText(
      "Found 2 of 2 covers",
    );
    const albums = dialog(page).getByRole("list", { name: "Albums" });
    const status = (title: string) =>
      albums.getByRole("listitem").filter({ hasText: title });
    await expect(status("Rumours")).toContainText("Found in track metadata");
    await expect(status("The Velvet Underground & Nico")).toContainText(
      "Found in folder",
    );
    await look(page, "done");
  });

  await test.step("the albums have their covers again", async () => {
    expect(await covers(db)).toEqual(scanned);
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
  });

  await test.step("an album that has a cover has nothing to search, unless it's re-fetched", async () => {
    await (await app.grid.row("Rumours")).click();
    await (await app.grid.row("Rumours")).openMenu();
    await page.getByRole("menuitem", { name: "Find cover art…" }).click();
    await expect(
      dialog(page).getByText("The album already has cover art."),
    ).toBeVisible();
    const search = dialog(page).getByRole("button", { name: "Search" });
    await expect(search).toBeDisabled();
    await dialog(page).getByText("Re-fetch covers", { exact: true }).click();
    await expect(search).toBeEnabled();
    // The folder alone has nothing for an album whose cover is in its tracks.
    await dialog(page).getByText("Track metadata", { exact: true }).click();
    await search.click();
    await expect(dialog(page).getByRole("status")).toHaveText(
      "Found 0 of 1 cover",
    );
    await expect(dialog(page).getByText("Not found")).toBeVisible();
    // The album keeps the cover it has.
    expect(await covers(db)).toEqual(scanned);
    await page.keyboard.press("Escape");
  });
});

test("an album's cover field finds its cover, and the editor shows it", async ({
  app,
  page,
  api,
  db,
}) => {
  await test.step("arrange: Rumours without its cover", async () => {
    const id = String(
      await db.value(`SELECT id::VARCHAR FROM album WHERE title = 'Rumours'`),
    );
    await api.rpc("dml", {
      operations: [
        {
          operation: "update",
          id: "clear",
          table: "album",
          where: { id },
          values: { cover: null },
        },
      ],
    });
  });

  const editor = page.getByRole("complementary", { name: /^Edit / });
  const cover = editor.locator("[data-field-row]").filter({ hasText: "cover" });

  await test.step("open Rumours in the record editor", async () => {
    await openAlbums(app);
    await (await app.grid.row("Rumours")).openMenu();
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    await expect(editor.getByRole("heading")).toHaveText("Edit album");
    await expect(cover.getByText("No attachment")).toBeVisible();
  });

  await test.step("find it from the field, and the editor reads it again", async () => {
    await cover.getByRole("button", { name: "Find cover art…" }).click();
    await expect(dialog(page).getByText("1 album")).toBeVisible();
    await dialog(page).getByRole("button", { name: "Search" }).click();
    await expect(dialog(page).getByRole("status")).toHaveText(
      "Found 1 of 1 cover",
    );
    // Read again while the dialog still says how it went.
    await expect(cover.getByText("JPEG image", { exact: true })).toBeVisible();
    await look(page, "found");
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
    await expect(editor.getByRole("button", { name: "Save" })).toBeHidden();
  });
});
