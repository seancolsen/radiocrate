import { test, expect, type Locator, type Page } from "@playwright/test";
import type { FieldMetadataRow } from "api-client";
import { SOURCES_FIXTURE } from "../../src/dev/fixtures";
import { BUILT_IN_TABLES } from "../../src/query/builtIns/tables";
import type { lemonadeGridResult } from "../../src/dev/gridFixture";
import type { AppStoreFacade } from "../../src/dev/seed";
import { valueEditor } from "./harness";

// The record-editor entry path and everything the form does, behaviorally:
// right-click a result row → a DOM context menu offering one "Edit {table}" per
// table whose primary key the row carries → the record editor opens as a
// sidebar inside the query page. What the panel and its parts look like is
// covered component-by-component in `record.spec.ts`, through the harness.
//
// The rows are canvas pixels, so the menu and the sidebar are the only parts a
// locator can see; the row underneath is addressed by coordinates (rows start at
// the canvas's top edge, ~40px tall).

/** The store the app exposes under `?expose=1`. */
interface AppWindow {
  __appStore: AppStoreFacade;
}

/** The user's own arrangement of the app's tables' fields, which the record
 * editor's mechanics are tested against here: each table's `id` shown, and
 * first, and the rest after it in the form's own order. The app's arrangement
 * (`builtIns/fields.ts`, which hides `id` and orders the rest) is set aside,
 * since the user has arranged the tables; what their embedded records show is
 * still the app's. */
const FIELD_ROWS: FieldMetadataRow[] = [
  "album",
  "artist",
  "file",
  "rating",
  "role",
  "tag",
  "track",
].map((tableName) => ({
  schemaName: "main",
  tableName,
  field: { columnName: "id" },
  visible: true,
  order: 0,
  display: null,
  sorting: null,
}));

async function mockRpc(page: Page) {
  // No change stream: the app goes on without live updates at once.
  await page.route("**/api/events", (route) => route.abort());
  await page.route("**/api/rpc", async (route) => {
    const body = route.request().postDataJSON() as {
      method: string;
      id: number;
    };
    const result =
      body.method === "source.list"
        ? SOURCES_FIXTURE
        : body.method === "preset.list"
          ? []
          : body.method === "metadata.field.list"
            ? FIELD_ROWS
            : null;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ jsonrpc: "2.0", result, id: body.id }),
    });
  });
  await page.route("**/api/query", (route) =>
    route.fulfill({ status: 200, contentType: "text/plain", body: "" }),
  );
}

/** The seeded grid, with rows carrying both a `track` and an `album` key, plus
 * the canned schema + record data the form is built and filled from (`?records=`
 * numbers rows from 1, and the fixture's ids match: row 0 is `track-1`). */
const SEEDED =
  "/?sidebar=closed&tabs=Lemonade&grid=lemonade&records=track,album&recordFixture=1&expose=1";

/** The same, with every record query held back — long enough to see the form
 * before its data lands. */
const slow = (ms: number) => `${SEEDED}&recordDelay=${ms}`;

async function openGrid(page: Page, url = SEEDED) {
  await mockRpc(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(url);
  await expect(page.locator("canvas[data-rows]")).toBeVisible();
}

/** Right-clicks a row of the results canvas (row 0 unless told otherwise). */
async function rightClickRow(page: Page, y = 20) {
  // Every open tab keeps its page; only the active one's canvas is visible.
  await page
    .locator("canvas:visible")
    .click({ button: "right", position: { x: 200, y } });
}

/** The record-editor sidebar (the explorer is an `<aside>` too — match on the
 * accessible name). */
const editorPanel = (page: Page) =>
  page.getByRole("complementary", { name: /^Edit / });

/** The embedded records within the form — the previews of other rows. Only
 * those under a multi-record field are selectable; the one a scalar linked
 * record field shows is not. */
const embeddedRecords = (editor: Locator) => editor.locator(".rc-embedded");
const selectableRecords = (editor: Locator) =>
  editor.locator("[data-selectable]");

/** One form item, by the id the model tracks it under: `r` is the record the
 * editor was opened on, `r:title` its `title` field's label. */
const formItem = (editor: Locator, itemId: string) =>
  editor.locator(`[data-item-id="${itemId}"]`);

const selection = (page: Page) =>
  page.evaluate(() => {
    const store = (window as unknown as AppWindow).__appStore;
    return [...store.rowSelection(store.state.activeTabId!)];
  });

/** A y inside the nth seeded row. The grid lays rows out from its content, so
 * this is measured (~36px each) rather than declared — near enough the middle of
 * each of the five rows to be safe. */
const rowY = (index: number) => index * 36 + 18;

/** Opens the editor on a grid row through the context menu. */
async function openEditor(page: Page, table = "track", row = 0) {
  await rightClickRow(page, rowY(row));
  await page.getByRole("menuitem", { name: `Edit ${table}` }).click();
  await expect(editorPanel(page)).toBeVisible();
}

test("a row's context menu offers one entry per table it identifies", async ({
  page,
}) => {
  await openGrid(page);
  await rightClickRow(page);

  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem")).toHaveText([
    "Play track",
    "Queue track",
    "Rate track…",
    "Add track to playlist…",
    "Show album tracks",
    "Find album cover art…",
    "Edit track",
    "Edit album",
    "Delete track…",
    "Delete album…",
    "Artists",
    "Select multiple",
  ]);
  // Right-clicking a row also selects it, so the menu's target is visible.
  expect(await selection(page)).toEqual([0]);
});

test("rows with no primary key offer only multi-select", async ({ page }) => {
  // Same grid, without the `records=` lineage stand-in: nothing to edit, but
  // the rows can still be selected (see multiSelect.spec.ts).
  await openGrid(page, "/?tabs=Lemonade&grid=lemonade&expose=1");
  await rightClickRow(page);
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
    "Select multiple",
  ]);
});

/** Lands the seeded rows again on the active tab, standing in for a run whose
 * lineage analysis is still under way (`lineage: false`: a new result set,
 * which takes the mapping away) and then for that analysis landing
 * (`lineage: true`: the same rows as a refresh, which keeps the selection, now
 * mapped as tracks carrying their albums). */
async function landRows(page: Page, lineage: boolean) {
  await page.evaluate((withLineage) => {
    const w = window as unknown as AppWindow & {
      __seededResult: typeof lemonadeGridResult;
    };
    const tabId = w.__appStore.state.activeTabId!;
    const ids = (table: string) =>
      Array.from({ length: 5 }, (_, r) => `${table}-${r + 1}`);
    const seeded = w.__seededResult({
      trackIds: ["t1", "t2", "t3", "t4", "t5"],
      recordKeys: { track: ids("track"), album: ids("album") },
    });
    if (withLineage) {
      w.__appStore.setResults(tabId, seeded.result, seeded.lineage, true);
    } else {
      w.__appStore.setResults(tabId, seeded.result);
    }
  }, lineage);
}

test("a menu raised before the lineage lands takes up its entries as it does", async ({
  page,
}) => {
  await openGrid(page);
  await landRows(page, false);
  await rightClickRow(page);
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveText(["Select multiple"]);

  // The menu stays open on row 0 as the analysis lands, and offers what row 0
  // turns out to be.
  await landRows(page, true);
  await expect(menu.getByRole("menuitem")).toHaveText([
    "Play track",
    "Queue track",
    "Rate track…",
    "Add track to playlist…",
    "Show album tracks",
    "Find album cover art…",
    "Edit track",
    "Edit album",
    "Delete track…",
    "Delete album…",
    "Artists",
    "Select multiple",
  ]);
  await menu.getByRole("menuitem", { name: "Edit track" }).click();
  await expect(editorPanel(page)).toContainText("track-1");
});

test("in multi-select mode, rows the lineage hasn't landed for raise no menu", async ({
  page,
}) => {
  await openGrid(page);
  await landRows(page, false);
  await rightClickRow(page);
  await page.getByRole("menuitem", { name: "Select multiple" }).click();
  await expect(page.getByTestId("multi-select-toolbar")).toBeVisible();

  // Nothing to offer yet, and "Select multiple" is already on: no menu at all
  // (the toolbar's actions button is disabled for the same reason)…
  await rightClickRow(page);
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Selection actions" }),
  ).toBeDisabled();

  // …until the analysis lands, when the same right-click finds the entries.
  await landRows(page, true);
  await rightClickRow(page);
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
    "Play track",
    "Queue track",
    "Rate track…",
    "Add track to playlist…",
    "Show album tracks",
    "Find album cover art…",
    "Edit track",
    "Edit album",
    "Delete track…",
    "Delete album…",
    "Artists",
  ]);
});

test("the row menu rates a track through its dialog", async ({ page }) => {
  await openGrid(page);
  // The DML the click sends, recorded on its way to `mockRpc`'s stand-in
  // answer (a later route handler runs first, and `fallback` hands over).
  const writes: unknown[] = [];
  // No change stream: the app goes on without live updates at once.
  await page.route("**/api/events", (route) => route.abort());
  await page.route("**/api/rpc", async (route) => {
    const body = route.request().postDataJSON() as {
      method: string;
      params: unknown;
    };
    if (body.method === "dml") writes.push(body.params);
    await route.fallback();
  });

  await rightClickRow(page);
  const menu = page.getByRole("menu");
  await menu.getByRole("menuitem", { name: "Rate track…" }).click();
  await expect(menu).toBeHidden();
  // One button per record of the `rating` table, lowest value first — the
  // fixture's ratings carry no symbol or description, so each reads as its
  // value alone.
  const dialog = page.getByRole("dialog", { name: "Rate" });
  const ratings = dialog.getByRole("group", { name: "Ratings" });
  await expect(ratings.getByRole("button")).toHaveText(["3.5", "4", "4.5"]);

  await ratings.getByRole("button", { name: "4.5", exact: true }).click();
  // Choosing a rating closes the dialog.
  await expect(dialog).toBeHidden();
  await expect
    .poll(() => writes)
    .toEqual([
      {
        operations: [
          {
            id: "rating1",
            operation: "update",
            table: "track",
            where: { id: "track-1" },
            values: { rating: "rating-45" },
          },
        ],
      },
    ]);
});

test("choosing an entry opens the record editor on that record", async ({
  page,
}) => {
  await openGrid(page);
  await rightClickRow(page, 60); // row 1
  await page.getByRole("menuitem", { name: "Edit album" }).click();

  const editor = editorPanel(page);
  await expect(editor).toBeVisible();
  await expect(editor.getByRole("heading")).toHaveText("Edit album");
  // The seeded key value for row 1 (`?records=` numbers rows from 1).
  await expect(editor).toContainText("album-2");
  // Choosing an entry dismisses the menu.
  await expect(page.getByRole("menu")).toBeHidden();
});

test("the editor sidebar narrows the results, not the tab bar", async ({
  page,
}) => {
  await openGrid(page);
  const canvasWidth = async () =>
    (await page.locator("canvas").boundingBox())!.width;
  const tabBarWidth = async () =>
    (await page.getByTestId("tab-bar").boundingBox())!.width;

  const before = await canvasWidth();
  const tabsBefore = await tabBarWidth();
  await rightClickRow(page);
  await page.getByRole("menuitem", { name: "Edit track" }).click();
  await expect(editorPanel(page)).toBeVisible();

  const width = await page.evaluate(() =>
    (window as unknown as AppWindow).__appStore.recordSidebarWidth(),
  );
  expect(await canvasWidth()).toBeCloseTo(before - width, 0);
  // The tab bar spans the app frame, outside the query page, and keeps its width.
  expect(await tabBarWidth()).toBe(tabsBefore);
});

test("the menu blocks the rows beneath it", async ({ page }) => {
  await openGrid(page);
  // A 400×30 strip of canvas covering a row well below the menu's anchor.
  const strip = () =>
    page.evaluate(() => {
      const canvas = document.querySelector("canvas")!;
      const dpr = window.devicePixelRatio || 1;
      const ctx = canvas.getContext("2d")!;
      const d = ctx.getImageData(0, 88 * dpr, 400 * dpr, 30 * dpr).data;
      let sum = 0;
      for (let i = 0; i < d.length; i++) sum = (sum * 31 + d[i]) >>> 0;
      return sum;
    });

  await rightClickRow(page); // selects row 0, opens the menu
  expect(await selection(page)).toEqual([0]);
  const blocked = await strip();

  // Hovering a row while the menu is up leaves it unpainted — no hover state.
  // (The row inside the strip, left of the menu, which opens rightward from
  // the right-click.)
  await page.mouse.move(100, 170);
  await page.waitForTimeout(50);
  expect(await strip()).toBe(blocked);

  // Clicking that row only dismisses the menu: the blocking layer swallows the
  // click, so the row underneath is never selected.
  await page.mouse.click(100, 170);
  await expect(page.getByRole("menu")).toBeHidden();
  expect(await selection(page)).toEqual([0]);

  // With the menu gone the same hover *does* repaint — so the check above was
  // watching something real. (Wheel scrolling is gated by the same freeze.)
  await page.mouse.move(0, 300);
  await page.mouse.move(100, 170);
  await expect.poll(strip).not.toBe(blocked);
});

test("Escape closes the menu; the X closes the editor", async ({ page }) => {
  await openGrid(page);
  await rightClickRow(page);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();

  await rightClickRow(page);
  await page.getByRole("menuitem", { name: "Edit track" }).click();
  const editor = editorPanel(page);
  await expect(editor).toBeVisible();
  await editor.getByRole("button", { name: "Close record editor" }).click();
  await expect(editor).toBeHidden();
});

test("a refresh leaves the sidebar open, even on a record the rows have lost", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);
  await expect(editor).toContainText("track-1");

  // Re-run the query and get rows that no longer carry a track key at all —
  // the record being edited is nowhere in the new results. The editor keeps it
  // loaded and usable; what it loses is only the backreference to a row (the
  // in-place patch after a save, and the ✱ marking unsaved changes).
  await page.evaluate(() => {
    const w = window as unknown as AppWindow & {
      __seededResult: () => { result: unknown };
    };
    const { result } = w.__seededResult();
    w.__appStore.setResults(
      w.__appStore.state.activeTabId!,
      result as Parameters<AppStoreFacade["setResults"]>[1],
      { records: [] },
      true,
    );
  });

  await expect(editor).toBeVisible();
  await expect(editor.getByRole("heading")).toHaveText("Edit track");
  await expect(editor).toContainText("track-1");
});

test("the sidebar is resizable, and its width persists", async ({ page }) => {
  await openGrid(page);
  await rightClickRow(page);
  await page.getByRole("menuitem", { name: "Edit track" }).click();
  const editor = editorPanel(page);
  await expect(editor).toBeVisible();
  const before = (await editor.boundingBox())!;

  // Drag the divider 120px to the left — the sidebar grows by that much.
  const divider = page.getByRole("separator", { name: "Resize record editor" });
  const grip = (await divider.boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 200);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 - 120, grip.y + 200, {
    steps: 8,
  });
  await page.mouse.up();
  await expect
    .poll(async () => (await editor.boundingBox())!.width)
    .toBeCloseTo(before.width + 120, 0);

  // The released width is what a reload restores (it lives in localStorage).
  const stored = await page.evaluate(() =>
    localStorage.getItem("recordSidebarWidth"),
  );
  expect(Number(stored)).toBeCloseTo(before.width + 120, 0);
  await page.reload();
  await expect(page.locator("canvas[data-rows]")).toBeVisible();
  expect(
    await page.evaluate(() =>
      (window as unknown as AppWindow).__appStore.recordSidebarWidth(),
    ),
  ).toBeCloseTo(before.width + 120, 0);
});

// ── The form ────────────────────────────────────────────────────────────────
//
// Structure from introspection, data from the seeded fixture (`?recordFixture`),
// and everything below the top level fetched only once it's opened.

test("the form shows its field labels — and the id — before any data lands", async ({
  page,
}) => {
  await openGrid(page, slow(5000));
  await openEditor(page);
  const editor = editorPanel(page);

  // Every field of `track` is there: its own columns, then the tables that
  // reference it, alphabetically.
  await expect(editor.getByText("title", { exact: true })).toBeVisible();
  await expect(editor.getByText("credits", { exact: true })).toBeVisible();
  await expect(editor.getByText("plays", { exact: true })).toBeVisible();
  // The key came with the row, so it renders; nothing else has arrived.
  await expect(editor.getByText("track-1")).toBeVisible();
  await expect(editor.getByText("Pray You Catch Me")).toBeHidden();
  // No pencils either — an unloaded field isn't known to be empty.
  await expect(editor.getByRole("button", { name: "Edit title" })).toBeHidden();
  // Nor anything to expand: the counts that say whether there's anything in
  // there haven't arrived.
  await expect(
    editor.getByRole("button", { name: "Expand credits" }),
  ).toBeHidden();
});

test("the form loads the record's values and its related-record counts", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);

  await expect(
    editor.getByText("Pray You Catch Me", { exact: true }),
  ).toBeVisible();
  // The `file` link shows the record it points at, not the id it holds.
  await expect(embeddedRecords(editor).first()).toContainText(
    "Pray You Catch Me.flac",
  );
  await expect(editor.getByText("file-1")).toBeHidden();
  // `credit` and `play` show how many records reference this track.
  await expect(
    editor.getByRole("button", { name: "Expand credits" }),
  ).toBeVisible();
});

test("selecting another row rebuilds the form on that record", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);
  const title = (text: string) => editor.getByText(text, { exact: true });
  await expect(title("Pray You Catch Me")).toBeVisible();

  // The sidebar follows the selection, and the form follows the sidebar. Track
  // 3's title is the fixture's long one, matched by a fragment of its one-line
  // form rather than in full.
  await page.locator("canvas").click({ position: { x: 200, y: rowY(2) } });
  await expect(editor.getByText(/Live at the Superdome/)).toBeVisible();
  await expect(title("Pray You Catch Me")).toBeHidden();
});

test("switching tabs and back leaves the form exactly as it was", async ({
  page,
}) => {
  // Every record query is held back, so a form rebuilt on the way back would
  // spend this long showing its labels alone — and its expansion would be gone.
  const delay = 2000;
  await openGrid(
    page,
    `/?tabs=Lemonade,Deep%20Cuts&grid=lemonade&records=track,album&recordFixture=1&recordDelay=${delay}&expose=1`,
  );
  await openEditor(page, "track", 2); // track-3: two credits
  const editor = editorPanel(page);
  await editor
    .getByRole("button", { name: "Expand credits" })
    .click({ timeout: delay * 3 });
  await editor
    .getByRole("button", { name: /^Expand Jack White/ })
    .click({ timeout: delay * 3 });
  await expect(editor.getByText("role", { exact: true })).toBeVisible({
    timeout: delay * 3,
  });

  const tabHandle = (name: string) =>
    page.locator("[data-tab-id]").filter({ hasText: name });
  await tabHandle("Deep Cuts").click({ position: { x: 24, y: 12 } });
  await expect(editor).toBeHidden();
  await tabHandle("Lemonade").click({ position: { x: 24, y: 12 } });

  // Well inside the delay: nothing was fetched again, nothing was closed.
  const quick = { timeout: delay / 4 };
  await expect(editor.getByText(/Live at the Superdome/)).toBeVisible(quick);
  await expect(selectableRecords(editor)).toHaveCount(2, quick);
  await expect(editor.getByText("role", { exact: true })).toBeVisible(quick);
  await expect(
    editor.getByRole("button", { name: /^Collapse Jack White/ }),
  ).toBeVisible(quick);
});

// ── Several records at once ─────────────────────────────────────────────────
//
// Widening the result-row selection puts the editor on every record it covers.
// It's the same form: what the records agree on is editable as ever and the edit
// lands on all of them, what they disagree on reads "(varied)", and the records
// under a multi-record field collapse into the rows that say the same thing
// about each of them — one row, edited or deleted across every record it stands
// for.

/** Widens the row selection to rows 0…`through`, the sidebar following it. */
async function extendSelectionTo(page: Page, through: number) {
  await page
    .locator("canvas")
    .click({ position: { x: 200, y: rowY(through) }, modifiers: ["Shift"] });
}

test("widening the selection puts the editor on every record it covers", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page); // track-1
  const editor = editorPanel(page);
  await expect(
    editor.getByText("Pray You Catch Me", { exact: true }),
  ).toBeVisible();

  await extendSelectionTo(page, 1); // track-1 and track-2
  await expect(editor.getByRole("heading")).toHaveText("Edit 2 tracks");

  // The titles differ, so there is no title to show — how many they hold
  // between them stands in for it, and double-clicking the label opens those
  // rather than an editor there is no value to start.
  await expect(editor.getByText("Pray You Catch Me")).toBeHidden();
  await expect(formItem(editor, "r:title")).toBeVisible();
  await expect(editor.getByText("2 distinct values").first()).toBeVisible();
  await formItem(editor, "r:title").dblclick();
  await expect(valueEditor(editor)).toBeHidden();
  await expect(editor.getByText("Pray You Catch Me")).toBeVisible();

  // A multi-record field keeps every way into it: its records group into rows
  // the form edits across both tracks at once.
  await expect(
    editor.getByRole("button", { name: "Add credit" }),
  ).toBeVisible();
  await expect(
    editor.getByRole("button", { name: "Open credits in new tab" }),
  ).toBeVisible();
  await expect(
    editor.getByRole("button", { name: "Expand credits" }),
  ).toBeVisible();

  // Narrowing the selection back to one row is the single-record form again.
  await page.locator("canvas").click({ position: { x: 200, y: rowY(1) } });
  await expect(editor.getByRole("heading")).toHaveText("Edit track");
  await expect(editor.getByText("Hold Up", { exact: true })).toBeVisible();
});

test("editing a field the records share writes every one of them", async ({
  page,
}) => {
  await openGrid(page);
  const calls = await mockDml(page);
  await openEditor(page);
  const editor = editorPanel(page);
  await extendSelectionTo(page, 1);

  // Both tracks are on disc 1, so that field has a value to edit — and the
  // edit is made to both of them.
  await editor.getByText("1", { exact: true }).first().click();
  await valueEditor(editor).fill("2");
  await page.keyboard.press("Escape");
  await expect(star(editor, "disc_number")).toBeVisible();

  await saveButton(editor).click();
  await expect(saveButton(editor)).toBeHidden();
  expect(calls[0]).toEqual([
    {
      operation: "update",
      id: "op1",
      table: "track",
      where: { id: "track-1" },
      values: { disc_number: "2" },
    },
    {
      operation: "update",
      id: "op2",
      table: "track",
      where: { id: "track-2" },
      values: { disc_number: "2" },
    },
  ]);
});

// ── The values they disagree on ─────────────────────────────────────────────
//
// A scalar field the records disagree on has no one value to edit, so it
// expands into the values they *do* hold — each with how many records hold it,
// and a button that gives it to the rest of them. Taking one is what turns such
// a field back into an ordinary one: editable from there, and saved to every
// record the form is on.

test("a field the records disagree on expands into the values they hold", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page, "track", 1); // track-2
  const editor = editorPanel(page);
  await extendSelectionTo(page, 4); // tracks 2…5

  // All four are on disc 1, so that field is one value as ever; their titles
  // are four, and their ratings are two records rather than two numbers.
  await expect(editor.getByText("1", { exact: true }).first()).toBeVisible();
  await expect(editor.getByText("4 distinct values").first()).toBeVisible();

  await editor.getByRole("button", { name: "Expand title" }).click();
  await expect(editor.getByText("Hold Up", { exact: true })).toBeVisible();
  await expect(editor.getByText(/Live at the Superdome/)).toBeVisible();

  // A link's values are the records they point at: previewed, counted, and
  // openable into their own forms. Three of the four are rated 4.
  await editor.getByRole("button", { name: "Expand rating" }).click();
  await expect(embeddedRecords(editor)).toHaveCount(2);
  await expect(editor.getByLabel("3 records", { exact: true })).toBeVisible();
  await editor.getByRole("button", { name: "Expand 4", exact: true }).click();
  await expect(formItem(editor, "r>rating=rating-4:value")).toBeVisible();
});

test("taking one of those values edits it, and saves it to every record", async ({
  page,
}) => {
  await openGrid(page);
  const calls = await mockDml(page);
  await openEditor(page, "track", 1); // track-2
  const editor = editorPanel(page);
  await extendSelectionTo(page, 2); // tracks 2 and 3

  await editor.getByRole("button", { name: "Expand title" }).click();
  // The counts being equal, the values sort between themselves: track 3's long
  // title comes before track 2's "Hold Up".
  await editor
    .getByRole("button", { name: "Use this value for all records" })
    .first()
    .click();
  // The field is an ordinary one now: one value, in an open editor — which is
  // where the taken value can be adjusted rather than only accepted.
  const input = valueEditor(editor);
  await expect(input).toHaveValue(/Live at the Superdome/);
  await input.fill("Both of them");
  await page.keyboard.press("Escape");
  await expect(star(editor, "title")).toBeVisible();

  await saveButton(editor).click();
  await expect(saveButton(editor)).toBeHidden();
  expect(calls[0]).toEqual([
    {
      operation: "update",
      id: "op1",
      table: "track",
      where: { id: "track-2" },
      values: { title: "Both of them" },
    },
    {
      operation: "update",
      id: "op2",
      table: "track",
      where: { id: "track-3" },
      values: { title: "Both of them" },
    },
  ]);
});

test("taking a linked record points every record at it", async ({ page }) => {
  await openGrid(page);
  const calls = await mockDml(page);
  await openEditor(page, "track", 1); // track-2
  const editor = editorPanel(page);
  await extendSelectionTo(page, 4); // tracks 2…5, rated 4, 4, 4 and 4.5

  await editor.getByRole("button", { name: "Expand rating" }).click();
  await expect(embeddedRecords(editor)).toHaveCount(2);
  // The commonest value comes first, so taking it leaves the field pointing at
  // the record three of the four already held — the one embedded record a field
  // they agree on shows, with the preview the list had already loaded.
  await editor
    .getByRole("button", { name: "Use this value for all records" })
    .first()
    .click();
  await expect(embeddedRecords(editor)).toHaveCount(1);
  await expect(embeddedRecords(editor)).toHaveText("4");

  await saveButton(editor).click();
  await expect(saveButton(editor)).toBeHidden();
  // The one track that disagreed is the only one with anything to write.
  expect(calls[0]).toEqual([
    {
      operation: "update",
      id: "op1",
      table: "track",
      where: { id: "track-5" },
      values: { rating: "rating-4" },
    },
  ]);
});

test("a value the records disagree on expands, and edits the records holding it", async ({
  page,
}) => {
  await openGrid(page);
  const calls = await mockDml(page);
  await openEditor(page, "track", 1); // track-2
  const editor = editorPanel(page);
  await extendSelectionTo(page, 4); // tracks 2…5, four titles

  await editor.getByRole("button", { name: "Expand title" }).click();
  // Track 3's long title is cut off on its line, so it expands — below its
  // row, the whole of it, as the field itself would on that one record.
  await editor
    .getByRole("button", { name: /^Expand Don't Hurt Yourself — Live/ })
    .click();
  await expect(editor.getByText(/nobody had rehearsed/)).toBeVisible();
  await expect(
    editor.getByRole("button", { name: /^Collapse Don't Hurt Yourself/ }),
  ).toBeVisible();

  // Clicking a value edits it where it stands.
  await editor.getByText("Hold Up", { exact: true }).click();
  const input = valueEditor(editor);
  await expect(input).toHaveValue("Hold Up");
  await input.fill("Hold On");
  await page.keyboard.press("Escape");
  await expect(input).toBeHidden();
  await expect(editor.getByText("Hold On", { exact: true })).toBeVisible();
  await expect(star(editor, "title")).toBeVisible();

  await saveButton(editor).click();
  await expect(saveButton(editor)).toBeHidden();
  // Only the track that held it is written.
  expect(calls[0]).toEqual([
    {
      operation: "update",
      id: "op1",
      table: "track",
      where: { id: "track-2" },
      values: { title: "Hold On" },
    },
  ]);
});

test("picking a record for one linked value re-points the records holding it", async ({
  page,
}) => {
  await openGrid(page);
  const calls = await mockDml(page);
  await openEditor(page, "track", 1); // track-2
  const editor = editorPanel(page);
  await extendSelectionTo(page, 4); // tracks 2…5, rated 4, 4, 4 and 4.5

  await editor.getByRole("button", { name: "Expand rating" }).click();
  await expect(embeddedRecords(editor)).toHaveCount(2);
  await editor
    .getByRole("button", { name: "Pick another record for 1 record" })
    .click();
  await expect(picker(page).getByRole("heading")).toHaveText("Pick rating");
  // A record created here would be pointed at by every track, so the picker
  // offers none.
  await expect(
    picker(page).getByRole("button", { name: "New record" }),
  ).toBeHidden();
  await searchPicker(page, "value:3.5", { querydown: true });
  await expect(pickerCanvas(page)).toHaveAttribute("data-rows", "1");
  await pickerCanvas(page).click({ position: { x: 100, y: 15 } });
  await expect(picker(page)).toBeHidden();

  // Still two values: the three tracks rated 4, and the one now rated 3.5.
  await expect(embeddedRecords(editor)).toHaveCount(2);
  await expect(embeddedRecords(editor).nth(1)).toHaveText("3.5");

  await saveButton(editor).click();
  await expect(saveButton(editor)).toBeHidden();
  expect(calls[0]).toEqual([
    {
      operation: "update",
      id: "op1",
      table: "track",
      where: { id: "track-5" },
      values: { rating: "rating-35" },
    },
  ]);
});

test("a multi-record field groups the records that say the same thing", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page, "track", 2); // track-3
  const editor = editorPanel(page);
  await extendSelectionTo(page, 4); // tracks 3, 4 and 5
  await expect(editor.getByRole("heading")).toHaveText("Edit 3 tracks");

  await editor.getByRole("button", { name: "Expand credits" }).click();
  // Tracks 3 and 5 are both credited to Beyoncé at order 1, and track 4 has no
  // credits at all: four records, three rows.
  const credits = selectableRecords(editor);
  await expect(credits).toHaveCount(3);
  await expect(credits.first()).toContainText("Beyoncé");
  // Each row says how many records it stands for, the ones standing for a
  // single record included.
  await expect(editor.getByLabel("2 records", { exact: true })).toBeVisible();
  await expect(editor.getByLabel("1 record", { exact: true })).toHaveCount(2);
});

test("editing inside a grouped row writes every record it stands for", async ({
  page,
}) => {
  await openGrid(page);
  const calls = await mockDml(page);
  await openEditor(page, "track", 2);
  const editor = editorPanel(page);
  await extendSelectionTo(page, 4);

  await editor.getByRole("button", { name: "Expand credits" }).click();
  // A credit opens onto its artist, so the row's own fields are edited at the
  // top of the editor: the `order` both of its credits hold, edited once for
  // the row that stands for them. Enter on a focused label is the field's "do
  // the thing" key.
  await selectableRecords(editor).first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await expect(editor.getByRole("heading")).toHaveText("Edit 2 credits");
  await formItem(editor, "r:order").click();
  await page.keyboard.press("Enter");
  await valueEditor(editor).fill("9");
  await page.keyboard.press("Escape");
  await expect(star(editor, "order")).toBeVisible();

  await saveButton(editor).click();
  await expect(saveButton(editor)).toBeHidden();
  expect(calls[0]).toEqual([
    {
      operation: "update",
      id: "op1",
      table: "credit",
      where: { track: "track-3", artist: "artist-1" },
      values: { order: "9" },
    },
    {
      operation: "update",
      id: "op2",
      table: "credit",
      where: { track: "track-5", artist: "artist-1" },
      values: { order: "9" },
    },
  ]);
});

test("deleting a grouped row deletes every record it stands for", async ({
  page,
}) => {
  await openGrid(page);
  const calls = await mockDml(page);
  await openEditor(page, "track", 2);
  const editor = editorPanel(page);
  await extendSelectionTo(page, 4);

  await editor.getByRole("button", { name: "Expand credits" }).click();
  await expect(selectableRecords(editor)).toHaveCount(3);
  await editor.getByRole("button", { name: "Delete Beyoncé" }).click();
  await expect(selectableRecords(editor)).toHaveCount(2);

  await saveButton(editor).click();
  await expect(saveButton(editor)).toBeHidden();
  // Both of the records the one row stood for, in the one request.
  expect(calls[0]).toEqual([
    {
      operation: "delete",
      id: "op1",
      table: "credit",
      where: { track: "track-3", artist: "artist-1" },
    },
    {
      operation: "delete",
      id: "op2",
      table: "credit",
      where: { track: "track-5", artist: "artist-1" },
    },
  ]);
});

test("the + on a multi-record field files one record under each record", async ({
  page,
}) => {
  await openGrid(page);
  const calls = await mockDml(page);
  await openEditor(page, "track", 2);
  const editor = editorPanel(page);
  await extendSelectionTo(page, 4);

  await editor.getByRole("button", { name: "Add credit" }).click();
  // One row, at the end of the credits (which are kept in order), standing for
  // a credit on each of the three tracks — and its artist to pick first.
  await expect(selectableRecords(editor).last()).toHaveText("New");
  await expect(editor.getByLabel("3 records", { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog").getByRole("textbox")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeHidden();

  await saveButton(editor).click();
  await expect(saveButton(editor)).toBeHidden();
  // A record can only be filed under one parent, so the row is three inserts —
  // each carrying the track it belongs to, and the next place in its order.
  expect(calls[0]).toEqual([
    {
      operation: "insert",
      id: "op1",
      table: "credit",
      values: { artist: "artist-1", order: "3", track: "track-3" },
    },
    {
      operation: "insert",
      id: "op2",
      table: "credit",
      values: { artist: "artist-1", order: "3", track: "track-4" },
    },
    {
      operation: "insert",
      id: "op3",
      table: "credit",
      values: { artist: "artist-1", order: "3", track: "track-5" },
    },
  ]);
});

test("a NULL field offers a pencil, which activates an empty input", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page, "track", 4); // track-5 has no track number
  const editor = editorPanel(page);

  const pencil = editor.getByRole("button", { name: "Edit track_number" });
  await expect(pencil).toBeVisible();
  await pencil.click();
  const input = valueEditor(editor);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");
});

test("clicking a value edits it; clicking away puts it back into view mode", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);

  await editor.getByText("Pray You Catch Me", { exact: true }).click();
  const input = valueEditor(editor);
  await expect(input).toBeFocused();
  await input.fill("Pray You Catch Me (Live)");
  // Clicking outside the box leaves edit mode, keeping what was typed.
  await editor.getByRole("heading").click();
  await expect(valueEditor(editor)).toBeHidden();
  await expect(editor.getByText("Pray You Catch Me (Live)")).toBeVisible();
});

test("a selection dragged out while clicking into a value survives", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);

  const box = editor.getByRole("textbox", { name: "title", exact: true });
  await expect(box).toHaveValue("Pray You Catch Me");
  await expect(valueEditor(editor)).toBeHidden();
  const bounds = (await box.boundingBox())!;
  const y = bounds.y + bounds.height / 2;
  // A marker on the element, to tell it's still the same one afterwards.
  await box.evaluate((el) => el.setAttribute("data-same", ""));
  await page.mouse.move(bounds.x + 40, y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 90, y, { steps: 5 });
  await page.mouse.up();

  await expect(box).toBeFocused();
  await expect(box).toHaveAttribute("data-same", "");
  await expect(valueEditor(editor)).toHaveCount(1);
  const [start, end] = await box.evaluate((el: HTMLTextAreaElement) => [
    el.selectionStart,
    el.selectionEnd,
  ]);
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);

  // And it's a live selection: typing replaces it.
  await page.keyboard.type("X");
  const typed = "Pray You Catch Me";
  await expect(box).toHaveValue(typed.slice(0, start) + "X" + typed.slice(end));
});

test("Tab moves between labels, passing over the values between them", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);
  await expect(
    editor.getByRole("textbox", { name: "title", exact: true }),
  ).toHaveValue("Pray You Catch Me");

  await formItem(editor, "r:title").click();
  await page.keyboard.press("Tab");
  await expect(formItem(editor, "r:title")).not.toBeFocused();
  const focused = page.locator(":focus");
  await expect(focused).toHaveAttribute("data-form-item", "");
  await expect(valueEditor(editor)).toBeHidden();

  // Enter is what goes into a value, with the caret at its end.
  await formItem(editor, "r:title").focus();
  await page.keyboard.press("Enter");
  const box = valueEditor(editor);
  await expect(box).toBeFocused();
  const length = "Pray You Catch Me".length;
  expect(
    await box.evaluate((el: HTMLTextAreaElement) => [
      el.selectionStart,
      el.selectionEnd,
    ]),
  ).toEqual([length, length]);
});

test("Focus results, run from the palette, hands the arrow keys back to the rows", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);
  await formItem(editor, "r:title").click();
  await expect(formItem(editor, "r:title")).toBeFocused();
  const before = await selection(page);

  await page.keyboard.press("Control+Shift+P");
  await page.keyboard.type("focus results");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("command-palette")).toBeHidden();

  // The palette closing doesn't hand focus back to the label it came from.
  await expect(formItem(editor, "r:title")).not.toBeFocused();
  expect(
    await page.evaluate(() => document.activeElement === document.body),
  ).toBe(true);
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => selection(page)).toEqual([before[0] + 1]);
});

test("right-clicking a value raises the field's menu without editing it", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);

  const box = editor.getByRole("textbox", { name: "title", exact: true });
  await expect(box).toHaveValue("Pray You Catch Me");
  await box.click({ button: "right" });
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(valueEditor(editor)).toBeHidden();
});

test("a value holding line breaks reads as one line, and edits as several", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);

  const box = editor.getByRole("textbox", { name: "title", exact: true });
  await expect(box).toHaveValue("Pray You Catch Me");
  await box.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("second line");
  await page.keyboard.press("Escape");
  await expect(box).toHaveValue("Pray You Catch Me second line");
  const height = (await box.boundingBox())!.height;
  expect(height).toBe(26);

  await box.click();
  await expect(box).toHaveValue("Pray You Catch Me\nsecond line");
  expect((await box.boundingBox())!.height).toBe(46);
});

test("a text field too long for its line expands below its label", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);

  // Track 1's title fits on its line, so it has nothing to expand.
  await expect(
    editor.getByRole("button", { name: "Expand title" }),
  ).toBeHidden();

  // Track 3's — the long one — does.
  await openEditor(page, "track", 2);
  await editor.getByRole("button", { name: "Expand title" }).click();
  // Expanded, the value keeps its linebreaks instead of being flattened to one
  // ellipsized line.
  await expect(
    editor.getByText(/reprise of "Ring the Alarm" nobody had rehearsed/),
  ).toBeVisible();
});

test("expanding a multi-record field lists its records, each expandable in turn", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page, "track", 2); // track-3: two credits
  const editor = editorPanel(page);

  await editor.getByRole("button", { name: "Expand credits" }).click();
  // Each credit is previewed by the columns that identify it at a glance, both
  // a hop away through a link: its artist's name, and — since migration 0003
  // made `role` a link to a table of unique names — its role. They're ordered by
  // `order`, which the same generation picked up.
  const credits = selectableRecords(editor);
  await expect(credits).toHaveCount(2);
  await expect(credits.first()).toHaveText("Beyoncé");
  await expect(credits.nth(1)).toContainText("Jack White");
  await expect(credits.nth(1)).toContainText("Featured");

  // Expanding one loads that record's own form — a credit has a `role` of its
  // own, so it isn't a join table's shortcut to the artist — without the
  // `track` field it was reached through, or the `order` the form keeps for it.
  // "Featured" is on screen twice by then — in the preview above and in the
  // form below — so this asks for the form's own copy.
  await editor.getByRole("button", { name: /^Expand Jack White/ }).click();
  await expect(editor.getByText("role", { exact: true })).toBeVisible();
  await expect(editor.getByText("artist", { exact: true })).toBeVisible();
  await expect(editor.getByText("Featured").last()).toBeVisible();
  await expect(editor.getByText("track", { exact: true })).toBeHidden();
  await expect(editor.getByText("order", { exact: true })).toBeHidden();
});

test("expanding a scalar linked record field loads that record's form", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);

  await editor.getByRole("button", { name: "Expand file" }).click();
  await expect(editor.getByText("path", { exact: true })).toBeVisible();
  // Both the embedded record above and the `path` field within the sub-form now
  // show the file's path.
  await expect(editor.getByText(/Pray You Catch Me\.flac/)).toHaveCount(2);
  // The linked record's own referencing fields are there too — the tree recurses
  // as far as the data goes.
  await expect(
    editor.getByRole("button", { name: "Collapse file" }),
  ).toBeVisible();
});

test("a multi-record field skeletons its records while they load", async ({
  page,
}) => {
  await openGrid(page, slow(500));
  await openEditor(page);
  const editor = editorPanel(page);

  // The count arrived with the top-level load, so the list has its shape — two
  // empty embedded records — before any of the records themselves are here.
  await editor.getByRole("button", { name: "Expand plays" }).click();
  await expect(editor.getByTestId("record-placeholder")).toHaveCount(2);
  await expect(editor.getByTestId("record-placeholder")).toHaveCount(0);
});

// ── Embedded records, focus and selection ───────────────────────────────────

test("a scalar linked record field previews the record it points at", async ({
  page,
}) => {
  await openGrid(page, slow(700));
  await openEditor(page);
  const editor = editorPanel(page);

  // The preview is a second request, made once the top-level load hands over the
  // id: the widget is there, empty, before its content is.
  const preview = embeddedRecords(editor).first();
  await expect(preview).toBeVisible();
  await expect(preview).toHaveText("");
  await expect(preview).toContainText("Pray You Catch Me.flac");
  // It isn't a selectable item — the field's label is what the user selects.
  await expect(preview).not.toHaveAttribute("data-selectable", "");
});

test("embedded records select like result rows, with Shift and Ctrl", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page, "track", 4); // track-5: two credits
  const editor = editorPanel(page);
  await editor.getByRole("button", { name: "Expand credits" }).click();
  const credits = selectableRecords(editor);
  await expect(credits).toHaveCount(2);
  const selected = () =>
    editor.locator('[data-selectable][data-selected="true"]');

  await credits.first().click();
  await expect(selected()).toHaveCount(1);
  // A selected record is a focused one.
  await expect(credits.first()).toBeFocused();

  await credits.nth(1).click({ modifiers: ["Shift"] });
  await expect(selected()).toHaveCount(2);

  await credits.first().click({ modifiers: ["ControlOrMeta"] });
  await expect(selected()).toHaveCount(1);
  await expect(credits.nth(1)).toHaveAttribute("data-selected", "true");

  // Clicking anything that isn't a selectable record ends the selection.
  await editor.getByRole("heading").click();
  await expect(selected()).toHaveCount(0);
});

test("the arrow keys move between form items and open them", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page, "track", 2); // track-3: two credits
  const editor = editorPanel(page);

  // Clicking a field label selects it; Down walks to the next field's label.
  await formItem(editor, "r:title").click();
  await expect(formItem(editor, "r:title")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(formItem(editor, "r:album")).toBeFocused();

  // Right opens the focused field, Down then recurses into what it opened, and
  // Left closes it again.
  await formItem(editor, "r:#credit").click();
  await page.keyboard.press("ArrowRight");
  await expect(selectableRecords(editor)).toHaveCount(2);
  await page.keyboard.press("ArrowDown");
  await expect(selectableRecords(editor).first()).toBeFocused();
  // Arrowing onto an embedded record selects it, as clicking it would.
  await expect(selectableRecords(editor).first()).toHaveAttribute(
    "data-selected",
    "true",
  );

  await formItem(editor, "r:#credit").click();
  await page.keyboard.press("ArrowLeft");
  await expect(selectableRecords(editor)).toHaveCount(0);
});

test("Enter activates the focused label: edit, pick, or add, by field kind", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page, "track", 4); // track-5 has no album
  const editor = editorPanel(page);

  // A primitive field: its input, focused.
  await formItem(editor, "r:title").click();
  await page.keyboard.press("Enter");
  await expect(valueEditor(editor)).toBeFocused();
  await page.keyboard.press("Escape");

  // A scalar linked record field: the picker.
  await formItem(editor, "r:album").click();
  await page.keyboard.press("Enter");
  await expect(picker(page)).toBeVisible();
  await page.keyboard.press("Escape");

  // A multi-record field: a fresh child record, open and ready to type into —
  // unlike double-click, which only expands the field.
  await formItem(editor, "r:#play").click();
  await page.keyboard.press("Enter");
  await expect(selectableRecords(editor).first()).toHaveText("New");
  await expect(valueEditor(editor)).toBeFocused();
});

test("the X on a scalar linked record field's embedded record clears it", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page); // track-1 is already filed under album-1
  const editor = editorPanel(page);
  // Its three link fields: `album`, `file` and — since migration 0003 — `rating`.
  await expect(embeddedRecords(editor)).toHaveCount(3);

  await editor.getByRole("button", { name: "Clear album" }).click();
  await expect(embeddedRecords(editor)).toHaveCount(2);
  await expect(
    editor.getByRole("button", { name: "Edit album" }),
  ).toBeVisible();
  await expect(star(editor, "album")).toBeVisible();
});

test("the X on an embedded record within a multi-record field deletes it", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page, "track", 2); // track-3: two credits
  const editor = editorPanel(page);
  await editor.getByRole("button", { name: "Expand credits" }).click();
  const credits = selectableRecords(editor);
  await expect(credits).toHaveCount(2);

  await editor.getByRole("button", { name: "Delete Beyoncé" }).click();
  await expect(credits).toHaveCount(1);
  await expect(credits.first()).toContainText("Jack White");
});

test("Delete clears the focused field, and drops a selected record", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page, "track", 2); // track-3: two credits
  const editor = editorPanel(page);

  // A primitive field goes to NULL — in the form only, until it's saved — which
  // is what the pencil is offering to fill back in.
  await formItem(editor, "r:title").click();
  await page.keyboard.press("Delete");
  await expect(editor.getByText(/Live at the Superdome/)).toBeHidden();
  await expect(
    editor.getByRole("button", { name: "Edit title" }),
  ).toBeVisible();

  // A selected record within a multi-record field goes away, and the field's
  // count follows it down.
  await editor.getByRole("button", { name: "Expand credits" }).click();
  await selectableRecords(editor).first().click();
  await page.keyboard.press("Delete");
  await expect(selectableRecords(editor)).toHaveCount(1);
  await expect(selectableRecords(editor).first()).toContainText("Jack White");
});

test("Ctrl+Click on a toggle opens every field beside it", async ({ page }) => {
  await openGrid(page);
  await openEditor(page, "track", 2);
  const editor = editorPanel(page);

  await editor
    .getByRole("button", { name: "Expand credits" })
    .click({ modifiers: ["ControlOrMeta"] });
  // `credit` and its siblings `file`, `play` and `track_tag` all opened at
  // once.
  await expect(
    editor.getByRole("button", { name: "Collapse plays" }),
  ).toBeVisible();
  await expect(
    editor.getByRole("button", { name: "Collapse file" }),
  ).toBeVisible();
});

test("Escape and Tab leave an activated field for a label", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);

  await editor.getByText("Pray You Catch Me", { exact: true }).click();
  await valueEditor(editor).fill("Renamed");
  await page.keyboard.press("Escape");
  // The edit is kept in the form, and focus lands back on the field's label.
  await expect(valueEditor(editor)).toBeHidden();
  await expect(editor.getByText("Renamed", { exact: true })).toBeVisible();
  await expect(formItem(editor, "r:title")).toBeFocused();

  // Tab out of an edit and focus moves on to the next item's label instead.
  await editor.getByText("Renamed", { exact: true }).click();
  await page.keyboard.press("Tab");
  await expect(formItem(editor, "r:album")).toBeFocused();
});

// ── Form modification ───────────────────────────────────────────────────────
//
// Every change here is ephemeral: it lives in the form (and, once the form is
// closed, in the tab) until the user saves.

/** The red ✱ marking one field — or one embedded record — as modified. */
const star = (editor: Locator, label: string) =>
  editor.locator(`[aria-label="${label} modified"]`);

test("typing into a field marks it modified as it's typed", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);

  await expect(star(editor, "title")).toBeHidden();
  await editor.getByText("Pray You Catch Me", { exact: true }).click();
  await page.keyboard.type(" (Live)");
  // The star is there before the edit is committed — the form takes each
  // keystroke as it happens.
  await expect(star(editor, "title")).toBeVisible();
  await expect(valueEditor(editor)).toBeFocused();

  // Typing it back to what it was is no longer a modification.
  for (let i = 0; i < " (Live)".length; i++)
    await page.keyboard.press("Backspace");
  await expect(star(editor, "title")).toBeHidden();
});

test("a change deep in the tree stars the collapsed field above it", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page, "track", 2); // track-3: two credits
  const editor = editorPanel(page);

  await editor.getByRole("button", { name: "Expand credits" }).click();
  await editor.getByRole("button", { name: /^Expand Jack White/ }).click();
  // The primitive edited deep in the tree is the name of the credit's artist.
  // Enter on a focused label is the field's "do the thing" key.
  await editor
    .getByRole("button", { name: "Expand artist", exact: true })
    .click();
  await formItem(editor, "r##credit[1]>artist:name").click();
  await page.keyboard.press("Enter");
  await valueEditor(editor).fill("42");
  await page.keyboard.press("Escape");

  // The edited record wears a star, and so does the field holding it.
  await expect(star(editor, "name")).toBeVisible();
  await expect(star(editor, "credits")).toBeVisible();

  // Collapsing hides the field it was made in, not the fact that it was made —
  // and the change itself survives being closed and opened again.
  await editor.getByRole("button", { name: "Collapse credits" }).click();
  await expect(star(editor, "credits")).toBeVisible();
  await expect(editor.getByText("42", { exact: true })).toBeHidden();
  // Reopening finds everything as it was left — the record still expanded, the
  // edit still in it.
  await editor.getByRole("button", { name: "Expand credits" }).click();
  await expect(editor.getByText("42", { exact: true })).toBeVisible();
});

test("unsaved changes stay with the record when another is edited", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);

  await editor.getByText("Pray You Catch Me", { exact: true }).click();
  await valueEditor(editor).fill("Renamed");
  await page.keyboard.press("Escape");

  // Off to another record, and back: the form picks up where it was left.
  await page.locator("canvas").click({ position: { x: 200, y: rowY(2) } });
  await expect(editor.getByText(/Live at the Superdome/)).toBeVisible();
  await page.locator("canvas").click({ position: { x: 200, y: rowY(0) } });
  await expect(editor.getByText("Renamed", { exact: true })).toBeVisible();
  await expect(star(editor, "title")).toBeVisible();
});

test("a record with unsaved changes is marked in the results", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);

  // The left margin of row 0, where the ✱ is painted — no cell text reaches it.
  const gutter = () =>
    page.evaluate(() => {
      const canvas = document.querySelector("canvas")!;
      const dpr = window.devicePixelRatio || 1;
      const ctx = canvas.getContext("2d")!;
      const d = ctx.getImageData(0, 4 * dpr, 8 * dpr, 28 * dpr).data;
      let sum = 0;
      for (let i = 0; i < d.length; i++) sum = (sum * 31 + d[i]) >>> 0;
      return sum;
    });
  const clean = await gutter();

  await editor.getByText("Pray You Catch Me", { exact: true }).click();
  await valueEditor(editor).fill("Renamed");
  await page.keyboard.press("Escape");
  await expect.poll(gutter).not.toBe(clean);
});

test("the + button scaffolds a new record, open and ready to type into", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page, "track", 2); // track-3: two credits
  const editor = editorPanel(page);

  await editor.getByRole("button", { name: "Add credit" }).click();
  const credits = selectableRecords(editor);
  await expect(credits).toHaveCount(3);
  // Credits are kept in order, so it goes in at the end, previewing as "New"
  // (it has no values to preview yet). Its first field is the artist it can't
  // be saved without, so that's what it starts with: the picker.
  await expect(credits.last()).toHaveText("New");
  await expect(picker(page).getByRole("heading")).toHaveText("Pick artist");
  await expect(picker(page).getByPlaceholder(/ filter$/)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(picker(page)).toBeHidden();

  // Its own form is open below it — less the `order` the form keeps for it —
  // and the field it was added to is starred and counts it.
  await expect(editor.getByText("role", { exact: true })).toBeVisible();
  await expect(editor.getByText("order", { exact: true })).toBeHidden();
  await expect(star(editor, "credits")).toBeVisible();
  await expect(editor.getByText("3", { exact: true }).first()).toBeVisible();
});

test("a multi-record field opens its records in a new query tab beside this one", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page, "track", 2); // track-3: two credits
  const editor = editorPanel(page);
  const source = await page.evaluate(
    () => (window as unknown as AppWindow).__appStore.state.activeTabId,
  );

  await editor.getByRole("button", { name: "Open credits in new tab" }).click();

  const opened = await page.evaluate(() => {
    const store = (window as unknown as AppWindow).__appStore;
    const { tabs, activeTabId } = store.state;
    return {
      ids: tabs.map((t) => t.id),
      activeTabId,
      tab: store.queryTab(activeTabId!),
    };
  });
  // Unsaved, active, and right after the tab the editor was open in.
  expect(opened.ids.indexOf(opened.activeTabId!)).toBe(
    opened.ids.indexOf(source!) + 1,
  );
  expect(opened.tab?.persisted).toBe(false);
  // The credits the field lists, filtered and ordered as it lists them, shown
  // by the table's default display: the app's built-in preset.
  expect(opened.tab?.live).toEqual({
    base: "credit",
    filter: { custom: `track.id:="track-3"`, presets: [] },
    sort: { custom: expect.stringMatching(/^\\\\order /) },
    display: { preset: "builtin:credit/display/basic" },
  });
  // The new tab is the one showing, so the editor's page is not.
  await expect(editor).toBeHidden();
});

// ── Context menus ───────────────────────────────────────────────────────────

/** Right-clicks one of the form's items. */
async function rightClick(target: Locator) {
  await target.click({ button: "right" });
}

test("a primitive field's menu edits, clears and copies it", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);

  await rightClick(formItem(editor, "r:title"));
  const menu = page.getByRole("menu");
  // The last two are about the column itself, and `title` is one the app
  // relies on: they're there, grayed out.
  await expect(menu.getByRole("menuitem")).toHaveText([
    "Edit",
    "Clear",
    "Copy",
    "Hide field",
    "Edit column…",
    "Delete column…",
  ]);
  await expect(
    menu.getByRole("menuitem", { name: "Delete column…" }),
  ).toBeDisabled();
  // The label says what the menu is about to act on, as if it were focused: it
  // wears the same blue border a focused label would, instead of its usual
  // transparent one.
  await expect(formItem(editor, "r:title")).not.toHaveCSS(
    "border-top-color",
    "rgba(0, 0, 0, 0)",
  );

  await menu.getByRole("menuitem", { name: "Clear" }).click();
  await expect(
    editor.getByText("Pray You Catch Me", { exact: true }),
  ).toBeHidden();
  await expect(star(editor, "title")).toBeVisible();
  // Clearing a field is exactly what the pencil offers to undo.
  const pencil = editor.getByRole("button", { name: "Edit title" });
  await expect(pencil).toBeVisible();

  // The value itself carries the same menu as the label.
  await pencil.click();
  await valueEditor(editor).fill("Retitled");
  await page.keyboard.press("Escape");
  await rightClick(editor.getByText("Retitled", { exact: true }));
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
    "Edit",
    "Clear",
    "Copy",
    "Hide field",
    "Edit column…",
    "Delete column…",
  ]);
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await expect(valueEditor(editor)).toBeFocused();
});

test("a field menu traps focus and Up/Down/Enter drive it, not the form underneath", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);

  await rightClick(formItem(editor, "r:title"));
  const menu = page.getByRole("menu");
  const items = menu.getByRole("menuitem");
  await expect(items).toHaveText([
    "Edit",
    "Clear",
    "Copy",
    "Hide field",
    "Edit column…",
    "Delete column…",
  ]);

  // Opening moves real focus into the menu — off the label it was raised on,
  // even though the label keeps its focus-styled border (spec: the label says
  // what the menu is about to act on).
  await expect(items.first()).toBeFocused();
  await expect(formItem(editor, "r:title")).not.toBeFocused();

  // Down highlights the next row — and does *not* also walk the form to the
  // next field, which is what bare Down does everywhere else in the editor.
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(1)).toBeFocused();
  await expect(formItem(editor, "r:album")).not.toBeFocused();

  // Up from the top wraps to the bottom: the last row that can be picked,
  // since the two after it are grayed out.
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(items.nth(3)).toBeFocused();

  // The focus trap: Tab cycles within the menu instead of leaving it.
  await page.keyboard.press("Tab");
  await expect(items.first()).toBeFocused();

  // Enter picks the highlighted row, just as clicking it would.
  await page.keyboard.press("ArrowDown");
  await expect(items.nth(1)).toBeFocused(); // "Clear"
  await page.keyboard.press("Enter");
  await expect(menu).toBeHidden();
  await expect(
    editor.getByText("Pray You Catch Me", { exact: true }),
  ).toBeHidden();
  // Closing hands focus back to the label the menu was raised on.
  await expect(formItem(editor, "r:title")).toBeFocused();
});

test("a primary key's menu only offers to copy it, never to edit or clear it", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);

  // `id` is `track`'s primary key — issued by the database, not the user.
  await rightClick(formItem(editor, "r:id"));
  // (What's offered for the column itself is grayed out: the app relies on
  // it.)
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
    "Copy",
    "Hide field",
    "Edit column…",
    "Delete column…",
  ]);
  await page.keyboard.press("Escape");

  // Nor does clicking the value itself, or double-clicking its label, open an
  // editor for it — unlike an ordinary field.
  await editor.getByText("track-1", { exact: true }).click();
  await expect(valueEditor(editor)).toBeHidden();
  await formItem(editor, "r:id").dblclick();
  await expect(valueEditor(editor)).toBeHidden();
});

test("a multi-record field's menu adds and deletes records", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page, "track", 2); // track-3: two credits
  const editor = editorPanel(page);

  await rightClick(formItem(editor, "r:#credit"));
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
    "New record",
    "Edit query",
    "Delete all records",
    "Hide field",
  ]);
  await page.getByRole("menuitem", { name: "New record" }).click();
  // At the end, credits being kept in order — and the artist it needs picked
  // first, which this leaves for later.
  await expect(selectableRecords(editor).last()).toHaveText("New");
  await expect(picker(page)).toBeVisible();
  await page.keyboard.press("Escape");

  await rightClick(formItem(editor, "r:#credit"));
  await page.getByRole("menuitem", { name: "Delete all records" }).click();
  await expect(selectableRecords(editor)).toHaveCount(0);
  await expect(star(editor, "credits")).toBeVisible();
  // With nothing left in it, the field can't be expanded any more.
  await expect(
    editor.getByRole("button", { name: "Expand credits" }),
  ).toBeHidden();

  // Credits are kept in an order of their own, so their query has no sorting
  // to edit: its editor has the display alone.
  await rightClick(formItem(editor, "r:#credit"));
  await page.getByRole("menuitem", { name: "Edit query" }).click();
  const query = editor.getByTestId("field-query-editor");
  await expect(
    query.getByRole("button", { name: "Display", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    query.getByRole("button", { name: "Sort", exact: true }),
  ).toHaveCount(0);
});

test("a scalar linked record field's menu enters a new record", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);

  await rightClick(formItem(editor, "r:album"));
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveText([
    "Pick a record",
    "Enter a new record",
    "Edit query",
    "Clear",
    "Hide field",
    "Edit column…",
    "Delete column…",
  ]);
  await menu.getByRole("menuitem", { name: "Enter a new record" }).click();

  // The field points at a record being created: its preview says so, and its
  // form is open below with the caret in the first field the user fills in.
  await expect(embeddedRecords(editor).nth(1)).toHaveText("New");
  // The album's own `year`, ahead of the track's computed column of the name.
  await expect(editor.getByText("year", { exact: true }).first()).toBeVisible();
  await expect(valueEditor(editor)).toBeFocused();
  await expect(star(editor, "album")).toBeVisible();
});

test("an embedded record's menu deletes it — or the whole selection", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page, "track", 2); // track-3: two credits
  const editor = editorPanel(page);
  await editor.getByRole("button", { name: "Expand credits" }).click();
  const credits = selectableRecords(editor);
  await expect(credits).toHaveCount(2);

  // Right-clicking outside the selection moves it there first, as the result
  // rows do.
  await rightClick(credits.nth(1));
  await expect(credits.nth(1)).toHaveAttribute("data-selected", "true");
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
    "Edit",
    "Delete",
  ]);
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(credits).toHaveCount(1);
  await expect(credits.first()).toHaveText("Beyoncé");
});

// ── The modal record picker ─────────────────────────────────────────────────
//
// How a scalar linked record field is pointed at a record that already exists:
// a dialog with a Querydown search box that runs as it's typed, and results
// rendered as the embedded records they're about to become.

/** The open record picker. */
const picker = (page: Page) => page.getByRole("dialog");
/** Its results, painted to a canvas — the query page's own grid engine, reused
 * (see `RecordPicker.tsx`). Not queryable DOM, so tests read the grid's
 * readiness/row-count marker (`data-rows`) instead of row text, and click or
 * keyboard it the same way the main grid's own tests do. */
const pickerCanvas = (page: Page) => picker(page).getByTestId("picker-results");

/** Types into the picker's search box, which queries as it goes. The box
 * starts out on basic text; `querydown` switches it to Querydown first, through
 * the filter strategy toggle on its left. */
async function searchPicker(
  page: Page,
  text: string,
  options: { querydown?: boolean } = {},
) {
  if (options.querydown) {
    await picker(page).getByRole("button", { name: "Filter strategy" }).click();
    await page.getByRole("menuitemradio", { name: "Querydown" }).click();
    await expect(
      picker(page).getByPlaceholder("Querydown filter"),
    ).toBeFocused();
  }
  await picker(page)
    .getByPlaceholder(/ filter$/)
    .fill(text);
}

test("the pencil on a NULL linked field opens the picker", async ({ page }) => {
  await openGrid(page);
  await openEditor(page, "track", 4); // track-5 has no album
  const editor = editorPanel(page);

  await editor.getByRole("button", { name: "Edit album" }).click();
  await expect(picker(page)).toBeVisible();
  await expect(picker(page).getByRole("heading")).toHaveText("Pick album");
  // Every album, previewed by the columns the points-based generator picked.
  await expect(pickerCanvas(page)).toHaveAttribute("data-rows", "5");
  // The first result starts highlighted; picking it straight from the search
  // box proves it's the album the generator ordered first.
  await page.keyboard.press("Enter");
  await expect(embeddedRecords(editor).nth(1)).toContainText("Lemonade");
});

test("the picker's sorting and display are the table's, for the next picker on it", async ({
  page,
}) => {
  const writes: unknown[] = [];
  page.on("request", (request) => {
    if (!request.url().endsWith("/api/rpc")) return;
    const body = request.postDataJSON() as { method: string; params: unknown };
    if (body.method === "metadata.table.set_querydown")
      writes.push(body.params);
  });
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);

  await formItem(editor, "r:album").dblclick();
  await picker(page).getByRole("button", { name: "Display" }).click();
  const display = picker(page).getByPlaceholder("Display", { exact: true });
  await display.fill("$title $year");
  // Written as the picker goes, without waiting for the app to go quiet.
  await picker(page)
    .getByRole("button", { name: "Close record picker" })
    .click();
  await expect(picker(page)).toBeHidden();
  await expect
    .poll(() => writes)
    .toEqual([
      {
        schemaName: "main",
        tableName: "album",
        setting: "recordPickerDisplay",
        text: "$title $year",
      },
    ]);

  // The next picker on albums opens with it.
  await formItem(editor, "r:album").dblclick();
  await picker(page).getByRole("button", { name: "Display" }).click();
  await expect(display).toHaveText("$title $year");
});

test("Restore default puts the picker's display back, and the table's goes", async ({
  page,
}) => {
  const writes: unknown[] = [];
  page.on("request", (request) => {
    if (!request.url().endsWith("/api/rpc")) return;
    const body = request.postDataJSON() as { method: string; params: unknown };
    if (body.method === "metadata.table.set_querydown")
      writes.push(body.params);
  });
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);

  await formItem(editor, "r:album").dblclick();
  await picker(page).getByRole("button", { name: "Display" }).click();
  const display = picker(page).getByPlaceholder("Display", { exact: true });
  const options = picker(page).getByRole("button", { name: "Input options" });
  const restore = page.getByRole("menuitem", { name: "Restore default" });
  const original = (await display.textContent()) ?? "";

  // On its default, there's nothing to restore.
  await options.click();
  await expect(page.getByRole("menuitem", { name: "Clear" })).toBeVisible();
  await expect(restore).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Clear" }).click();

  // Emptied, it isn't its default: the ⋮ stays, to restore it, though
  // there's nothing left to clear.
  await options.click();
  await expect(restore).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Clear" })).toHaveCount(0);
  await restore.click();
  await expect(display).toHaveText(original);
  // The table keeps nothing of the user's any more.
  await expect
    .poll(() => writes.at(-1))
    .toEqual({
      schemaName: "main",
      tableName: "album",
      setting: "recordPickerDisplay",
      text: null,
    });
});

test("double-clicking a linked field's label opens the picker, filled or not", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page); // track-1 is already filed under album-1
  const editor = editorPanel(page);

  await formItem(editor, "r:album").dblclick();
  await expect(picker(page)).toBeVisible();
  await expect(picker(page).getByRole("heading")).toHaveText("Pick album");
  await page.keyboard.press("Escape");

  // The field's own context menu is the third way in, and takes the keyboard
  // from the menu it was chosen in.
  await rightClick(formItem(editor, "r:album"));
  await page.getByRole("menuitem", { name: "Pick a record" }).click();
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(picker(page).getByRole("heading")).toHaveText("Pick album");
});

test("the picker searches as the user types, and picking links the record", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page, "track", 2); // track-3: credits by Beyoncé and Jack White
  const editor = editorPanel(page);

  // A new credit's `artist`, which it starts by picking.
  await editor.getByRole("button", { name: "Add credit" }).click();
  await expect(picker(page).getByRole("heading")).toHaveText("Pick artist");
  await expect(pickerCanvas(page)).toHaveAttribute("data-rows", "3");

  // No Ctrl+Enter: the query re-runs off the keystrokes themselves.
  await searchPicker(page, "name:Weeknd", { querydown: true });
  await expect(pickerCanvas(page)).toHaveAttribute("data-rows", "1");

  // Clicking a result closes the picker and hands the whole loaded record to
  // the form — the embedded record is filled in without another request.
  await pickerCanvas(page).click({ position: { x: 100, y: 15 } });
  await expect(picker(page)).toBeHidden();
  await expect(editor.getByText("The Weeknd")).toBeVisible();
  await expect(star(editor, "credits")).toBeVisible();
});

test("Up/Down and Enter drive the results without leaving the search box", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page, "track", 2);
  const editor = editorPanel(page);
  await editor.getByRole("button", { name: "Add credit" }).click();

  const search = picker(page).getByPlaceholder(/ filter$/);
  await expect(search).toBeFocused();
  await expect(pickerCanvas(page)).toHaveAttribute("data-rows", "3");
  // The first result starts highlighted; Down walks the list without the caret
  // ever leaving the search box. Landing two presses later on the third (and
  // last) result is what the Enter below proves — the highlight itself is
  // canvas paint, not DOM a locator can read.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(search).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(picker(page)).toBeHidden();
  await expect(editor.getByText("The Weeknd")).toBeVisible();
});

test("closing the picker leaves the field as it was", async ({ page }) => {
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);
  await expect(embeddedRecords(editor).nth(1)).toContainText("Lemonade");

  await formItem(editor, "r:album").dblclick();
  await picker(page)
    .getByRole("button", { name: "Close record picker" })
    .click();
  await expect(picker(page)).toBeHidden();
  await expect(embeddedRecords(editor).nth(1)).toContainText("Lemonade");
  await expect(star(editor, "album")).toBeHidden();

  // Escape cancels it too.
  await formItem(editor, "r:album").dblclick();
  await expect(picker(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker(page)).toBeHidden();
  await expect(star(editor, "album")).toBeHidden();
});

test("the picker's sort and display builders re-run the query", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page, "track", 4);
  const editor = editorPanel(page);
  await editor.getByRole("button", { name: "Edit album" }).click();

  // Both builders open pre-filled with the app's record picker on albums
  // (each line of the editor's text is a line of its own, which the DOM's
  // text runs together).
  const { recordPickerDisplay, recordPickerSorting } = BUILT_IN_TABLES.album;
  await picker(page).getByRole("button", { name: "Display" }).click();
  const display = picker(page).getByPlaceholder("Display");
  await expect(display).toHaveText(recordPickerDisplay!.replaceAll("\n", ""));
  await picker(page).getByRole("button", { name: "Sort" }).click();
  await expect(picker(page).getByPlaceholder("Sort")).toHaveText(
    recordPickerSorting!,
  );
  // Only one section is open at a time, as in the toolbar.
  await expect(display).toBeHidden();

  // Overruling the display changes what the results show — read off the
  // canvas's own pixels (there's no row text a locator can read) rather than
  // asserted directly, the same way `reload.spec.ts` proves a repaint.
  await picker(page).getByRole("button", { name: "Display" }).click();
  const before = await pickerCanvas(page).screenshot();
  await display.fill("$year");
  await expect
    .poll(async () =>
      Buffer.compare(before, await pickerCanvas(page).screenshot()),
    )
    .not.toBe(0);
});

test("the picker's New record button scaffolds one, seeded with the search", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page, "track", 4); // track-5 has no album
  const editor = editorPanel(page);

  await editor.getByRole("button", { name: "Edit album" }).click();
  await searchPicker(page, "Renaissance");
  await picker(page).getByRole("button", { name: "New record" }).click();
  await expect(picker(page)).toBeHidden();

  // The field points at a record being created, its form open below with the
  // search text already in the first text field and the caret after it.
  await expect(embeddedRecords(editor).nth(1)).toHaveText("New");
  const input = valueEditor(editor);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Renaissance");
  await expect(star(editor, "album")).toBeVisible();
});

// ── Saving ──────────────────────────────────────────────────────────────────
//
// One DML request per Save, carrying everything the user changed; the answer
// becomes the form's new baseline.

/** A DML operation as the form sends it (the fields these tests read). */
interface DmlOp {
  operation: "insert" | "update" | "delete";
  id: string;
  table: string;
  where?: Record<string, unknown>;
  values?: Record<string, unknown>;
}

/** Answers the `dml` RPC — as the database would, or with `error` — and collects
 * every request the form makes. Registered after `mockRpc`, so it takes
 * precedence and hands everything else back to it. */
async function mockDml(page: Page, error?: string): Promise<DmlOp[][]> {
  const calls: DmlOp[][] = [];
  // No change stream: the app goes on without live updates at once.
  await page.route("**/api/events", (route) => route.abort());
  await page.route("**/api/rpc", async (route) => {
    const body = route.request().postDataJSON() as {
      method: string;
      id: number;
      params: { operations: DmlOp[] };
    };
    if (body.method !== "dml") return route.fallback();
    calls.push(body.params.operations);
    // The row an operation returns: what it wrote, plus the identity it wrote
    // it under (an insert's id is the database's to issue).
    const result = Object.fromEntries(
      body.params.operations
        .filter((op) => op.operation !== "delete")
        .map((op) => [
          op.id,
          { id: `saved-${op.id}`, ...op.where, ...op.values },
        ]),
    );
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        error
          ? { jsonrpc: "2.0", error: { code: 1, message: error }, id: body.id }
          : { jsonrpc: "2.0", result, id: body.id },
      ),
    });
  });
  return calls;
}

const saveButton = (editor: Locator) =>
  editor.getByRole("button", { name: "Save" });

test("Save writes the form's changes, and the form stops being modified", async ({
  page,
}) => {
  await openGrid(page);
  const calls = await mockDml(page);
  await openEditor(page);
  const editor = editorPanel(page);

  // Nothing to save until something has changed.
  await expect(saveButton(editor)).toBeHidden();
  await editor.getByText("Pray You Catch Me", { exact: true }).click();
  await valueEditor(editor).fill("Renamed");
  await page.keyboard.press("Escape");
  await expect(saveButton(editor)).toBeEnabled();

  await saveButton(editor).click();
  // Saved: nothing modified any more, so the button goes with it.
  await expect(saveButton(editor)).toBeHidden();
  // One request, carrying only what changed, keyed on the record being edited.
  expect(calls).toHaveLength(1);
  expect(calls[0]).toEqual([
    {
      operation: "update",
      id: "op1",
      table: "track",
      where: { id: "track-1" },
      values: { title: "Renamed" },
    },
  ]);
  // The form keeps the record open on what it just saved — no longer modified.
  await expect(editor.getByText("Renamed", { exact: true })).toBeVisible();
  await expect(star(editor, "title")).toBeHidden();
});

test("Reset discards unsaved changes and reloads the record", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);
  const resetButton = () => editor.getByRole("button", { name: "Reset" });

  // Live only alongside Save — nothing to reset until something has changed.
  await expect(resetButton()).toBeHidden();
  await editor.getByText("Pray You Catch Me", { exact: true }).click();
  await valueEditor(editor).fill("Renamed");
  await page.keyboard.press("Escape");
  await expect(resetButton()).toBeVisible();

  await resetButton().click();
  await expect(
    editor.getByText("Pray You Catch Me", { exact: true }),
  ).toBeVisible();
  await expect(editor.getByText("Renamed", { exact: true })).toBeHidden();
  await expect(star(editor, "title")).toBeHidden();
  await expect(resetButton()).toBeHidden();
  await expect(saveButton(editor)).toBeHidden();
});

test("one request carries the deletes, then the inserts", async ({ page }) => {
  await openGrid(page);
  const calls = await mockDml(page);
  await openEditor(page, "track", 2); // track-3: two credits
  const editor = editorPanel(page);

  await editor.getByRole("button", { name: "Expand credits" }).click();
  await selectableRecords(editor).first().click(); // Beyoncé
  await page.keyboard.press("Delete");
  // Credited again, afresh: a new credit, its artist picked (the first,
  // Beyoncé), and its place the next after Jack White's.
  await editor.getByRole("button", { name: "Add credit" }).click();
  await expect(picker(page).getByPlaceholder(/ filter$/)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(picker(page)).toBeHidden();

  await saveButton(editor).click();
  await expect(saveButton(editor)).toBeHidden();
  // The record on its way out goes first — the API never cascades, and a new
  // record could otherwise collide with the one it replaces.
  expect(calls[0]).toEqual([
    {
      operation: "delete",
      id: "op1",
      table: "credit",
      where: { track: "track-3", artist: "artist-1" },
    },
    {
      operation: "insert",
      id: "op2",
      table: "credit",
      // `track` is the field the list is filtered on: hidden in the form,
      // supplied by the save.
      values: { artist: "artist-1", order: "3", track: "track-3" },
    },
  ]);
});

test("clearing a field the user never opened still deletes its records", async ({
  page,
}) => {
  await openGrid(page);
  const calls = await mockDml(page);
  await openEditor(page, "track", 2); // track-3: two credits, never expanded
  const editor = editorPanel(page);

  await rightClick(formItem(editor, "r:#credit"));
  await page.getByRole("menuitem", { name: "Delete all records" }).click();
  await saveButton(editor).click();
  await expect(saveButton(editor)).toBeHidden();

  // The form fetched the keys of the records it was told to delete, and the
  // save waited for them.
  expect(calls[0]).toEqual([
    {
      operation: "delete",
      id: "op1",
      table: "credit",
      where: { track: "track-3", artist: "artist-1" },
    },
    {
      operation: "delete",
      id: "op2",
      table: "credit",
      where: { track: "track-3", artist: "artist-2" },
    },
  ]);
});

test("a failed save says why, and keeps the changes", async ({ page }) => {
  await openGrid(page);
  await mockDml(page, 'Duplicate key "title" violates unique constraint.');
  await openEditor(page);
  const editor = editorPanel(page);

  await editor.getByText("Pray You Catch Me", { exact: true }).click();
  await valueEditor(editor).fill("Renamed");
  await page.keyboard.press("Escape");
  await saveButton(editor).click();

  await expect(editor.getByRole("alert")).toContainText(
    "violates unique constraint",
  );
  // Nothing was written, so nothing is cleared: the edit — and the way to try
  // again — are both still there.
  await expect(editor.getByText("Renamed", { exact: true })).toBeVisible();
  await expect(star(editor, "title")).toBeVisible();
  await expect(saveButton(editor)).toBeEnabled();
});

test("the X on a failed save's error dismisses it, keeping the changes", async ({
  page,
}) => {
  await openGrid(page);
  await mockDml(page, 'Duplicate key "title" violates unique constraint.');
  await openEditor(page);
  const editor = editorPanel(page);

  await editor.getByText("Pray You Catch Me", { exact: true }).click();
  await valueEditor(editor).fill("Renamed");
  await page.keyboard.press("Escape");
  await saveButton(editor).click();
  await expect(editor.getByRole("alert")).toBeVisible();

  await editor.getByRole("button", { name: "Dismiss error" }).click();
  await expect(editor.getByRole("alert")).toBeHidden();
  await expect(editor.getByText("Renamed", { exact: true })).toBeVisible();
  await expect(saveButton(editor)).toBeEnabled();
});

/** The `data-item-id` of whatever holds the focus. */
const focusedItem = (page: Page) =>
  page.evaluate(() =>
    document.activeElement
      ?.closest("[data-item-id]")
      ?.getAttribute("data-item-id"),
  );

test("opening the editor puts the focus on its first field's label", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page);
  await expect.poll(() => focusedItem(page)).toBe("r:id");
});

test("Ctrl+E closes the editor only from inside it, and otherwise goes to it", async ({
  page,
}) => {
  await openGrid(page);
  await page.locator("canvas:visible").click({ position: { x: 200, y: 18 } });
  await page.keyboard.press("Control+e");
  const editor = editorPanel(page);
  await expect(editor).toBeVisible();
  await expect.poll(() => focusedItem(page)).toBe("r:id");

  // Back on the rows, with the editor still open: it stays, and takes the
  // focus again.
  await page.locator("canvas:visible").click({ position: { x: 200, y: 18 } });
  await expect.poll(() => focusedItem(page)).toBeFalsy();
  await page.keyboard.press("Control+e");
  await expect(editor).toBeVisible();
  await expect.poll(() => focusedItem(page)).toBe("r:id");

  // From inside it, it closes.
  await page.keyboard.press("Control+e");
  await expect(editor).toBeHidden();
});

test("an embedded record's menu goes on from it, as a result row's does", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);
  await editor.getByRole("button", { name: "Expand credits" }).click();
  await selectableRecords(editor).first().click({ button: "right" });
  // A credit is a record of its own, with nowhere to go on to.
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
    "Edit",
    "Delete",
  ]);
  await page.keyboard.press("Escape");

  // The artist it points at offers the artist's.
  await editor.getByRole("button", { name: /^Expand Beyoncé/ }).click();
  await embeddedRecords(editor)
    .filter({ hasText: "Beyoncé" })
    .last()
    .click({ button: "right" });
  await expect(
    page.getByRole("menu").getByRole("menuitem", { name: /^Show / }),
  ).toHaveText(["Show albums", "Show tracks"]);
  await page.keyboard.press("Escape");

  // The album a track points at offers the album's: its own actions first,
  // then what the field offers.
  await embeddedRecords(editor)
    // Shown as the app shows a track's album: by its title.
    .filter({ hasText: /^Lemonade$/ })
    .click({ button: "right" });
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
    "Show tracks",
    "Find cover art…",
    "Edit",
    "Clear",
  ]);
});

test("Edit on an embedded record puts it on top, with the way back", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page);
  const editor = editorPanel(page);
  await expect(editor.getByRole("button", { name: "Go back" })).toBeHidden();

  await embeddedRecords(editor)
    // Shown as the app shows a track's album: by its title.
    .filter({ hasText: /^Lemonade$/ })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await expect(editor.getByRole("heading")).toHaveText("Edit album");
  await expect(editor).toContainText("album-1");
  await expect.poll(() => focusedItem(page)).toBe("r:id");

  // And on from there, as deep as it goes.
  await editor.getByRole("button", { name: "Expand tracks" }).click();
  await selectableRecords(editor).first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await expect(editor.getByRole("heading")).toHaveText("Edit track");

  await editor.getByRole("button", { name: "Go back" }).click();
  await expect(editor.getByRole("heading")).toHaveText("Edit album");
  await editor.getByRole("button", { name: "Go back" }).click();
  await expect(editor.getByRole("heading")).toHaveText("Edit track");
  await expect(editor).toContainText("track-1");
  await expect(editor.getByRole("button", { name: "Go back" })).toBeHidden();
});

test("an ordered field's records are dragged into a new order", async ({
  page,
}) => {
  await openGrid(page);
  const calls = await mockDml(page);
  await openEditor(page, "track", 2); // track-3: Beyoncé, then Jack White
  const editor = editorPanel(page);
  await expect(editor.getByText("(ordered)")).toBeVisible();
  await editor.getByRole("button", { name: "Expand credits" }).click();
  const credits = selectableRecords(editor);
  await expect(credits.first()).toHaveText("Beyoncé");

  const from = (await credits.nth(1).boundingBox())!;
  const to = (await credits.first().boundingBox())!;
  await page.mouse.move(from.x + 40, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 40, from.y - 10, { steps: 4 });
  await page.mouse.move(to.x + 40, to.y + 2, { steps: 4 });
  // Nothing moves until the drop.
  await expect(credits.first()).toHaveText("Beyoncé");
  await page.mouse.up();
  await expect(credits.first()).toContainText("Jack White");

  await saveButton(editor).click();
  await expect.poll(() => calls.length).toBe(1);
  expect(
    calls[0].map((op) => [op.operation, op.where?.artist, op.values]),
  ).toEqual([
    ["update", "artist-2", { order: "1" }],
    ["update", "artist-1", { order: "2" }],
  ]);
});

test("a join table's records open onto what they join, and are added by picking it", async ({
  page,
}) => {
  await openGrid(page);
  await openEditor(page, "track", 2);
  const editor = editorPanel(page);
  await editor.getByRole("button", { name: "Expand track tags" }).click();
  const tags = selectableRecords(editor);
  await expect(tags.first()).toHaveText("R&B");

  // Opening a tag's record shows the tag, not a `tag` field to open in turn.
  await editor.getByRole("button", { name: "Expand R&B" }).click();
  await expect(editor.getByText("tag-rnb")).toBeVisible();

  // A new one starts by picking its tag.
  await editor.getByRole("button", { name: "Add track tag" }).first().click();
  const picker = page.getByRole("dialog");
  await expect(picker.getByRole("textbox")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  // Tags aren't kept in order: it goes in at the top — closed, like the rest,
  // showing what the picker showed of it (the app's picker on tags counts
  // their tracks).
  await expect(tags.first()).toHaveText("Neo soul1 track");
  await expect(
    editor.getByRole("button", { name: "Expand Neo soul" }),
  ).toBeVisible();
});
