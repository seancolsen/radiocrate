import { test, expect, look } from "./fixtures";
import { App, rpcAnswered } from "./support/app";
import { arrangePlaylist, titles } from "./support/playlists";

// A playlist's life: made from the explorer, filled from Tracks, rearranged by
// dragging its rows, and an entry taken out again — each written to the real
// database and read back after a reload.
//
// Only the first test makes its playlist through the UI. The others arrange
// theirs through the API, with the app's own builders for the writes (as
// `createPlaylist` sends them), so each acts through the UI only for its own
// point.

const ROAD_TRIP = ["Dreams", "The Chain", "Go Your Own Way", "Songbird"];

test("a playlist made from the explorer is listed there, and stays", async ({
  app,
  page,
}) => {
  await test.step("Add playlist puts a new one at the top, up for naming", async () => {
    await app.openExplorer();
    await page.getByRole("button", { name: "Source list actions" }).click();
    const created = rpcAnswered(page, "dml");
    await page.getByRole("menuitem", { name: "Add playlist" }).click();
    await created;
    const field = page.getByRole("textbox", { name: "Playlist name" });
    await expect(field).toBeFocused();
    await look(page, "naming");

    const renamed = rpcAnswered(page, "source.rename");
    await field.fill("Road Trip");
    await field.press("Enter");
    await renamed;
    await expect(app.source("Road Trip")).toBeVisible();
    await look(page, "named");
  });

  await test.step("it's still there, named, after a reload", async () => {
    await app.reload();
    await app.openExplorer();
    await expect(app.sources).toMatchAriaSnapshot(`
      - tree "Sources":
        - treeitem "Road Trip" [level=1]
        - treeitem "Tracks" [level=1]
        - treeitem "Albums" [level=1]
        - treeitem "Artists" [level=1]
    `);
    await look(page, "after-reload");
  });
});

test("tracks added from Tracks' row menu land at the playlist's end, in order", async ({
  page,
  api,
  db,
}) => {
  await arrangePlaylist(api, db, "Road Trip", ["Songbird"]);
  const app = new App(page);
  await app.load();

  await test.step("select three tracks in Tracks", async () => {
    await app.openSource("Tracks");
    await (await app.grid.row("Dreams")).click();
    await (await app.grid.row("The Chain")).click({ modifiers: ["Control"] });
    await (
      await app.grid.row("Go Your Own Way")
    ).click({
      modifiers: ["Control"],
    });
    await look(page, "selected");
  });

  await test.step("add them through the row menu's dialog", async () => {
    await (await app.grid.row("Go Your Own Way")).openMenu();
    await page.getByRole("menuitem", { name: "Add to playlist…" }).click();
    const dialog = page.getByRole("dialog", { name: "Add to playlist" });
    await expect(dialog.getByText("3 tracks", { exact: true })).toBeVisible();
    await look(page, "dialog");
    await dialog.getByRole("treeitem", { name: "Road Trip" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("toast")).toHaveText(
      "Added 3 tracks to “Road Trip”",
    );
  });

  await test.step("the playlist lists them after what it held, as Tracks shows them", async () => {
    await app.openSource("Road Trip");
    await expect.poll(() => app.grid.rowCount()).toBe(4);
    expect(await app.grid.text()).toMatchSnapshot("added.txt");
    await look(page, "playlist");
  });

  await test.step("and still does after a reload", async () => {
    await app.reload();
    await app.openSource("Road Trip");
    await expect.poll(() => app.grid.rowCount()).toBe(4);
    expect(await app.grid.text()).toMatchSnapshot("added.txt");
  });
});

test("a track found with the playlist's Add tracks lands at its end", async ({
  page,
  api,
  db,
}) => {
  await arrangePlaylist(api, db, "Road Trip", ROAD_TRIP);
  const app = new App(page);
  await app.load();
  await app.openSource("Road Trip");
  await expect.poll(() => app.grid.rowCount()).toBe(ROAD_TRIP.length);

  await test.step("search for it in the track picker and take it", async () => {
    await page.getByRole("button", { name: "Add tracks" }).click();
    const picker = page.getByRole("dialog", { name: "Pick track" });
    await page.keyboard.type("never going back");
    await expect(picker.getByText("1 result", { exact: true })).toBeVisible();
    await look(page, "picker");
    await page.keyboard.press("Enter");
    await expect(picker).toBeHidden();
    await expect(page.getByTestId("toast")).toHaveText(
      "Added 1 track to “Road Trip”",
    );
  });

  await test.step("the playlist has it last, and still does after a reload", async () => {
    const added = [...ROAD_TRIP, "Never Going Back Again"];
    await expect.poll(() => titles(app, added)).toEqual(added);
    await look(page, "added");
    await app.reload();
    await app.openSource("Road Trip");
    await expect.poll(() => titles(app, added)).toEqual(added);
  });
});

test("dragging a playlist's row moves it, and the order stays", async ({
  page,
  api,
  db,
}) => {
  await arrangePlaylist(api, db, "Road Trip", ROAD_TRIP);
  const app = new App(page);
  await app.load();
  await app.openSource("Road Trip");
  await expect.poll(() => titles(app, ROAD_TRIP)).toEqual(ROAD_TRIP);

  await test.step("drag Songbird up, between Dreams and The Chain", async () => {
    const from = await (await app.grid.row("Songbird")).point();
    const to = await (await app.grid.row("The Chain")).box();
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x + 40, to.y + 2, { steps: 10 });
    await expect(page.getByText("1 track", { exact: true })).toBeVisible();
    await look(page, "dragging");
    const moved = rpcAnswered(page, "dml");
    await page.mouse.up();
    await moved;
    await app.settled();
  });

  const order = ["Dreams", "Songbird", "The Chain", "Go Your Own Way"];
  await test.step("the rows follow the drop", async () => {
    await expect.poll(() => titles(app, ROAD_TRIP)).toEqual(order);
    expect(await app.grid.text()).toMatchSnapshot("reordered.txt");
    await look(page, "dropped");
  });

  await test.step("and keep the order after a reload", async () => {
    await app.reload();
    await app.openSource("Road Trip");
    await expect.poll(() => titles(app, ROAD_TRIP)).toEqual(order);
  });
});

test("an entry removed from the row menu is gone from the playlist, not the library", async ({
  page,
  api,
  db,
}) => {
  await arrangePlaylist(api, db, "Road Trip", ROAD_TRIP);
  const app = new App(page);
  await app.load();
  await app.openSource("Road Trip");
  await expect.poll(() => titles(app, ROAD_TRIP)).toEqual(ROAD_TRIP);

  const rest = ["Dreams", "Go Your Own Way", "Songbird"];
  await test.step("remove The Chain", async () => {
    await (await app.grid.row("The Chain")).openMenu();
    const removed = rpcAnswered(page, "dml");
    await page.getByRole("menuitem", { name: "Remove from playlist" }).click();
    await removed;
    await app.settled();
    await expect.poll(() => titles(app, ROAD_TRIP)).toEqual(rest);
    await look(page, "removed");
  });

  await test.step("it stays gone after a reload", async () => {
    await app.reload();
    await app.openSource("Road Trip");
    await expect.poll(() => titles(app, ROAD_TRIP)).toEqual(rest);
  });

  await test.step("and the track is still in Tracks", async () => {
    await app.openSource("Tracks");
    await expect.poll(() => app.grid.rowCount()).toBe(63);
    await expect.poll(() => app.grid.find("The Chain")).not.toBeNull();
    await look(page, "tracks");
  });
});

test("the Add to playlist dialog makes a new playlist of the tracks", async ({
  app,
  page,
}) => {
  await test.step("select two tracks in Tracks", async () => {
    await app.openSource("Tracks");
    await (await app.grid.row("Dreams")).click();
    await (await app.grid.row("The Chain")).click({ modifiers: ["Control"] });
  });

  await test.step("name a new playlist in the dialog", async () => {
    await (await app.grid.row("The Chain")).openMenu();
    await page.getByRole("menuitem", { name: "Add to playlist…" }).click();
    const dialog = page.getByRole("dialog", { name: "Add to playlist" });
    await dialog.getByRole("button", { name: "New playlist" }).click();
    const field = dialog.getByRole("textbox", { name: "New playlist name" });
    await expect(field).toBeFocused();
    await field.fill("Fresh");
    await look(page, "naming");
    const created = rpcAnswered(page, "dml");
    await field.press("Enter");
    await created;
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("toast")).toHaveText(
      "Added 2 tracks to “Fresh”",
    );
  });

  await test.step("the playlist holds them, after a reload too", async () => {
    await app.reload();
    await app.openSource("Fresh");
    await expect
      .poll(() => titles(app, ["Dreams", "The Chain"]))
      .toEqual(["Dreams", "The Chain"]);
    await look(page, "playlist");
  });
});

test("Remove duplicate tracks keeps each track's first place", async ({
  page,
  api,
  db,
}) => {
  const held = ["Dreams", "The Chain", "Dreams", "Songbird", "The Chain"];
  await arrangePlaylist(api, db, "Road Trip", held);
  const app = new App(page);
  await app.load();
  await app.openSource("Road Trip");
  await expect.poll(() => titles(app, held)).toEqual(held);

  const kept = ["Dreams", "The Chain", "Songbird"];
  await test.step("the playlist's actions menu takes the repeats out", async () => {
    await page.getByRole("button", { name: "Playlist actions" }).click();
    const removed = rpcAnswered(page, "dml");
    await page
      .getByRole("menuitem", { name: "Remove duplicate tracks" })
      .click();
    await removed;
    await expect(page.getByTestId("toast")).toHaveText(
      "Removed 2 duplicate tracks",
    );
    await expect.poll(() => titles(app, held)).toEqual(kept);
    await look(page, "deduplicated");
  });

  await test.step("and they stay out after a reload", async () => {
    await app.reload();
    await app.openSource("Road Trip");
    await expect.poll(() => titles(app, held)).toEqual(kept);
  });
});
