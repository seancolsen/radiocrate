import type { Locator, Page } from "@playwright/test";
import { test, expect, look } from "./fixtures";
import { App, rpcAnswered } from "./support/app";
import { arrangePlaylist, titles } from "./support/playlists";

// The record editor across schemas: a track's entries in playlists live in
// `app.playlist_track`, and its form lists them, each with its playlist (in
// `app.playlist`) by the name its source gives it. An edit to one is written
// to `app`, and the playlist's page shows it.

/** The record-editor sidebar (the explorer is an `<aside>` too, so it's
 * matched on its name). */
const editorPanel = (page: Page) =>
  page.getByRole("complementary", { name: /^Edit / });

/** The editor's open value input: a field being edited. */
const valueEditor = (editor: Locator) =>
  editor.locator("textarea:not([readonly])");

const ROAD_TRIP = ["Dreams", "The Chain", "Go Your Own Way", "Songbird"];

test("a track's form lists its playlist entries, and an entry's edit saves", async ({
  page,
  api,
  db,
}) => {
  await arrangePlaylist(api, db, "Road Trip", ROAD_TRIP);
  const app = new App(page);
  await app.load();
  const editor = editorPanel(page);

  await test.step("open The Chain's form from Tracks", async () => {
    await app.openSource("Tracks");
    await expect.poll(() => app.grid.rowCount()).toBe(63);
    await (await app.grid.row("The Chain")).openMenu();
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    await expect(editor.getByRole("heading")).toHaveText("Edit track");
    await expect(
      editor.getByRole("button", { name: "Expand playlist tracks" }),
    ).toBeVisible();
    await look(page, "editor-open");
  });

  await test.step("its entry is listed, with the playlist by name", async () => {
    await editor
      .getByRole("button", { name: "Expand playlist tracks" })
      .click();
    const entry = editor.locator("[data-selectable]");
    await expect(entry).toHaveCount(1);
    await expect(entry).toContainText("Road Trip");
    await look(page, "entries");
  });

  await test.step("open the entry and move it to the end", async () => {
    await editor.getByRole("button", { name: /^Expand Road Trip/ }).click();
    const position = editor.getByRole("textbox", { name: "position" });
    await expect(position).toHaveValue("2");
    await position.click();
    await valueEditor(editor).fill("5");
    await page.keyboard.press("Escape");
    await look(page, "edited");
    const saved = rpcAnswered(page, "dml");
    await editor.getByRole("button", { name: "Save" }).click();
    await saved;
    await expect(editor.getByRole("button", { name: "Reset" })).toBeHidden();
    await expect(editor.getByRole("button", { name: /^Sav/ })).toBeHidden();
    await look(page, "saved");
  });

  await test.step("after a reload, the playlist's page has it last", async () => {
    await app.reload();
    await app.openSource("Road Trip");
    await expect
      .poll(() => titles(app, ROAD_TRIP))
      .toEqual(["Dreams", "Go Your Own Way", "Songbird", "The Chain"]);
    await look(page, "playlist");
  });
});
