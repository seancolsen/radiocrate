import type { Page } from "@playwright/test";
import { test, expect, look } from "./fixtures";
import { App, rpcAnswered } from "./support/app";

// Building, saving and reopening queries, against the real server: what the
// query builder writes goes through Querydown, the SQL it compiles to and
// DuckDB on the sample library, and comes back as the grid's rows.

/** A filter that keeps the library's ten most played tracks (80 plays and
 * up), and a sort that puts the most played first, ties broken by title. */
const MOST_PLAYED = "play_count:>=80";
const BY_PLAYS = "\\\\play_count \\d \\\\title";

/** The active page's toolbar (other tabs' pages stay mounted, hidden). */
function toolbar(page: Page) {
  return page.getByTestId("query-toolbar").filter({ visible: true });
}

/** The active page's custom Querydown input for a section, by its
 * placeholder ("Filter", "Sort"). */
function input(page: Page, hint: "Filter" | "Sort") {
  return page.getByPlaceholder(hint).filter({ visible: true });
}

/** Opens a section's builder from its toggle, unless it's already open. */
async function openSection(page: Page, name: "Filter" | "Sort") {
  const toggle = toolbar(page).getByRole("button", { name, exact: true });
  if ((await input(page, name).count()) === 0) await toggle.click();
  await expect(input(page, name)).toBeVisible();
}

/** Opens the Sort builder on a custom sort. A track query starts on its
 * table's default sort preset, which the section's options trade for an
 * empty custom sort. */
async function openCustomSort(page: Page) {
  const toggle = toolbar(page).getByRole("button", {
    name: "Sort",
    exact: true,
  });
  if ((await toggle.getAttribute("aria-pressed")) !== "true")
    await toggle.click();
  await expect(page.getByText("Artist, album, year")).toBeVisible();
  await toolbar(page).getByRole("button", { name: "Sort options" }).click();
  await page.getByRole("menuitemradio", { name: "Custom sort" }).click();
  await expect(input(page, "Sort")).toBeVisible();
}

test("a filter and a sort built in the toolbar pick and order the rows", async ({
  app,
  page,
}) => {
  await app.openSource("Tracks");
  await expect(toolbar(page).getByText("63 tracks")).toBeVisible();

  await test.step("filter to the most played tracks", async () => {
    await openSection(page, "Filter");
    await input(page, "Filter").fill(MOST_PLAYED);
    await expect(toolbar(page).getByText("10 tracks")).toBeVisible();
    await expect.poll(() => app.grid.rowCount()).toBe(10);
    await look(page, "filtered");
  });

  await test.step("sort them by plays, most first", async () => {
    await openCustomSort(page);
    await input(page, "Sort").fill(BY_PLAYS);
    // The filtered rows came in the default sort's order, by artist; once the
    // custom sort has run, the most played track of all leads.
    await expect
      .poll(() => app.grid.text(1))
      .toMatch(/^Michael Jackson\tBillie Jean\t/);
    await look(page, "sorted");
  });

  await test.step("the grid shows exactly those rows, in that order", async () => {
    await expect(toolbar(page).getByText("10 tracks")).toBeVisible();
    expect(await app.grid.text()).toMatchSnapshot("most-played.txt");
  });
});

test("a time-relative preset matches by the server's pinned clock", async ({
  app,
  page,
  api,
  db,
}) => {
  // Every track in the sample library was played in the six days before the
  // pinned instant (2026-01-15 12:00), so "Not played recently" (no play in
  // the last month) matches none of them. Take the last six weeks of plays
  // away from two tracks, and those two are the ones it matches. On the real
  // clock, months later, it would match every track.
  await test.step("arrange: two tracks last played before December", async () => {
    const plays = await db.query(`
      select cast(p.track as text) as track,
             strftime(p.timestamp, '%Y-%m-%d %H:%M:%S') as timestamp
      from play p join track t on t.id = p.track
      where t.title in ('Computer Blue', 'Speak to Me')
        and p.timestamp >= timestamp '2025-12-01 00:00:00'`);
    expect(plays.length).toBeGreaterThan(0);
    await api.rpc("dml", {
      operations: plays.map((play, i) => ({
        operation: "delete",
        id: `play-${i}`,
        table: "play",
        where: { track: play.track, timestamp: play.timestamp },
      })),
    });
  });

  await app.openSource("Tracks");
  await expect(toolbar(page).getByText("63 tracks")).toBeVisible();

  await test.step("apply “Not played recently” from the Filter options", async () => {
    // The ⋮ shows on an open section's toggle.
    await openSection(page, "Filter");
    await toolbar(page).getByRole("button", { name: "Filter options" }).click();
    await page
      .getByRole("menuitemcheckbox", { name: "Not played recently" })
      .click();
    await page.keyboard.press("Escape");
    await expect(toolbar(page).getByText("2 tracks")).toBeVisible();
    await expect.poll(() => app.grid.rowCount()).toBe(2);
    await look(page, "not-played-recently");
  });

  await test.step("it matches exactly the two tracks", async () => {
    expect(await app.grid.text()).toMatchSnapshot("not-played-recently.txt");
  });
});

test("a saved query autosaves its edits and reopens with them after a reload", async ({
  app,
  page,
}) => {
  // The autosave alone waits out 5 s of quiet after the last edit's run.
  test.setTimeout(60_000);

  await test.step("start a new query and name it", async () => {
    await page.getByRole("button", { name: "New query", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Close new query" }),
    ).toBeVisible();
    await toolbar(page).getByRole("button", { name: "Query actions" }).click();
    await page.getByRole("menuitem", { name: /^Rename/ }).click();
    await page.keyboard.type("Most played");
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("button", { name: "Close Most played" }),
    ).toBeVisible();
  });

  await test.step("filter it to the most played tracks", async () => {
    await openSection(page, "Filter");
    await input(page, "Filter").fill(MOST_PLAYED);
    await expect(toolbar(page).getByText("10 tracks")).toBeVisible();
    await look(page, "new-query");
  });

  await test.step("save it: the first save of a new query is explicit", async () => {
    const added = rpcAnswered(page, "query.add");
    await toolbar(page).getByRole("button", { name: "Save" }).click();
    expect((await added).ok()).toBe(true);
    await expect(
      toolbar(page).getByRole("button", { name: "Save" }),
    ).toHaveCount(0);
    await app.openExplorer();
    await expect(app.source("Most played")).toBeVisible();
    await look(page, "saved");
  });

  await test.step("sort it, and it saves itself once the app goes quiet", async () => {
    // No Save click and nothing that flushes the queue: the write goes out
    // only after the app has been idle for its 5 s.
    const updated = rpcAnswered(page, "source.update_definition", 20_000);
    await openCustomSort(page);
    await input(page, "Sort").fill(BY_PLAYS);
    await expect
      .poll(() => app.grid.text(1))
      .toMatch(/^Michael Jackson\tBillie Jean\t/);
    // A saved query never offers Save for its edits, nor marks them unsaved.
    await expect(
      toolbar(page).getByRole("button", { name: "Save" }),
    ).toHaveCount(0);
    const response = await updated;
    expect(response.ok()).toBe(true);
    const { params } = response.request().postDataJSON() as {
      params: { definition: string };
    };
    expect(JSON.parse(params.definition)).toMatchObject({
      filter: { custom: MOST_PLAYED },
      sort: { custom: BY_PLAYS },
    });
    await look(page, "autosaved");
  });

  await test.step("close it and reload: it's in the explorer", async () => {
    // Closed, so that the reload restores no tab from the browser's storage:
    // what reopens comes from the server.
    await page.getByRole("button", { name: "Close Most played" }).click();
    await app.reload();
    await app.openExplorer();
    await expect(app.source("Most played")).toBeVisible();
    await look(page, "reloaded");
  });

  await test.step("it reopens with the sort it autosaved, and its rows", async () => {
    await app.openSource("Most played");
    await expect(toolbar(page).getByText("10 tracks")).toBeVisible();
    await openSection(page, "Sort");
    await expect(input(page, "Sort")).toHaveText(BY_PLAYS);
    await expect
      .poll(() => app.grid.text(1))
      .toMatch(/^Michael Jackson\tBillie Jean\t/);
    expect(await app.grid.text()).toMatchSnapshot("most-played.txt");
    await look(page, "reopened");
  });
});

// "New query" doesn't wait for `preset.list`: the app is ready (its sources
// listed, New query enabled) before the presets are, so a quick click opens a
// query seeded from none. Once they land, a new query the user hasn't touched
// gets its table's defaults, as if they'd been there when it opened, rather
// than staying on an empty display (every raw column, ids and all). Here the
// preset list is held back until the tab is open, to make the race certain.
test("a new query opened before the presets load still gets its table's defaults", async ({
  page,
}) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/rpc", async (route) => {
    const body = route.request().postDataJSON() as { method?: string };
    if (body.method === "preset.list") await held;
    await route.fallback();
  });
  // Not `app.load()`, which waits for the presets this test holds back.
  const app = new App(page);
  await page.goto("/?expose=1");
  await page.waitForFunction(
    () => window.__appStore?.state.sources.status === "ready",
  );

  await page.getByRole("button", { name: "New query", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Close new query" }),
  ).toBeVisible();
  release();
  await page.waitForFunction(
    () => window.__appStore.state.presetsStatus === "ready",
  );

  await input(page, "Filter").fill(MOST_PLAYED);
  await expect(toolbar(page).getByText("10 tracks")).toBeVisible();
  await look(page, "new-query");
  // The display preset "Basic" in force: artists first, then the title (on
  // whichever row; the query has no sort).
  await expect
    .poll(() => app.grid.text())
    .toMatch(/^The Beatles\tLucy in the Sky With Diamonds\t1967\t/m);
});

// "Full Querydown" inlines the presets a query names into its text, so before
// the presets are listed it would drop their sort, display and filter without
// a word, and autosave the loss. Until they land it can't be chosen; after,
// the full query carries every one of them.
test("Full Querydown waits for the presets, then inlines every one the query names", async ({
  page,
}) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/rpc", async (route) => {
    const body = route.request().postDataJSON() as { method?: string };
    if (body.method === "preset.list") await held;
    await route.fallback();
  });
  // Not `app.load()` or `app.openSource()`, which wait for the presets (a
  // query isn't run without them).
  const app = new App(page);
  await page.goto("/?expose=1");
  await page.waitForFunction(
    () => window.__appStore?.state.sources.status === "ready",
  );
  await app.openExplorer();
  await app.source("Tracks").click();
  await expect.poll(() => app.activeTabName()).toBe("Tracks");

  const openBase = async () => {
    await toolbar(page).getByRole("button", { name: "Query actions" }).click();
    await page.getByRole("menuitem", { name: "Base" }).click();
  };
  const fullQuerydown = page.getByRole("menuitemradio", {
    name: "Full Querydown",
  });
  await openBase();
  await expect(fullQuerydown).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  release();
  await page.waitForFunction(
    () => window.__appStore.state.presetsStatus === "ready",
  );
  // What the presets Tracks names say, now that they're in.
  const named = await page.evaluate(() => {
    const store = window.__appStore;
    const { live } = store.queryTab(store.activeTabId()!)!;
    const ids = [
      ...live.filter.presets,
      "preset" in live.sort ? live.sort.preset : null,
      "preset" in live.display ? live.display.preset : null,
    ];
    return store.state.presets
      .filter((p) => ids.includes(p.id))
      .map((p) => p.definition.trim())
      .filter((text) => text !== "");
  });
  expect(named.length).toBeGreaterThanOrEqual(2);

  await openBase();
  await fullQuerydown.click();
  const full = await page.evaluate(() => {
    const store = window.__appStore;
    return store.queryTab(store.activeTabId()!)?.live.full ?? null;
  });
  expect(full).not.toBeNull();
  for (const text of named) expect(full).toContain(text);
  await look(page, "full-querydown");
});

// The app's presets are built in, read-only, and customized by copying
// (specs/2026-12-built-in-defaults §4.4). Copying the default display of the
// seeded "Albums" query makes the copy that page's display, and, once saved,
// the album table's default in the built-in's place; the built-in stays
// listed beside it.
test("editing a copy of a built-in display makes it the default, the built-in still listed", async ({
  app,
  page,
}) => {
  // The query's autosave waits out 5 s of quiet after the preset's save.
  test.setTimeout(60_000);
  const editor = page.getByLabel("Preset definition").filter({ visible: true });

  await app.openSource("Albums");
  const display = toolbar(page).getByRole("button", {
    name: "Display",
    exact: true,
  });

  await test.step("open the built-in display and copy it", async () => {
    await display.click();
    await expect(toolbar(page).getByText("Built-in")).toBeVisible();
    await toolbar(page).getByRole("button", { name: "Edit a copy" }).click();
    // The copy is open, its definition taking the caret.
    await expect(
      toolbar(page).getByRole("textbox", { name: "Preset name" }),
    ).toHaveValue("Basic copy");
    await expect(editor).toBeFocused();
    await look(page, "copied");
  });

  await test.step("add a column to the copy, and save it", async () => {
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type("\n$duration @{formatter:{type:duration}}");
    await expect.poll(() => app.grid.text(1)).toMatch(/\t\d+:\d\d(:\d\d)?$/m);
    const added = rpcAnswered(page, "preset.add");
    const saved = rpcAnswered(page, "source.update_definition", 20_000);
    await toolbar(page).getByRole("button", { name: "Create preset" }).click();
    expect((await added).ok()).toBe(true);
    // The query now stores the reference, once the app goes quiet.
    expect((await saved).ok()).toBe(true);
    await look(page, "saved");
  });

  await test.step("after a reload, the page uses the copy, and the menu lists both", async () => {
    await app.reload();
    await app.openSource("Albums");
    if ((await display.getAttribute("aria-pressed")) !== "true") {
      await display.click();
    }
    await expect(
      toolbar(page).getByRole("button", { name: /^Basic copy/ }),
    ).toBeVisible();
    await toolbar(page)
      .getByRole("button", { name: "Display options" })
      .click();
    await expect(
      page.getByRole("menuitemradio", { name: "Basic", exact: true }),
    ).toHaveAttribute("aria-checked", "false");
    await expect(
      page.getByRole("menuitemradio", { name: "Basic copy" }),
    ).toHaveAttribute("aria-checked", "true");
    await look(page, "menu");
    await page.keyboard.press("Escape");
  });

  await test.step("a new album query opens on the copy, its table's default now", async () => {
    await page.getByRole("button", { name: "New query", exact: true }).click();
    await toolbar(page).getByRole("button", { name: "Query actions" }).click();
    await page.getByRole("menuitem", { name: "Base" }).click();
    await page
      .getByRole("menuitemradio", { name: "album", exact: true })
      .click();
    const live = await page.evaluate(() => {
      const store = window.__appStore;
      return store.queryTab(store.activeTabId()!)?.live;
    });
    const copy = await page.evaluate(
      () =>
        window.__appStore.state.presets.find((p) => p.name === "Basic copy")
          ?.id,
    );
    expect(copy).toBeDefined();
    expect(live?.display).toEqual({ preset: copy });
    await look(page, "new-album-query");
  });
});
