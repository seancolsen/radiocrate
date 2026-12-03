import { test, expect, type Locator, type Page } from "@playwright/test";
import type { TableOrder } from "api-client";
import {
  PRESETS_FIXTURE,
  SOURCES_FIXTURE,
  TABLE_SUMMARIES_FIXTURE,
} from "../../src/dev/fixtures";
import { SCHEMES, openStory, snapshot } from "./harness";

// The Data structure page: a tree of the database's tables — each with its
// fields and its query presets — and the Querydown prelude. First what it looks
// like, a state at a time, through the component harness; then how it behaves
// there (the keyboard, the rows that stick, what's remembered, what a field's
// menu and the "Add field" menu do); then the assembled app's way into it, and
// the statistics it reads on the way.
//
// What the presets under it do — creating, renaming and deleting one — is
// `presets.spec.ts`'s, and the prelude's checking is `querydown.spec.ts`'s.

/** A row of the tree, by the start of what it says. */
function row(scope: Locator | Page, name: string | RegExp): Locator {
  return scope.getByRole("treeitem", {
    name: typeof name === "string" ? new RegExp(`^${name}`) : name,
  });
}

/** Scrolls the page until `target` is as high as it goes: right under the rows
 * of the items it's within, which stick there. From the top, since a row that's
 * stuck already is in view wherever its place in the page is. */
async function scrollToTop(target: Locator): Promise<void> {
  await target.evaluate((el) => {
    const page = el.closest('[data-testid="data-structure"]');
    if (page) page.scrollTop = 0;
    el.scrollIntoView({ block: "start" });
  });
}

/** Where a row sits within the page, from its top edge, in px. */
async function offsetIn(stage: Locator, target: Locator): Promise<number> {
  const [outer, inner] = await Promise.all([
    stage.getByTestId("data-structure").boundingBox(),
    target.boundingBox(),
  ]);
  return Math.round(inner!.y - outer!.y);
}

for (const colorScheme of SCHEMES) {
  // As it first opens: every table, closed, with its columns and rows counted,
  // and the prelude closed under them.
  test(`data-structure/tables - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "data-structure/tables", colorScheme);
    await expect(row(stage, "track 12,509 rows × 9 columns")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await expect(row(stage, "Tables 10 tables")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/tables", colorScheme),
    );
  });

  // A table's fields, scrolled up under its row: columns with their types and
  // statistics, the hidden ones faded under a pressed "Show hidden fields",
  // then the related records and a contextual query, which have neither.
  test(`data-structure/fields - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "data-structure/fields", colorScheme);
    await scrollToTop(row(stage, /^track \d/));
    await expect(row(stage, "title Column VARCHAR")).toContainText(
      "11,876 distinct, 0% NULL",
    );
    await expect(row(stage, "featured Query")).toBeVisible();
    await expect(
      row(stage, "Fields").getByRole("button", { name: "Show hidden fields" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/fields", colorScheme),
    );
  });

  // Phone width.
  test(`data-structure/fields-narrow - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(
      page,
      "data-structure/fields-narrow",
      colorScheme,
    );
    await scrollToTop(row(stage, /^track \d/));
    await expect(row(stage, "track_number Column")).toBeVisible();
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/fields-narrow", colorScheme),
    );
  });

  // A related-records field and a contextual query, each open on its query
  // editor: sorting and display with the ⋮ for the one, all three sections,
  // "Base table" and the "?" for the other.
  test(`data-structure/field-editors - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(
      page,
      "data-structure/field-editors",
      colorScheme,
    );
    await scrollToTop(row(stage, "Fields"));
    const editors = stage.getByTestId("field-query-editor");
    const related = editors.filter({
      has: page.getByLabel("Sorting of plays"),
    });
    await expect(related.getByRole("button", { name: "Filter" })).toHaveCount(
      0,
    );
    await expect(
      related.getByRole("button", { name: "Sort", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(
      related.getByRole("button", { name: "Input options" }),
    ).toBeVisible();
    const query = editors.filter({
      has: page.getByLabel("Filter of featured"),
    });
    await expect(
      query.getByRole("button", { name: "Base table" }),
    ).toBeVisible();
    await expect(query.getByLabel("Filter of featured")).toContainText(
      "track.id:=@id",
    );
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/field-editors", colorScheme),
    );
  });

  // The "Add field" menu: a column, a computed column, or a contextual query.
  test(`data-structure/add-field - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(
      page,
      "data-structure/add-field",
      colorScheme,
    );
    await scrollToTop(row(stage, /^track \d/));
    await row(stage, "Fields")
      .getByRole("button", { name: "Add field" })
      .click();
    await expect(page.getByRole("menuitem")).toHaveText([
      "Column…",
      "Computed column",
      "Contextual query",
    ]);
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/add-field", colorScheme),
    );
  });

  // A table's computed columns: one of the app's own open on its expression,
  // another customized, and one of the user's own, open too.
  test(`data-structure/computed-columns - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(
      page,
      "data-structure/computed-columns",
      colorScheme,
    );
    await scrollToTop(row(stage, "main_artists Computed"));
    await expect(row(stage, "last_play Computed")).toContainText("Built-in");
    await expect(row(stage, "year Computed")).toContainText("Customized");
    await expect(stage.getByLabel("Expression of last_play")).toHaveText(
      "#play.timestamp%max",
    );
    await expect(stage.getByLabel("Expression of tag_count")).toHaveText(
      "#track_tag",
    );
    // Each has a ⋮, for the link to the Querydown docs if nothing else.
    await expect(
      stage
        .getByTestId("computed-column-editor")
        .getByRole("button", { name: "Input options" }),
    ).toHaveCount(2);
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/computed-columns", colorScheme),
    );
  });

  // A computed column whose expression doesn't fit the schema: the problem
  // under its editor.
  test(`data-structure/computed-column-problem - ${colorScheme}`, async ({
    page,
  }) => {
    const stage = await openStory(
      page,
      "data-structure/computed-column-problem",
      colorScheme,
    );
    await expect(stage.getByRole("alert")).toContainText(
      "Column yeer not found",
    );
    await scrollToTop(row(stage, /^album \d/));
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/computed-column-problem", colorScheme),
    );
  });

  // Scrolled a long way into a table's presets: the rows of everything they're
  // within stuck to the top, one under the next.
  test(`data-structure/sticky - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "data-structure/sticky", colorScheme);
    await scrollToTop(row(stage, "Filter presets"));
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/sticky", colorScheme),
    );
  });

  // Two tables' presets by section, the app's built-ins first, with the
  // Default badges: the user's three, and the app's album display and track
  // sort, where the user's have none.
  test(`data-structure/presets - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "data-structure/presets", colorScheme);
    await scrollToTop(row(stage, /^track \d/));
    await expect(stage.getByRole("button", { name: /^vetted/ })).toBeVisible();
    await expect(stage.getByText("Default")).toHaveCount(5);
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/presets", colorScheme),
    );
  });

  // "vetted" and "loved" open at once, with an edit to the first on its way to
  // the backend: nothing to do about it, so no ✱ and no save.
  test(`data-structure/presets-expanded - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(
      page,
      "data-structure/presets-expanded",
      colorScheme,
    );
    await scrollToTop(row(stage, /^track \d/));
    await expect(stage.getByPlaceholder("Preset name")).toHaveCount(2);
    await expect(stage.getByLabel("Unsaved changes")).toHaveCount(0);
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/presets-expanded", colorScheme),
    );
  });

  // Hovering an open preset's heading, right of its ⋮ — which toggles it too:
  // the accent border around the whole preset.
  test(`data-structure/presets-hover - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(
      page,
      "data-structure/presets-expanded",
      colorScheme,
    );
    await scrollToTop(row(stage, /^track \d/));
    const toggle = stage.getByRole("button", { name: /^vetted/ });
    const box = (await toggle.boundingBox())!;
    await page.mouse.move(box.x + 400, box.y + box.height / 2);
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/presets-hover", colorScheme),
    );
  });

  // New presets at the top of their sections, in the editor a saved one
  // opens: one written from scratch, one a copy.
  test(`data-structure/presets-draft - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(
      page,
      "data-structure/presets-draft",
      colorScheme,
    );
    await expect(
      stage.getByRole("button", { name: "Create preset" }),
    ).toHaveCount(2);
    await expect(stage.getByLabel("Preset name").first()).toHaveValue(
      "nineties",
    );
    await expect(stage.getByLabel("Preset name").last()).toHaveValue(
      "by artist copy",
    );
    // The copy's sort names a column the track hasn't got: its problem shows
    // once the check settles, underlined, which the picture includes.
    await expect(stage.getByLabel("Preset definition").last()).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await scrollToTop(row(stage, /^track \d/));
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/presets-draft", colorScheme),
    );
  });

  // Deleting "vetted", which a saved query and an open playlist use: the
  // confirmation names both.
  test(`data-structure/preset-delete - ${colorScheme}`, async ({ page }) => {
    await openStory(page, "data-structure/preset-delete", colorScheme);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Road Trip")).toBeVisible();
    await expect(dialog.getByText("Lemonade")).toBeVisible();
    await expect(dialog).toHaveScreenshot(
      snapshot("data-structure/preset-delete", colorScheme),
    );
  });

  // The Querydown prelude's editor on a prelude the user saved: nothing to
  // save, and no default to go back to.
  test(`data-structure/prelude - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "data-structure/prelude", colorScheme);
    await expect(stage.getByLabel("Querydown Prelude")).toContainText(
      "@recent = 1m",
    );
    await expect(stage.getByRole("button", { name: "Save" })).toBeDisabled();
    await expect(
      stage.getByRole("button", { name: "Reset to default" }),
    ).toHaveCount(0);
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/prelude", colorScheme),
    );
  });

  // As it is until the user writes one: empty, the app having no prelude of
  // its own.
  test(`data-structure/prelude-empty - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(
      page,
      "data-structure/prelude-empty",
      colorScheme,
    );
    await expect(stage.getByLabel("Querydown Prelude")).toHaveText("");
    await expect(stage.getByRole("button", { name: "Save" })).toBeDisabled();
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/prelude-empty", colorScheme),
    );
  });

  // The prelude edited and not yet saved: the ✱ on Save.
  test(`data-structure/prelude-unsaved - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(
      page,
      "data-structure/prelude-unsaved",
      colorScheme,
    );
    await expect(stage.getByRole("button", { name: "Save" })).toBeEnabled();
    await expect(stage.getByTestId("prelude-unsaved")).toBeVisible();
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/prelude-unsaved", colorScheme),
    );
  });

  // The "?" hovered: the help in our own tooltip, not the browser's.
  test(`data-structure/prelude-help - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "data-structure/prelude", colorScheme);
    await stage.getByRole("button", { name: "Help" }).hover();
    await expect(page.getByRole("tooltip")).toContainText(
      "ahead of every query",
    );
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/prelude-help", colorScheme),
    );
  });

  // The prelude holding a prelude that doesn't parse: the problem under the
  // toolbar, and Save disabled.
  test(`data-structure/prelude-problem - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(
      page,
      "data-structure/prelude-problem",
      colorScheme,
    );
    await expect(stage.getByRole("alert")).toContainText("Unclosed");
    await expect(stage.getByRole("button", { name: "Save" })).toBeDisabled();
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/prelude-problem", colorScheme),
    );
  });
}

/** The tables listed, top to bottom, by name. */
async function tableNames(stage: Locator): Promise<string[]> {
  const rows = stage.locator(
    '[data-item-id^="table:"]:not([data-item-id*="/"]) > [role="treeitem"]',
  );
  return (await rows.allInnerTexts()).map((text) => text.split(/\s/)[0]);
}

/** The tables listed in a schema's folder, in order, each by its own name. */
async function schemaTableNames(folder: Locator): Promise<string[]> {
  const rows = folder.locator(
    '[data-item-id^="table:/"]:not([data-item-id*="/fields"]):not([data-item-id*="/query"]) > [role="treeitem"]',
  );
  return (await rows.allInnerTexts()).map((text) => text.split(/\s/)[0]);
}

/** The tables `orders` names, in the order their keys put them. */
function byKey(orders: readonly TableOrder[]): string[] {
  return [...orders].sort((a, b) => a.order - b.order).map((o) => o.tableName);
}

/** Presses on table `from`'s row and moves the mouse to a fraction `at` of the
 * way down table `to`'s row, leaving the button down. */
async function dragTable(
  page: Page,
  stage: Locator,
  from: string,
  to: string,
  at: number,
) {
  const a = (await row(stage, `${from} `).boundingBox())!;
  const b = (await row(stage, `${to} `).boundingBox())!;
  await page.mouse.move(a.x + 40, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 40, b.y + b.height * at, { steps: 8 });
}

for (const colorScheme of SCHEMES) {
  // The tables as the user has arranged them: two dragged to the top, and a
  // hidden one listed faded under the pressed "Show hidden tables", with
  // "Reset arrangement" beside it.
  test(`data-structure/tables-arranged - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(
      page,
      "data-structure/tables-arranged",
      colorScheme,
    );
    expect((await tableNames(stage)).slice(0, 3)).toEqual([
      "track",
      "album",
      "artist",
    ]);
    await expect(
      row(stage, "Tables").getByRole("button", { name: "Show hidden tables" }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/tables-arranged", colorScheme),
    );
  });

  // Schemas beside the app's own: a folder each, after the app's tables, one
  // open on its tables, each named alone.
  test(`data-structure/schemas - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "data-structure/schemas", colorScheme);
    const lastfm = stage.locator('[data-item-id="schema:lastfm"]');
    await expect(row(lastfm, "lastfm")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await expect(
      stage.locator('[data-item-id="schema:metadata"] > [role="treeitem"]'),
    ).toHaveAttribute("aria-expanded", "false");
    expect(await schemaTableNames(lastfm)).toEqual(["artist", "scrobble"]);
    // The app's tables stay at the top, `artist` among them, apart from
    // `lastfm`'s.
    expect(await tableNames(stage)).toContain("artist");
    await expect(row(lastfm, "scrobble ")).toContainText("30,544 rows");
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/schemas", colorScheme),
    );
  });

  // A table of another schema, open: its columns and its query settings, with
  // no record picker.
  test(`data-structure/schema-table - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(
      page,
      "data-structure/schema-table",
      colorScheme,
    );
    const scrobble = stage.locator('[data-item-id="table:/lastfm/scrobble"]');
    await expect(row(scrobble, "played_at")).toBeVisible();
    await expect(row(scrobble, "Text search")).toBeVisible();
    await expect(row(scrobble, "Record picker")).toHaveCount(0);
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/schema-table", colorScheme),
    );
  });

  // A table in hand: dimmed where it is, its chip by the pointer, and the drop
  // line in the gap it would land in.
  test(`data-structure/table-drag - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "data-structure/tables", colorScheme);
    await dragTable(page, stage, "role", "artist", 0.1);
    await expect(stage.locator("[data-drag-row].opacity-50")).toHaveCount(1);
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/table-drag", colorScheme),
    );
  });

  // A table's text search, open at the app's default.
  test(`data-structure/text-search - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(
      page,
      "data-structure/text-search",
      colorScheme,
    );
    await scrollToTop(row(stage, "Query settings"));
    await expect(stage.getByLabel("Text search of track")).toContainText(
      "++#artist{name:@x}",
    );
    await expect(
      stage.getByRole("button", { name: "Reset to default" }),
    ).toBeDisabled();
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/text-search", colorScheme),
    );
  });

  // Its "?" hovered: the help, in a tooltip.
  test(`data-structure/text-search-help - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(
      page,
      "data-structure/text-search",
      colorScheme,
    );
    await scrollToTop(row(stage, "Query settings"));
    await stage.getByRole("button", { name: "Help" }).hover();
    const help = page.getByRole("tooltip");
    await expect(help).toContainText(
      "When you enter bare words into a Querydown filter for track records",
    );
    await expect(help).toHaveScreenshot(
      snapshot("data-structure/text-search-help", colorScheme),
    );
  });

  // A linked record comparison naming a column its table hasn't got.
  test(`data-structure/setting-problem - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(
      page,
      "data-structure/setting-problem",
      colorScheme,
    );
    await scrollToTop(row(stage, "Query settings"));
    await expect(stage.getByRole("alert")).toContainText("titel");
    await expect(row(stage, "Linked record comparison")).toContainText(
      "Customized",
    );
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/setting-problem", colorScheme),
    );
  });

  // A table's custom comparisons: the app's own, at its condition, and one of
  // the user's.
  test(`data-structure/custom-comparisons - ${colorScheme}`, async ({
    page,
  }) => {
    const stage = await openStory(
      page,
      "data-structure/custom-comparisons",
      colorScheme,
    );
    await scrollToTop(row(stage, "Custom comparisons"));
    await expect(row(stage, "Custom comparisons")).toContainText("2");
    await expect(stage.getByLabel("Condition of artist on track")).toHaveText(
      "++#artist{name:@x}",
    );
    await expect(row(stage, /^artist (Built-in|Customized)$/)).toContainText(
      "Built-in",
    );
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/custom-comparisons", colorScheme),
    );
  });

  // A comparison naming a column its table hasn't got.
  test(`data-structure/comparison-problem - ${colorScheme}`, async ({
    page,
  }) => {
    const stage = await openStory(
      page,
      "data-structure/comparison-problem",
      colorScheme,
    );
    await scrollToTop(row(stage, "Custom comparisons"));
    await expect(stage.getByRole("alert")).toContainText("labl");
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/comparison-problem", colorScheme),
    );
  });

  // A table's record picker, open on its sorting.
  test(`data-structure/record-picker - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(
      page,
      "data-structure/record-picker",
      colorScheme,
    );
    await scrollToTop(row(stage, "Query settings"));
    await expect(
      stage.getByLabel("Sorting of the record picker on album"),
    ).toBeVisible();
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/record-picker", colorScheme),
    );
  });
}

// ── How the tree behaves ─────────────────────────────────────────────────────

test("the arrow keys move between rows, and open and close them", async ({
  page,
}) => {
  const stage = await openStory(page, "data-structure/tables", "light");
  const tables = row(stage, "Tables");
  const album = row(stage, /^album \d/);
  const artist = row(stage, /^artist \d/);

  // The tables are in the app's order: `track`, `artist`, `album`, ….
  await tables.focus();
  await page.keyboard.press("ArrowDown");
  await expect(row(stage, /^track \d/)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(artist).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(album).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(artist).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(album).toBeFocused();

  // Right opens, then steps in; Left steps out, then closes.
  await page.keyboard.press("ArrowRight");
  await expect(album).toHaveAttribute("aria-expanded", "true");
  await expect(album).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(row(stage, "Fields")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  // The first field in the app's order (`id` is hidden), then the next.
  await expect(row(stage, "main_artists Computed")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  // A column has nothing to open, so Right leaves it where it is.
  const title = row(stage, "title Column VARCHAR");
  await expect(title).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(title).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(row(stage, "Fields")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(row(stage, "Fields")).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("ArrowLeft");
  await expect(album).toBeFocused();

  // Enter and Space open and close; End and Home go to the ends.
  await page.keyboard.press("Enter");
  await expect(album).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press(" ");
  await expect(album).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("End");
  await expect(row(stage, "Querydown prelude")).toBeFocused();
  await page.keyboard.press("Home");
  await expect(tables).toBeFocused();
});

test("a preset is a row of the tree, and Escape leaves an editor for its row", async ({
  page,
}) => {
  const stage = await openStory(page, "data-structure/field-editors", "light");
  // Down from the last field's row: past its editor, to the next row there is.
  const featured = row(stage, "featured Query");
  await featured.focus();
  await page.keyboard.press("ArrowDown");
  await expect(row(stage, "Constraints")).toBeFocused();

  // Into an editor with the pointer, and out of it with Escape.
  const filter = stage.getByLabel("Filter of featured");
  await filter.click();
  await expect(filter).toBeFocused();
  // The arrows are the text's while the caret is in it.
  await page.keyboard.press("ArrowUp");
  await expect(filter).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(featured).toBeFocused();

  // A preset's heading takes the same keys: the first of `album`'s (listed
  // after `track`), one of the app's own.
  const story = await openStory(page, "data-structure/presets", "light");
  const sorting = row(story, "Sorting presets").last();
  await sorting.focus();
  await page.keyboard.press("ArrowDown");
  const preset = story.getByRole("button", {
    name: /^artist, year Built-in/,
  });
  await expect(preset).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(preset).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("ArrowLeft");
  await expect(preset).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("ArrowLeft");
  await expect(sorting).toBeFocused();
});

test("a row with others under it sticks while they're scrolled", async ({
  page,
}) => {
  const stage = await openStory(page, "data-structure/sticky", "light");
  const tables = row(stage, "Tables");
  const track = row(stage, /^track \d/);
  // `track`'s, `album`'s and `track_tag`'s are on show.
  const settings = row(stage, "Query settings").first();
  const filters = row(stage, "Filter presets");
  await scrollToTop(filters);

  // One under the next, a row's height apart, and what was scrolled to under
  // them all rather than behind them.
  expect(await offsetIn(stage, tables)).toBe(0);
  expect(await offsetIn(stage, track)).toBe(30);
  expect(await offsetIn(stage, settings)).toBe(60);
  expect(await offsetIn(stage, filters)).toBe(90);
  // `track`'s fields above have scrolled away; the rows stuck are those the
  // filter presets are within.
  await expect(row(stage, "title Column VARCHAR").first()).not.toBeInViewport();

  // Moving up with the keyboard brings a row out from under the stack.
  // Past "Query settings" and "Constraints", to the last of the fields.
  await filters.focus();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  const lastField = row(stage, "featured Query");
  await expect(lastField).toBeFocused();
  expect(await offsetIn(stage, lastField)).toBeGreaterThanOrEqual(90);
});

test("Ctrl+Click on a row opens or closes every row beside it", async ({
  page,
}) => {
  const stage = await openStory(page, "data-structure/tables", "light");
  const tables = stage
    .getByRole("group")
    .first()
    .locator("[data-drag-row] > [role=treeitem]");
  await expect(tables).toHaveCount(10);
  await row(stage, /^track \d/).click({ modifiers: ["ControlOrMeta"] });
  for (const table of await tables.all()) {
    await expect(table).toHaveAttribute("aria-expanded", "true");
  }
  await row(stage, /^album \d/).click({ modifiers: ["ControlOrMeta"] });
  for (const table of await tables.all()) {
    await expect(table).toHaveAttribute("aria-expanded", "false");
  }
  // "Tables" itself is beside the prelude, not the tables.
  await expect(row(stage, "Tables")).toHaveAttribute("aria-expanded", "true");
});

test("what's open is still open after a reload", async ({ page }) => {
  const stage = await openStory(page, "data-structure/tables", "light");
  await row(stage, /^track \d/).click();
  await row(stage, "Fields").click();
  await row(stage, "Querydown prelude").click();
  await expect(row(stage, "title Column")).toBeVisible();

  await page.reload();
  await expect(row(stage, "title Column")).toBeVisible();
  await expect(row(stage, "Querydown prelude")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(row(stage, /^album \d/)).toHaveAttribute(
    "aria-expanded",
    "false",
  );

  // Closing everything is remembered too, rather than read as a first visit.
  await row(stage, "Querydown prelude").click();
  await row(stage, "Tables").click();
  await page.reload();
  await expect(row(stage, "Tables")).toHaveAttribute("aria-expanded", "false");
  await expect(row(stage, /^album \d/)).toHaveCount(0);
});

/** The RPC calls the harness page has made, by method. */
async function calls(page: Page, method: string) {
  return await page.evaluate(
    (m) => (window.__rpcCalls ?? []).filter((c) => c.method === m),
    method,
  );
}

test("Reset arrangement puts a table's fields back in the app's order", async ({
  page,
}) => {
  const stage = await openStory(
    page,
    "data-structure/fields-arranged",
    "light",
  );
  const reset = row(stage, "Fields").getByRole("button", {
    name: "Reset arrangement",
  });
  // The first of the fields listed under "Fields".
  const first = stage
    .locator('[data-item-id*="/fields/"] [data-tree-item]')
    .first();
  await expect(first).toContainText("file");

  await reset.click();
  await expect
    .poll(() => calls(page, "metadata.field.reset_order"))
    .toEqual([
      {
        method: "metadata.field.reset_order",
        params: { schemaName: "main", tableName: "track" },
      },
    ]);
  // The app's order, `title` first, and nothing arranged left to reset.
  await expect(first).toContainText("title");
  await expect(reset).toHaveCount(0);
});

test("a field's context menu hides it, and brings it back", async ({
  page,
}) => {
  const stage = await openStory(page, "data-structure/add-field", "light");
  const fields = row(stage, "Fields");
  const showHidden = fields.getByRole("button", { name: "Show hidden fields" });
  // The app hides six of a track's 21 fields (`id`, …).
  await expect(row(stage, "Fields 15 fields")).toBeVisible();
  await expect(showHidden).toHaveAttribute("aria-pressed", "false");

  const title = row(stage, "title Column");
  await title.click({ button: "right" });
  // Hiding is all the menu offers a column the app relies on: it's locked, so
  // editing and deleting it are there, grayed out.
  await expect(page.getByRole("menuitem")).toHaveCount(3);
  await expect(
    page.getByRole("menuitem", { name: "Edit column…" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("menuitem", { name: "Delete column…" }),
  ).toBeDisabled();
  await page.getByRole("menuitem", { name: "Hide field" }).click();
  await expect
    .poll(() => calls(page, "metadata.field.set_visible"))
    .toEqual([
      {
        method: "metadata.field.set_visible",
        params: {
          schemaName: "main",
          tableName: "track",
          field: { columnName: "title" },
          visible: false,
        },
      },
    ]);
  // It's gone from the list.
  await expect(title).toHaveCount(0);
  await expect(row(stage, "Fields 14 fields")).toBeVisible();

  // Shown, it's listed faded.
  await showHidden.click();
  await expect(showHidden).toHaveAttribute("aria-pressed", "true");
  await expect(row(stage, "Fields 21 fields")).toBeVisible();
  await expect(title.locator(".opacity-60")).toHaveCount(1);

  await title.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Un-hide field" }).click();
  await expect(title.locator(".opacity-60")).toHaveCount(0);
  // Shown is what the app has it, so the user's say goes back to the app.
  await expect
    .poll(async () => (await calls(page, "metadata.field.set_visible"))[1])
    .toEqual({
      method: "metadata.field.set_visible",
      params: {
        schemaName: "main",
        tableName: "track",
        field: { columnName: "title" },
        visible: null,
      },
    });
});

test("a contextual query's context menu renames it, and removes it", async ({
  page,
}) => {
  const stage = await openStory(page, "data-structure/fields", "light");
  const dml = async () => (await calls(page, "dml")).length;
  await row(stage, "featured Query").click({ button: "right" });
  await expect(page.getByRole("menuitem")).toHaveText([
    "Rename",
    "Hide field",
    "Remove",
  ]);

  // Renamed in place, and the row has the keyboard back.
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const name = stage.getByLabel("Name of featured");
  await expect(name).toBeFocused();
  await name.fill("guest spots");
  await name.press("Enter");
  const renamed = row(stage, "guest spots Query");
  await expect(renamed).toBeFocused();
  await expect.poll(dml).toBe(1);

  // Escape backs out of a rename.
  await renamed.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await stage.getByLabel("Name of guest spots").fill("nope");
  await page.keyboard.press("Escape");
  await expect(renamed).toBeFocused();

  // Removing asks first.
  await renamed.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Remove" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Remove “guest spots” from every track?");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(renamed).toBeVisible();

  await renamed.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Remove" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Remove" })
    .click();
  await expect(renamed).toHaveCount(0);
  await expect.poll(dml).toBe(2);
});

test("Add field adds a contextual query, and opens it on its filter", async ({
  page,
}) => {
  const stage = await openStory(page, "data-structure/add-field", "light");
  // From a closed "Fields": adding opens it, since that's where the query goes.
  const fields = row(stage, "Fields 15 fields");
  await fields.click();
  await expect(fields).toHaveAttribute("aria-expanded", "false");
  await row(stage, "Fields").getByRole("button", { name: "Add field" }).click();
  await page.getByRole("menuitem", { name: "Contextual query" }).click();
  await expect(fields).toHaveAttribute("aria-expanded", "true");

  // As in the record editor: a name to type over, then the table to list.
  const name = stage.getByLabel("Name of the new query");
  await expect(name).toBeFocused();
  await name.fill("credits by role");
  await name.press("Enter");
  await stage
    .getByTestId("provisional-query")
    .getByRole("combobox")
    .selectOption("credit");

  const added = row(stage, "credits by role Query");
  await expect(added).toHaveAttribute("aria-expanded", "true");
  await expect(row(stage, "Fields 16 fields")).toBeVisible();
  // The filter is guessed from the schema's links, and has the caret.
  const filter = stage.getByLabel("Filter of credits by role");
  await expect(filter).toContainText("track.id:@id");
  await expect(filter).toBeFocused();
  await expect
    .poll(async () => (await calls(page, "dml")).length)
    .toBeGreaterThan(0);
});

test("Add field adds a computed column, and opens it on its expression", async ({
  page,
}) => {
  const stage = await openStory(page, "data-structure/add-field", "light");
  // From a closed "Fields": adding opens it, since that's where the column
  // goes.
  const fields = row(stage, "Fields 15 fields");
  await fields.click();
  await expect(fields).toHaveAttribute("aria-expanded", "false");
  await row(stage, "Fields").getByRole("button", { name: "Add field" }).click();
  await page.getByRole("menuitem", { name: "Computed column" }).click();
  await expect(fields).toHaveAttribute("aria-expanded", "true");

  // A name to type over, which is made into one a query can say.
  const name = stage.getByLabel("Name of the new computed column");
  await expect(name).toBeFocused();
  await name.fill("release decade");
  await name.press("Enter");

  const added = row(stage, "release_decade Computed");
  await expect(added).toHaveAttribute("aria-expanded", "true");
  await expect(row(stage, "Fields 16 fields")).toBeVisible();
  expect(await calls(page, "metadata.computed_column.set")).toEqual([
    {
      method: "metadata.computed_column.set",
      params: {
        schemaName: "main",
        tableName: "track",
        name: "release_decade",
        expression: "",
      },
    },
  ]);
  // The expression has the caret, and is written as its row closes.
  const expression = stage.getByLabel("Expression of release_decade");
  await expect(expression).toBeFocused();
  await expect(stage.getByText("isn’t defined yet")).toBeVisible();
  await page.keyboard.type("album.year");
  await added.click();
  await expect
    .poll(async () =>
      (await calls(page, "metadata.computed_column.set")).at(-1),
    )
    .toEqual({
      method: "metadata.computed_column.set",
      params: {
        schemaName: "main",
        tableName: "track",
        name: "release_decade",
        expression: "album.year",
      },
    });
});

test("a computed column of the user's is renamed and removed from its menu, one of the app's only hidden", async ({
  page,
}) => {
  const stage = await openStory(
    page,
    "data-structure/computed-columns",
    "light",
  );
  // One of the app's own: its name is fixed, and it's there to stay.
  await row(stage, "year Computed").click({ button: "right" });
  await expect(page.getByRole("menuitem")).toHaveText(["Hide field"]);
  await page.keyboard.press("Escape");

  const mine = row(stage, "tag_count Computed");
  await mine.click({ button: "right" });
  await expect(page.getByRole("menuitem")).toHaveText([
    "Rename",
    "Hide field",
    "Remove",
  ]);
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const name = stage.getByLabel("Name of tag_count");
  await expect(name).toBeFocused();
  await name.fill("tag_total");
  await name.press("Enter");
  // Its row goes by the new name, still open on its expression.
  const renamed = row(stage, "tag_total Computed");
  await expect(renamed).toBeFocused();
  await expect(renamed).toHaveAttribute("aria-expanded", "true");
  await expect(stage.getByLabel("Expression of tag_total")).toHaveText(
    "#track_tag",
  );
  expect(await calls(page, "ddl")).toEqual([
    {
      method: "ddl",
      params: {
        operations: [
          {
            op: "renameComputedColumn",
            schemaName: "main",
            tableName: "track",
            name: "tag_count",
            newName: "tag_total",
          },
        ],
      },
    },
  ]);

  // Removing it is reviewed first: here, there's nothing it would break.
  await renamed.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Remove" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading")).toHaveText(
    "Remove computed column",
  );
  await expect(dialog).toContainText("Remove “tag_total” from every track?");
  await expect(dialog).toContainText("Nothing refers to it.");
  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect(renamed).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(async () => (await calls(page, "ddl")).at(-1)?.params)
    .toEqual({
      operations: [
        {
          op: "dropComputedColumn",
          schemaName: "main",
          tableName: "track",
          name: "tag_total",
        },
      ],
    });
});

test("a computed column a saved query uses is renamed after a review, which rewrites the query", async ({
  page,
}) => {
  const stage = await openStory(
    page,
    "data-structure/computed-column-in-use",
    "light",
  );
  await row(stage, "tag_count Computed").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const name = stage.getByLabel("Name of tag_count");
  await name.fill("tag_total");
  await name.press("Enter");

  // The query that shows it is listed, with what changes in it.
  const review = page.getByRole("dialog");
  await expect(review.getByRole("heading")).toHaveText(
    "Rename computed column",
  );
  await expect(review).toContainText(`Query “${SOURCES_FIXTURE[0].name}”`);
  await expect(review).toContainText("Updated: display");
  await review
    .getByRole("button", { name: /^Expand changes to Query/ })
    .click();
  await expect(review.getByText("$title $tag_total")).toBeVisible();
  expect(await calls(page, "ddl")).toEqual([]);

  await review.getByRole("button", { name: "Rename" }).click();
  await expect(review).toHaveCount(0);
  await expect(row(stage, "tag_total Computed")).toBeFocused();
  const [call] = await calls(page, "ddl");
  expect(call?.params).toEqual({
    operations: [
      {
        op: "renameComputedColumn",
        schemaName: "main",
        tableName: "track",
        name: "tag_count",
        newName: "tag_total",
      },
    ],
    rewrites: [
      {
        kind: "queryDefinition",
        id: SOURCES_FIXTURE[0].id,
        definition: expect.stringContaining("$title $tag_total"),
      },
    ],
  });
});

test("one of the app's computed columns takes the user's expression, and is reset", async ({
  page,
}) => {
  const stage = await openStory(
    page,
    "data-structure/computed-columns",
    "light",
  );
  const lastPlay = row(stage, "last_play Computed");
  const editor = stage
    .getByTestId("computed-column-editor")
    .filter({ has: page.getByLabel("Expression of last_play") });
  const expression = editor.getByLabel("Expression of last_play");
  // "Reset to default" is in the editor's ⋮.
  const reset = async () => {
    await editor.getByRole("button", { name: "Input options" }).click();
    return page.getByRole("menuitem", { name: "Reset to default" });
  };
  await expect(lastPlay).toContainText("Built-in");
  await expect(await reset()).toBeDisabled();
  await page.keyboard.press("Escape");

  await expression.fill("#play.timestamp%min");
  await expect(lastPlay).toContainText("Customized");
  await expect(await reset()).toBeEnabled();
  await page.keyboard.press("Escape");
  // Left blank, the app's expression is the one in force again.
  await expression.fill("");
  await expect(lastPlay).toContainText("Built-in");
  await expect(editor.getByText("Blank: the default is used.")).toBeVisible();

  // Reset goes straight out, and the app's own expression is back on show.
  await (await reset()).click();
  await expect(expression).toHaveText("#play.timestamp%max");
  await expect(await reset()).toBeDisabled();
  await expect
    .poll(async () =>
      (await calls(page, "metadata.computed_column.set")).at(-1),
    )
    .toEqual({
      method: "metadata.computed_column.set",
      params: {
        schemaName: "main",
        tableName: "track",
        name: "last_play",
        expression: null,
      },
    });
});

test("a custom comparison is added, renamed and removed, one of the app's only reset", async ({
  page,
}) => {
  const stage = await openStory(
    page,
    "data-structure/custom-comparisons",
    "light",
  );
  // One of the app's own: its name is fixed, and it's there to stay.
  await row(stage, /^artist (Built-in|Customized)$/).click({ button: "right" });
  await expect(page.getByRole("menuitem")).toHaveCount(0);

  const list = row(stage, "Custom comparisons");
  await list
    .getByRole("button", { name: "New custom comparison for track" })
    .click();
  const name = stage.getByLabel("Name of the new custom comparison");
  await expect(name).toBeFocused();
  await name.fill("by label");
  await name.press("Enter");
  const added = row(stage, "by_label");
  await expect(added).toHaveAttribute("aria-expanded", "true");
  await expect(list).toContainText("3");
  const condition = stage.getByLabel("Condition of by_label on track");
  await expect(condition).toBeFocused();
  await expect(
    stage.getByText("Blank: by_label isn’t defined yet."),
  ).toBeVisible();
  await page.keyboard.type("album.title:@x");
  await added.click();
  await expect
    .poll(async () =>
      (await calls(page, "metadata.custom_comparison.set")).at(-1),
    )
    .toEqual({
      method: "metadata.custom_comparison.set",
      params: {
        schemaName: "main",
        tableName: "track",
        name: "by_label",
        expression: "album.title:@x",
      },
    });

  await added.click({ button: "right" });
  await expect(page.getByRole("menuitem")).toHaveText(["Rename", "Remove"]);
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const rename = stage.getByLabel("Name of by_label");
  await rename.fill("label");
  await rename.press("Enter");
  const renamed = row(stage, "label");
  await expect(renamed).toBeFocused();
  expect(await calls(page, "ddl")).toEqual([
    {
      method: "ddl",
      params: {
        operations: [
          {
            op: "renameCustomComparison",
            schemaName: "main",
            tableName: "track",
            name: "by_label",
            newName: "label",
          },
        ],
      },
    },
  ]);

  await renamed.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Remove" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Remove “label” from track?");
  await expect(dialog).toContainText("Nothing refers to it.");
  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect(renamed).toHaveCount(0);
  await expect
    .poll(async () => (await calls(page, "ddl")).at(-1)?.params)
    .toEqual({
      operations: [
        {
          op: "dropCustomComparison",
          schemaName: "main",
          tableName: "track",
          name: "label",
        },
      ],
    });

  // The app's own takes the user's condition, and is reset.
  const artist = stage.getByLabel("Condition of artist on track");
  const reset = stage.getByRole("button", { name: "Reset to default" });
  await expect(reset).toBeDisabled();
  await artist.fill("++#artist{name:=@x}");
  await expect(row(stage, /^artist (Built-in|Customized)$/)).toContainText(
    "Customized",
  );
  await reset.click();
  await expect(artist).toHaveText("++#artist{name:@x}");
  await expect(row(stage, /^artist (Built-in|Customized)$/)).toContainText(
    "Built-in",
  );
});

test('each setting\'s "?" shows its help on hover, naming the table', async ({
  page,
}) => {
  const stage = await openStory(
    page,
    "data-structure/custom-comparisons",
    "light",
  );
  const tooltip = page.getByRole("tooltip");
  // The "?" in the editor under an item's row: the row's parent is the item.
  const helpUnder = (item: string) =>
    row(stage, item)
      .locator("..")
      .getByRole("button", { name: "Help" })
      .first();

  for (const [item, text] of [
    ["Linked record comparison", "comparisons in the other table"],
    ["Record picker", "When selecting a track record"],
  ] as const) {
    await row(stage, item).click();
    await helpUnder(item).hover();
    await expect(tooltip).toContainText(text);
    await page.mouse.move(0, 0);
    await expect(tooltip).toHaveCount(0);
  }
  await helpUnder("album_title").hover();
  await expect(tooltip).toContainText(
    "When a Querydown filter for track records compares album_title",
  );
});

test("a related-records field's Querydown is written, and restored", async ({
  page,
}) => {
  const stage = await openStory(page, "data-structure/field-editors", "light");
  const editor = stage.getByTestId("field-query-editor").filter({
    hasNot: page.getByRole("button", { name: "Filter", exact: true }),
  });
  const sorting = editor.getByLabel("Sorting of plays");
  const restore = page.getByRole("menuitem", { name: "Restore default" });
  const openOptions = () =>
    editor.getByRole("button", { name: "Input options" }).click();
  const generated = await sorting.textContent();

  await sorting.fill("\\\\timestamp");
  await openOptions();
  await expect(restore).toBeEnabled();
  await page.keyboard.press("Escape");
  // Written once the user leaves the editor, without waiting for the app to
  // go quiet.
  await editor.getByRole("button", { name: "Display" }).click();
  await expect(editor.getByLabel("Display of plays")).toBeVisible();
  await row(stage, "plays Related").click();
  await expect
    .poll(() => calls(page, "metadata.field.set_sorting"))
    .toEqual([
      {
        method: "metadata.field.set_sorting",
        params: {
          schemaName: "main",
          tableName: "track",
          field: {
            multiLink: { relatedTableName: "play", fkColumnName: "track" },
          },
          sorting: "\\\\timestamp",
        },
      },
    ]);

  await row(stage, "plays Related").click();
  await openOptions();
  await restore.click();
  await expect(sorting).toHaveText(generated ?? "");
  await openOptions();
  await expect(restore).toBeDisabled();
});

test("a table's context menu hides it, and brings it back", async ({
  page,
}) => {
  const stage = await openStory(page, "data-structure/tables", "light");
  const tables = row(stage, "Tables");
  const showHidden = tables.getByRole("button", { name: "Show hidden tables" });
  await expect(showHidden).toHaveCount(0);

  const role = row(stage, "role ");
  await role.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Hide table" }).click();
  await expect
    .poll(() => calls(page, "metadata.table.set_visible"))
    .toEqual([
      {
        method: "metadata.table.set_visible",
        params: { schemaName: "main", tableName: "role", visible: false },
      },
    ]);
  await expect(role).toHaveCount(0);
  await expect(row(stage, "Tables 9 tables")).toBeVisible();

  // The toggle is about what's listed under the row: closed, it's gone.
  await tables.click();
  await expect(showHidden).toHaveCount(0);
  await tables.click();
  await expect(showHidden).toHaveCount(1);

  await showHidden.click();
  await expect(role.locator(".opacity-60")).toHaveCount(1);
  await role.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Un-hide table" }).click();
  await expect(role.locator(".opacity-60")).toHaveCount(0);
  await expect(showHidden).toHaveCount(0);
});

test("a table dropped in a new place moves there, and is written", async ({
  page,
}) => {
  const stage = await openStory(page, "data-structure/tables", "light");
  const before = await tableNames(stage);
  // The app's order.
  expect(before.slice(0, 3)).toEqual(["track", "artist", "album"]);

  await dragTable(page, stage, "role", "artist", 0.1);
  // Nothing moves until it's dropped.
  expect(await tableNames(stage)).toEqual(before);
  await page.mouse.up();

  const after = before.filter((name) => name !== "role");
  after.splice(1, 0, "role");
  await expect.poll(() => tableNames(stage)).toEqual(after);
  const writes = await calls(page, "metadata.table.set_order");
  expect(writes).toHaveLength(1);
  // The first move writes every table's key, the app's for all but the one
  // moved, in the new order.
  const { orders } = writes[0].params as { orders: TableOrder[] };
  expect(orders[0]?.tableName).toBe("role");
  expect(orders.every((o) => o.schemaName === "main")).toBe(true);
  expect(byKey(orders)).toEqual(after);
  // The release's click didn't open the table.
  await expect(row(stage, "role ")).toHaveAttribute("aria-expanded", "false");
});

test("a table of another schema moves among its schema's tables alone", async ({
  page,
}) => {
  const stage = await openStory(page, "data-structure/schemas", "light");
  const lastfm = stage.locator('[data-item-id="schema:lastfm"]');
  const mainBefore = await tableNames(stage);

  await dragTable(page, lastfm, "scrobble", "artist", 0.1);
  await page.mouse.up();

  await expect
    .poll(() => schemaTableNames(lastfm))
    .toEqual(["scrobble", "artist"]);
  expect(await tableNames(stage)).toEqual(mainBefore);
  const writes = await calls(page, "metadata.table.set_order");
  expect(writes).toHaveLength(1);
  // The schema's own tables are given keys, each named by its schema. The
  // tables being arranged from then on, the app's are given the keys they
  // were listed by, so they stay where they were.
  const { orders } = writes[0].params as { orders: TableOrder[] };
  expect(orders.slice(0, 2)).toEqual([
    { schemaName: "lastfm", tableName: "scrobble", order: 1 },
    { schemaName: "lastfm", tableName: "artist", order: 2 },
  ]);
  const rest = orders.slice(2);
  expect(rest.every((o) => o.schemaName === "main")).toBe(true);
  expect(byKey(rest)).toEqual(mainBefore);
});

test("Reset arrangement puts the tables back in the app's order", async ({
  page,
}) => {
  const stage = await openStory(
    page,
    "data-structure/tables-arranged",
    "light",
  );
  const reset = row(stage, "Tables").getByRole("button", {
    name: "Reset arrangement",
  });
  expect((await tableNames(stage)).slice(0, 3)).toEqual([
    "track",
    "album",
    "artist",
  ]);

  await reset.click();
  await expect
    .poll(() => calls(page, "metadata.table.reset_order"))
    .toEqual([{ method: "metadata.table.reset_order", params: null }]);
  // The app's order, and nothing arranged left to reset. The hidden table
  // stays hidden.
  await expect
    .poll(async () => (await tableNames(stage)).slice(0, 3))
    .toEqual(["track", "artist", "album"]);
  await expect(reset).toHaveCount(0);
  await expect(row(stage, "role ").locator(".opacity-60")).toHaveCount(1);
});

test("a table is picked up by a long press, and held without a move raises its menu", async ({
  page,
}) => {
  const stage = await openStory(page, "data-structure/tables", "light");
  const before = await tableNames(stage);
  const cdp = await page.context().newCDPSession(page);
  const from = (await row(stage, "role ").boundingBox())!;
  const to = (await row(stage, "artist ").boundingBox())!;
  const x = from.x + 40;

  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x, y: from.y + from.height / 2 }],
  });
  await page.waitForTimeout(700);
  await expect(stage.locator("[data-drag-row].opacity-50")).toHaveCount(1);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ x, y: to.y + 2 }],
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  const moved = before.filter((name) => name !== "role");
  moved.splice(1, 0, "role");
  await expect.poll(() => tableNames(stage)).toEqual(moved);
  await expect(page.getByRole("menuitem")).toHaveCount(0);

  const held = (await row(stage, "track ").boundingBox())!;
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: held.x + 40, y: held.y + held.height / 2 }],
  });
  await page.waitForTimeout(700);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await expect(
    page.getByRole("menuitem", { name: "Hide table" }),
  ).toBeVisible();
  expect(await tableNames(stage)).toEqual(moved);
});

test("a text search is written once its editor closes, and reset", async ({
  page,
}) => {
  const stage = await openStory(page, "data-structure/text-search", "light");
  const editor = stage.getByLabel("Text search of track");
  const reset = stage.getByRole("button", { name: "Reset to default" });
  const settingRow = row(stage, "Text search");
  const defaultText = await editor.textContent();

  await editor.fill("title:@x");
  await expect(settingRow).toContainText("Customized");
  await expect(reset).toBeEnabled();
  // Written as the editor goes, without waiting for the app to go quiet.
  await settingRow.click();
  await expect
    .poll(() => calls(page, "metadata.table.set_querydown"))
    .toEqual([
      {
        method: "metadata.table.set_querydown",
        params: {
          schemaName: "main",
          tableName: "track",
          setting: "defaultTextSearch",
          text: "title:@x",
        },
      },
    ]);

  await settingRow.click();
  await reset.click();
  await expect(editor).toHaveText(defaultText ?? "");
  await expect(settingRow).toContainText("Built-in");
  await expect
    .poll(async () =>
      (await calls(page, "metadata.table.set_querydown")).at(-1),
    )
    .toMatchObject({ params: { text: null } });
});

// ── In the assembled app ─────────────────────────────────────────────────────

/** Answers the RPC route from the fixtures, recording the methods called. */
async function mockRpc(page: Page): Promise<string[]> {
  const methods: string[] = [];
  // No change stream: the app goes on without live updates at once.
  await page.route("**/api/events", (route) => route.abort());
  await page.route("**/api/rpc", async (route) => {
    const body = route.request().postDataJSON() as {
      method: string;
      id: number;
    };
    methods.push(body.method);
    const result =
      body.method === "source.list"
        ? SOURCES_FIXTURE
        : body.method === "preset.list"
          ? PRESETS_FIXTURE
          : body.method === "table.summarize"
            ? TABLE_SUMMARIES_FIXTURE
            : body.method.endsWith(".list")
              ? []
              : null;
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ jsonrpc: "2.0", result, id: body.id }),
    });
  });
  await page.route("**/api/query", (route) =>
    route.fulfill({ status: 200, contentType: "text/plain", body: "" }),
  );
  return methods;
}

// ── Changing the structure ─────────────────────────────────────────────────

for (const colorScheme of SCHEMES) {
  // What's the app's wears a lock; the user's own table, its columns and its
  // constraints wear none.
  test(`data-structure/own-table - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(
      page,
      "data-structure/own-table",
      colorScheme,
    );
    const artist = row(stage, /^artist \d/);
    const concert = row(stage, /^concert \d/);
    await expect(artist.getByTestId("lock")).toHaveCount(1);
    await expect(artist).toHaveAttribute(
      "aria-description",
      "RadioCrate relies on this table, so it can't be renamed or deleted",
    );
    await expect(concert.getByTestId("lock")).toHaveCount(0);
    await expect(concert).not.toHaveAttribute("aria-description");
    // Both of `artist`'s constraints are the app's, and neither of `concert`'s.
    await expect(row(stage, "Primary key id").getByTestId("lock")).toHaveCount(
      1,
    );
    await expect(row(stage, "Unique name").getByTestId("lock")).toHaveCount(1);
    await expect(
      row(stage, "Unique venue, seats").getByTestId("lock"),
    ).toHaveCount(0);
    await expect(row(stage, "headliner Column")).toBeVisible();
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/own-table", colorScheme),
    );
  });

  // A column the user added to one of the app's tables is the one field of it
  // with no lock.
  test(`data-structure/own-column - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(
      page,
      "data-structure/own-column",
      colorScheme,
    );
    await expect(row(stage, "title Column").getByTestId("lock")).toHaveCount(1);
    const mood = row(stage, "mood Column");
    await mood.scrollIntoViewIfNeeded();
    await expect(mood.getByTestId("lock")).toHaveCount(0);
    await expect(stage).toHaveScreenshot(
      snapshot("data-structure/own-column", colorScheme),
    );
  });

  test(`schema-dialog/new-table - ${colorScheme}`, async ({ page }) => {
    await openStory(page, "schema-dialog/new-table", colorScheme);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading")).toHaveText("New table");
    await expect(dialog.getByLabel("Name")).toBeFocused();
    await expect(
      dialog.getByRole("button", { name: "Create table" }),
    ).toBeDisabled();
    await expect(dialog).toHaveScreenshot(
      snapshot("schema-dialog/new-table", colorScheme),
    );
  });

  test(`schema-dialog/new-column - ${colorScheme}`, async ({ page }) => {
    await openStory(page, "schema-dialog/new-column", colorScheme);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading")).toHaveText("New column");
    await expect(dialog.getByLabel("Type")).toHaveValue("VARCHAR");
    await expect(dialog).toHaveScreenshot(
      snapshot("schema-dialog/new-column", colorScheme),
    );
  });

  test(`schema-dialog/new-column-attachment - ${colorScheme}`, async ({
    page,
  }) => {
    await openStory(page, "schema-dialog/new-column-attachment", colorScheme);
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Name").fill("poster");
    // Never a target to link to: Attachment is chosen as a type.
    await expect(
      dialog.getByLabel("Links to").getByRole("option", { name: /attachment/ }),
    ).toHaveCount(0);
    await dialog.getByLabel("Type").selectOption("Attachment");
    await expect(dialog.getByLabel("Type")).toHaveValue("attachment");
    await expect(dialog.getByLabel("Links to")).toHaveCount(0);
    await expect(dialog.getByLabel("Default")).toHaveCount(0);
    await expect(
      dialog.getByRole("checkbox", { name: "Required" }),
    ).toHaveCount(0);
    await expect(
      dialog.getByRole("button", { name: "Add column" }),
    ).toBeEnabled();
    await expect(dialog).toHaveScreenshot(
      snapshot("schema-dialog/new-column-attachment", colorScheme),
    );
  });

  test(`schema-dialog/edit-column - ${colorScheme}`, async ({ page }) => {
    await openStory(page, "schema-dialog/edit-column", colorScheme);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel("Links to")).toHaveValue("artist");
    // A link holds a key: the type is the key's.
    await expect(dialog.getByLabel("Type")).toBeDisabled();
    await expect(dialog.getByLabel("Type")).toHaveValue("UUID");
    // Nothing has changed yet, so there's nothing to save.
    await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
    await expect(dialog).toHaveScreenshot(
      snapshot("schema-dialog/edit-column", colorScheme),
    );
  });

  test(`schema-dialog/new-constraint - ${colorScheme}`, async ({ page }) => {
    await openStory(page, "schema-dialog/new-constraint", colorScheme);
    const dialog = page.getByRole("dialog");
    // The app's columns can't be constrained; the user's own can.
    await expect(
      dialog.getByRole("checkbox", { name: "title (locked)" }),
    ).toBeDisabled();
    await dialog.getByText("mood", { exact: true }).click();
    await expect(dialog.getByRole("checkbox", { name: "mood" })).toBeChecked();
    await expect(
      dialog.getByRole("option", { name: "Primary key" }),
    ).toBeDisabled();
    await expect(
      dialog.getByRole("button", { name: "Add constraint" }),
    ).toBeEnabled();
    await expect(dialog).toHaveScreenshot(
      snapshot("schema-dialog/new-constraint", colorScheme),
    );
  });

  test(`structure-change/nothing-affected - ${colorScheme}`, async ({
    page,
  }) => {
    await openStory(page, "structure-change/nothing-affected", colorScheme);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading")).toHaveText(
      "Remove computed column",
    );
    await expect(dialog).toContainText(
      "Nothing refers to it. Checked 14 pieces of saved Querydown.",
    );
    await expect(dialog.getByRole("button", { name: "Remove" })).toBeEnabled();
    await expect(dialog).toHaveScreenshot(
      snapshot("structure-change/nothing-affected", colorScheme),
    );
  });

  test(`structure-change/rename-updates - ${colorScheme}`, async ({ page }) => {
    await openStory(page, "structure-change/rename-updates", colorScheme);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading")).toHaveText("Rename column");
    await expect(dialog).toContainText(
      "Rename the column title of track to name?",
    );
    await expect(dialog).toContainText("Updated: filter and sort");
    await expect(dialog).toContainText("Your Querydown prelude");
    // A disclosure shows a line's pieces before and after.
    await dialog
      .getByRole("button", { name: /^Expand changes to Query/ })
      .click();
    await expect(dialog.getByText("name:love")).toBeVisible();
    await expect(dialog.getByRole("checkbox")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Rename" })).toBeEnabled();
    await expect(dialog).toHaveScreenshot(
      snapshot("structure-change/rename-updates", colorScheme),
    );
  });

  test(`structure-change/remove-broken - ${colorScheme}`, async ({ page }) => {
    await openStory(page, "structure-change/remove-broken", colorScheme);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading")).toHaveText("Delete column");
    await expect(
      dialog.getByRole("checkbox", { name: "Remove the computed column" }),
    ).toBeChecked();
    await expect(
      dialog.getByRole("checkbox", { name: "Delete the query" }),
    ).not.toBeChecked();
    // What the ticked removal does in turn, nested under it.
    await expect(dialog.locator("ul ul")).toContainText("Updated: display");
    await expect(dialog).toContainText("Going with it:");
    await expect(dialog).toContainText("Already not working, so not checked:");
    await expect(dialog).toContainText("1 will stop working");
    await expect(dialog.getByRole("button", { name: "Delete" })).toBeEnabled();
    await expect(dialog).toHaveScreenshot(
      snapshot("structure-change/remove-broken", colorScheme),
    );
  });

  test(`structure-change/checking - ${colorScheme}`, async ({ page }) => {
    await openStory(page, "structure-change/checking", colorScheme);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading")).toHaveText("Rename table");
    await expect(dialog).toContainText("Checking saved Querydown…");
    await expect(dialog.getByRole("button", { name: "Rename" })).toBeDisabled();
    await expect(dialog).toHaveScreenshot(
      snapshot("structure-change/checking", colorScheme),
    );
  });
}

test("a table's menu renames and deletes it, unless it's locked", async ({
  page,
}) => {
  const stage = await openStory(page, "data-structure/own-table", "light");
  await row(stage, /^artist \d/).click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "Rename table…" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("menuitem", { name: "Delete table…" }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");

  await row(stage, /^concert \d/).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename table…" }).click();
  const dialog = page.getByRole("dialog");
  const name = dialog.getByLabel("Name");
  await expect(name).toHaveValue("concert");
  // A name another table has is refused before it's asked for.
  await name.fill("artist");
  await expect(dialog).toContainText("There's a table named artist already.");
  await expect(dialog.getByRole("button", { name: "Rename" })).toBeDisabled();
  // What's typed is made a name a query can say.
  await name.fill("live show");
  await expect(dialog).toContainText("Saved as live_show");
  await dialog.getByRole("button", { name: "Rename" }).click();
  // Nothing stored names it, so it's renamed with nothing to review.
  await expect
    .poll(() => calls(page, "ddl"))
    .toEqual([
      {
        method: "ddl",
        params: {
          operations: [
            {
              op: "renameTable",
              schemaName: "main",
              tableName: "concert",
              newName: "live_show",
            },
          ],
        },
      },
    ]);
  await expect(dialog).toHaveCount(0);

  // Deleting it is reviewed, and asked for, first.
  await row(stage, /^concert \d/).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete table…" }).click();
  await expect(dialog.getByRole("heading")).toHaveText("Delete table");
  await expect(dialog).toContainText("Nothing refers to it.");
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect
    .poll(async () => (await calls(page, "ddl")).at(-1)?.params)
    .toEqual({
      operations: [
        { op: "dropTable", schemaName: "main", tableName: "concert" },
      ],
    });
  await expect(dialog).toHaveCount(0);
});

test("a column's menu edits and deletes it, and the + adds one", async ({
  page,
}) => {
  const stage = await openStory(page, "data-structure/own-table", "light");
  await row(stage, "seats Column").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Edit column…" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Default")).toHaveValue("0");
  await expect(
    dialog.getByRole("checkbox", { name: "Required" }),
  ).toBeChecked();
  // No longer required, with no default, and renamed: each its own change, in
  // an order the server can make them in.
  await dialog.getByText("Required", { exact: true }).click();
  await dialog.getByLabel("Default").fill("");
  await dialog.getByLabel("Name").fill("capacity");
  await dialog.getByRole("button", { name: "Save" }).click();
  const at = { schemaName: "main", tableName: "concert", columnName: "seats" };
  await expect
    .poll(async () => (await calls(page, "ddl")).map((c) => c.params))
    .toEqual([
      {
        operations: [
          { op: "setColumnNotNull", ...at, notNull: false },
          { op: "setColumnDefault", ...at, default: null },
          { op: "renameColumn", ...at, newName: "capacity" },
        ],
      },
    ]);

  // The "+" beside "Fields" adds a column, linked to another table.
  await row(stage, "Fields 4 fields")
    .getByRole("button", { name: "Add field" })
    .click();
  await page.getByRole("menuitem", { name: "Column…" }).click();
  await dialog.getByLabel("Name").fill("support act");
  await dialog.getByLabel("Links to").selectOption("artist");
  await dialog.getByRole("button", { name: "Add column" }).click();
  await expect
    .poll(async () => (await calls(page, "ddl")).map((c) => c.params).at(-1))
    .toEqual({
      operations: [
        {
          op: "addColumn",
          schemaName: "main",
          tableName: "concert",
          columnName: "support_act",
          dataType: null,
          notNull: false,
          default: null,
          link: { schemaName: "main", tableName: "artist" },
        },
      ],
    });
});

test("a constraint's menu removes it, unless it's locked", async ({ page }) => {
  const stage = await openStory(page, "data-structure/own-table", "light");
  await row(stage, "Unique name").click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "Remove constraint…" }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");

  await row(stage, "Unique venue, seats").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Remove constraint…" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(
    "Remove the unique constraint on venue, seats from concert?",
  );
  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect
    .poll(async () => (await calls(page, "ddl")).map((c) => c.params))
    .toEqual([
      {
        operations: [
          {
            op: "dropConstraint",
            schemaName: "main",
            tableName: "concert",
            kind: "unique",
            columns: ["venue", "seats"],
          },
        ],
      },
    ]);
});

test("Settings opens the page, which reads the statistics once and again on Refresh", async ({
  page,
}) => {
  const methods = await mockRpc(page);
  const summaries = () => methods.filter((m) => m === "table.summarize").length;
  await page.goto("/?sidebar=open&recordFixture=1");
  // Nothing asks for them until the page is open.
  await expect.poll(() => methods).toContain("preset.list");
  expect(summaries()).toBe(0);

  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("menuitem", { name: "Data structure" }).click();
  const tree = page.getByTestId("data-structure");
  await expect(page.locator("[data-tab-id]")).toHaveText(["Data structure"]);
  await expect(row(tree, "track 12,509 rows × 9 columns")).toBeVisible();
  expect(summaries()).toBe(1);

  // Coming back to the tab doesn't read them again; Refresh does.
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("menuitem", { name: "Keyboard shortcuts" }).click();
  await page.locator("[data-tab-id]", { hasText: "Data structure" }).click();
  await expect(row(tree, /^track \d/)).toBeVisible();
  expect(summaries()).toBe(1);
  await tree.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect.poll(summaries).toBe(2);
  // Refresh is a control on the row, not the row: "Tables" stays open.
  await expect(row(tree, "Tables")).toHaveAttribute("aria-expanded", "true");
});

test("the page takes over a Query presets or Querydown Prelude tab left open", async ({
  page,
}) => {
  await mockRpc(page);
  await page.addInitScript(() => {
    if (localStorage.getItem("openTabs") !== null) return;
    localStorage.setItem(
      "openTabs",
      JSON.stringify({
        version: 1,
        activeTabId: "settings:querydown-prelude",
        tabs: [{ kind: "presets" }, { kind: "prelude" }],
      }),
    );
  });
  await page.goto("/?recordFixture=1");
  await expect(page.locator("[data-tab-id]")).toHaveText(["Data structure"]);
  await expect(page.getByTestId("data-structure")).toBeVisible();
});
