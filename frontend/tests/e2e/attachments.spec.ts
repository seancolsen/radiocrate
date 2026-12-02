import fs from "node:fs";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { test, expect, look } from "./fixtures";
import { rpcAnswered, type App } from "./support/app";

// Attachment fields against the real server (spec
// `specs/2026-11-attachment-fields`, §12's phase 2 journey): one made on
// `album` from the Data structure page, content uploaded into it from the
// record editor, saved, read back after a reload, downloaded byte for byte,
// and the same content attached twice stored once. How the field looks in
// each state is `tests/visual/record.spec.ts`'s.
//
// The field is `booklet`: `album.cover` is the app's own (migration 0029),
// and the scan has filled it already (`covers.spec.ts`).

/** The content uploaded: a 300 × 200 PNG, a test asset rather than part of
 * the sample library. */
const COVER = path.join(import.meta.dirname, "assets", "cover.png");

// Chromium names a download "download" when its name won't encode in the
// locale's charset, and this one's en dash doesn't in the bare C locale of a
// container. A desktop has a UTF-8 one; so does the browser here.
test.use({
  launchOptions: {
    env: { ...process.env, LANG: "C.UTF-8", LC_ALL: "C.UTF-8" },
  },
});

/** The record-editor sidebar (the explorer is an `<aside>` too, so it's
 * matched on its name). */
const editorPanel = (page: Page) =>
  page.getByRole("complementary", { name: /^Edit / });

/** Opens Albums and waits for all six. */
async function openAlbums(app: App): Promise<void> {
  if ((await app.activeTabName()) !== "Albums") await app.openSource("Albums");
  await expect.poll(() => app.grid.rowCount()).toBe(6);
}

/** Opens the record editor on the album titled `title`, from its row's menu. */
async function editAlbum(
  app: App,
  page: Page,
  title: string,
): Promise<Locator> {
  await (await app.grid.row(title)).openMenu();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const editor = editorPanel(page);
  await expect(editor.getByRole("heading")).toHaveText("Edit album");
  await expect(editor.getByText(title, { exact: true })).toBeVisible();
  return editor;
}

/** The editor's `booklet` field. */
const booklet = (editor: Locator) =>
  editor.locator("[data-field-row]").filter({ hasText: "booklet" });

/** Chooses the picture for the editor's `booklet` field, as the file picker
 * would, and waits for the upload to land in the field. */
async function uploadBooklet(page: Page, editor: Locator): Promise<void> {
  const uploaded = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === "/api/attachments" &&
      r.request().method() === "POST",
  );
  await booklet(editor).locator('input[type="file"]').setInputFiles(COVER);
  expect((await uploaded).ok()).toBe(true);
  await expect(
    booklet(editor).getByText("PNG image", { exact: true }),
  ).toBeVisible();
}

/** Saves the editor and waits until it has nothing left to save. */
async function save(page: Page, editor: Locator): Promise<void> {
  const saved = rpcAnswered(page, "dml");
  await editor.getByRole("button", { name: "Save" }).click();
  expect((await saved).ok()).toBe(true);
  await expect(editor.getByRole("button", { name: "Reset" })).toBeHidden();
  await expect(editor.getByRole("button", { name: /^Sav/ })).toBeHidden();
}

test("an attachment uploaded into a field is kept, downloads intact, and is stored once", async ({
  app,
  page,
  db,
}) => {
  // A column made, two uploads, two saves and a reload.
  test.setTimeout(90_000);

  await test.step("make an attachment field on album", async () => {
    await app.openExplorer();
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("menuitem", { name: "Data structure" }).click();
    const tree = page.getByRole("tree", { name: "Data structure" });
    await tree.getByRole("treeitem", { name: /^album \d/ }).click();
    await tree
      .getByRole("treeitem", { name: /^Fields / })
      .getByRole("button", { name: "Add field" })
      .click();
    await page.getByRole("menuitem", { name: "Column…" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Name").fill("booklet");
    await dialog.getByLabel("Type").selectOption("Attachment");
    const made = rpcAnswered(page, "ddl");
    await dialog
      .getByRole("button", { name: "Add column", exact: true })
      .click();
    expect((await made).ok()).toBe(true);
    await expect(dialog).toHaveCount(0);
    // A nullable text column, declared a link into `app.attachment`.
    expect(
      await db.query(
        `SELECT data_type AS type, is_nullable AS nullable FROM duckdb_columns()
         WHERE schema_name = 'main' AND table_name = 'album'
           AND column_name = 'booklet'`,
      ),
    ).toEqual([{ type: "VARCHAR", nullable: true }]);
    expect(
      await db.query(
        `SELECT target_schema_name AS s, target_table_name AS t
         FROM metadata.relationship
         WHERE table_name = 'album' AND column_name = 'booklet'`,
      ),
    ).toEqual([{ s: "app", t: "attachment" }]);
    await look(page, "field-made");
  });

  await test.step("upload a picture into an album, and save", async () => {
    await openAlbums(app);
    const editor = await editAlbum(app, page, "Rumours");
    await expect(booklet(editor).getByText("No attachment")).toBeVisible();
    await uploadBooklet(page, editor);
    await expect(
      editor.locator('[aria-label="booklet modified"]'),
    ).toBeVisible();
    await look(page, "uploaded");
    await save(page, editor);
  });

  await test.step("after a reload, the field shows the picture and its size", async () => {
    await app.reload();
    await openAlbums(app);
    const editor = await editAlbum(app, page, "Rumours");
    const field = booklet(editor);
    await expect(field.getByText("PNG image", { exact: true })).toBeVisible();
    // Read from the picture's header as it was uploaded.
    await expect(field.getByText(/300 × 200/)).toBeVisible();
    // The picture is the server's thumbnail, an AVIF the browser has drawn:
    // the 64 px rung, fit to 64 × 43.
    const thumbnail = field.getByTestId("attachment-value").locator("img");
    await expect(thumbnail).toHaveAttribute("src", /\/thumbnail\?size=64$/);
    await expect
      .poll(() =>
        thumbnail.evaluate((img: HTMLImageElement) => [
          img.naturalWidth,
          img.naturalHeight,
        ]),
      )
      .toEqual([64, 43]);
    await look(page, "after-reload");

    // The lightbox shows the rung covering the viewport, which is the picture
    // at its own size, since a thumbnail is never enlarged; the original is
    // no larger, so it isn't fetched.
    await field.getByRole("button", { name: "View attachment" }).click();
    const lightbox = page.getByRole("dialog", { name: "Rumours – booklet" });
    const picture = lightbox.getByRole("img", { name: "Rumours – booklet" });
    await expect(picture).toHaveAttribute("src", /\/thumbnail\?size=2048$/);
    await expect
      .poll(() =>
        picture.evaluate((img: HTMLImageElement) => [
          img.naturalWidth,
          img.naturalHeight,
        ]),
      )
      .toEqual([300, 200]);
    await look(page, "lightbox");
    await page.keyboard.press("Escape");
    await expect(lightbox).toHaveCount(0);

    const downloaded = page.waitForEvent("download");
    await field.getByRole("link", { name: "Download attachment" }).click();
    const download = await downloaded;
    expect(download.suggestedFilename()).toBe("Rumours – booklet.png");
    const saved = await download.path();
    expect(fs.readFileSync(saved).equals(fs.readFileSync(COVER))).toBe(true);
  });

  await test.step("the same picture on a second album is the same attachment", async () => {
    const editor = await editAlbum(app, page, "Thriller");
    await uploadBooklet(page, editor);
    await save(page, editor);
    const stored = await db.query(
      `SELECT count(*)::INTEGER AS attachments FROM app.attachment`,
    );
    expect(
      await db.query(
        `SELECT count(DISTINCT booklet)::INTEGER AS booklets,
                count(booklet)::INTEGER AS albums
         FROM album`,
      ),
    ).toEqual([{ booklets: 1, albums: 2 }]);
    // Nothing stored but the scan's covers and the one picture.
    expect(stored).toEqual(
      await db.query(
        `SELECT (count(DISTINCT cover) + 1)::INTEGER AS attachments FROM album`,
      ),
    );
    await look(page, "second-album");
  });
});
