import type { Locator, Page } from "@playwright/test";
import { test, expect, look } from "./fixtures";
import type { Api, Db } from "./support/api";
import { rpcAnswered, type App } from "./support/app";
import { E2E_NOW } from "./support/paths";
import { definitionToStored } from "../../src/query/definition";

// Renaming and deleting what saved Querydown names, against the real server
// (`specs/2026-12-structure-change-codemods/spec.md`): the review the change
// raises lists what it updates and what it breaks, and confirming it sends the
// change, the rewritten records and the removals ticked in one `ddl` request.
// Here it's what the server then holds that's under test: the queries,
// presets and computed columns as they're read back, and still running. What
// the review looks like is `tests/visual/structure.spec.ts`'s, and how a plan
// is worked out, `src/query/structureChange/`'s unit tests'.
//
// The sample library's own tables and columns are locked, so each journey
// renames or deletes one of its own, made through the API.

// Each journey has a review or two and a reload or two on the debug server,
// which under four workers take it past the default 30 s: up to about 50 s.
test.describe.configure({ timeout: 90_000 });

/** The Data structure page's tree. */
const structureTree = (page: Page) =>
  page.getByRole("tree", { name: "Data structure" });

/** A row of the tree, by the first word of what it says (a table's or a
 * field's name, "Fields"), or by a pattern. */
function treeRow(tree: Locator, name: string | RegExp): Locator {
  return tree.getByRole("treeitem", {
    name: typeof name === "string" ? new RegExp(`^${name} `) : name,
  });
}

/** The review of a structure change, by its title ("Rename column"). */
const review = (page: Page, title: string): Locator =>
  page.getByRole("dialog", { name: title });

/** The record-editor sidebar (the explorer is an `<aside>` too, so it's
 * matched on its name). */
const editorPanel = (page: Page) =>
  page.getByRole("complementary", { name: /^Edit / });

/** The active page's toolbar (other tabs' pages stay mounted, hidden). */
const toolbar = (page: Page) =>
  page.getByTestId("query-toolbar").filter({ visible: true });

/** The active page's custom Querydown input for a section, by its
 * placeholder. */
const input = (page: Page, hint: "Filter" | "Display") =>
  page.getByPlaceholder(hint).filter({ visible: true });

/** Opens a section's builder from its toggle, unless it's already open. */
async function openSection(page: Page, name: "Filter" | "Display") {
  const toggle = toolbar(page).getByRole("button", { name, exact: true });
  if ((await input(page, name).count()) === 0) await toggle.click();
  await expect(input(page, name)).toBeVisible();
}

/** A tab's handle in the tab bar, by its name. */
const tabHandle = (page: Page, name: string) =>
  page.locator("[data-tab-id]", { hasText: name });

/** Opens the Data structure page from the Settings menu, with `table`'s
 * fields listed. `table` is a pattern for the table's row, whose name says
 * how big it is ("track 63 rows × 10 columns"). */
async function openFields(
  app: App,
  page: Page,
  table: RegExp = /^track \d/,
): Promise<Locator> {
  await app.openExplorer();
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("menuitem", { name: "Data structure" }).click();
  await expect.poll(() => app.activeTabName()).toBe("Data structure");
  const tree = structureTree(page);
  for (const name of [table, "Fields"]) {
    const row = treeRow(tree, name);
    if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
    await expect(row).toHaveAttribute("aria-expanded", "true");
  }
  return tree;
}

/** Waits for the review to have checked every stored piece of Querydown:
 * well within the expect timeout, at most about 2 s under four workers. Its
 * button (`button`: "Rename", "Delete", "Remove") is enabled once it has. */
async function reviewed(dialog: Locator, button: string): Promise<void> {
  await expect(
    dialog.getByRole("button", { name: button, exact: true }),
  ).toBeEnabled();
}

/** Confirms the review with its button ("Rename", "Delete", "Remove"), and
 * waits for the change to be made and the review to go. Returns what the
 * `ddl` request asked for. */
async function confirm(
  page: Page,
  title: string,
  button: string,
): Promise<{ operations: unknown[]; rewrites?: unknown[] }> {
  const dialog = review(page, title);
  await reviewed(dialog, button);
  const changed = rpcAnswered(page, "ddl");
  await dialog.getByRole("button", { name: button, exact: true }).click();
  const response = await changed;
  expect(response.ok()).toBe(true);
  await expect(dialog).toHaveCount(0);
  const body = response.request().postDataJSON() as {
    params: { operations: unknown[]; rewrites?: unknown[] };
  };
  return body.params;
}

/** Ticks one of the review's remedies, by its label, as a click on the label
 * does (the input itself is hidden under the box drawn for it). */
async function tick(dialog: Locator, label: string): Promise<void> {
  await dialog.getByText(label, { exact: true }).click();
  await expect(dialog.getByRole("checkbox", { name: label })).toBeChecked();
}

/** Adds a text column `column` to `table` of `main`. */
async function addColumn(api: Api, table: string, column: string) {
  await api.rpc("ddl", {
    operations: [
      {
        op: "addColumn",
        schemaName: "main",
        tableName: table,
        columnName: column,
        dataType: "VARCHAR",
        notNull: false,
        default: null,
        link: null,
      },
    ],
  });
}

/** Sets `column` of the tracks titled `titles` to `value`. */
async function setOnTracks(
  api: Api,
  db: Db,
  column: string,
  value: string,
  titles: readonly string[],
) {
  const operations = [];
  for (const [i, title] of titles.entries()) {
    const id = await db.value(
      `select id::text from track where title = '${title.replace(/'/g, "''")}'`,
    );
    operations.push({
      operation: "update",
      id: `u${i}`,
      table: "track",
      where: { id: String(id) },
      values: { [column]: value },
    });
  }
  await api.rpc("dml", { operations });
}

const now = () => Math.floor(E2E_NOW.getTime() / 1000);

/** Saves a builder-mode query named `name` over `base`, with custom `filter`
 * and `display` text and no sort. */
async function arrangeQuery(
  api: Api,
  name: string,
  base: string,
  sections: { filter?: string; display: string },
): Promise<void> {
  await api.rpc("query.add", {
    id: crypto.randomUUID(),
    kind: "query",
    name,
    createdAt: now(),
    modifiedAt: now(),
    lastPlay: now(),
    definition: definitionToStored({
      base,
      filter: { custom: sections.filter ?? "", presets: [] },
      sort: { custom: "" },
      display: { custom: sections.display },
    }),
    parent: null,
    position: -1,
    queryId: crypto.randomUUID(),
    playlistId: null,
  });
}

/** The stored definition of the preset named `name`. */
async function presetDefinition(api: Api, name: string): Promise<string> {
  const presets =
    await api.rpc<{ name: string; definition: string }[]>("preset.list");
  const preset = presets.find((p) => p.name === name);
  if (!preset) throw new Error(`No preset is named ${name}`);
  return preset.definition;
}

test("renaming a column updates the saved query and the preset that name it", async ({
  app,
  page,
  api,
  db,
}) => {
  await test.step("arrange: a mood column, a query and a preset using it", async () => {
    await addColumn(api, "track", "mood");
    await setOnTracks(api, db, "mood", "sunny", [
      "Lovely Rita",
      "Getting Better",
    ]);
    await arrangeQuery(api, "Sunny", "track", {
      filter: "mood:sun",
      display: "$title\n$mood",
    });
    await api.rpc("preset.add", {
      id: crypto.randomUUID(),
      name: "Rainy",
      baseTable: "track",
      section: "filter",
      definition: "mood:rain",
      filterStrategy: "querydown",
      isDefault: false,
      createdAt: now(),
      modifiedAt: now(),
    });
    await app.reload();
  });

  const tree = await openFields(app, page);
  const dialog = review(page, "Rename column");

  await test.step("the review lists both as updated", async () => {
    await treeRow(tree, "mood").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Edit column…" }).click();
    await page.getByRole("dialog").getByLabel("Name").fill("feeling");
    await page.getByRole("button", { name: "Save" }).click();
    await reviewed(dialog, "Rename");
    await expect(dialog).toMatchAriaSnapshot({
      name: "rename-column.aria.yml",
    });
    // The disclosure shows the query's pieces, before and after.
    await dialog
      .getByRole("button", { name: /^Expand changes to Query “Sunny”/ })
      .click();
    await expect(dialog.getByText("feeling:sun")).toBeVisible();
    await look(page, "review");
  });

  await test.step("confirming renames it and writes both in one request", async () => {
    const sent = await confirm(page, "Rename column", "Rename");
    expect(sent.operations).toEqual([
      expect.objectContaining({ op: "renameColumn", newName: "feeling" }),
    ]);
    expect(sent.rewrites).toHaveLength(2);
    await expect(treeRow(tree, "feeling")).toBeVisible();
    await expect(treeRow(tree, "mood")).toHaveCount(0);
  });

  await test.step("after a reload, the query names the new column, and runs", async () => {
    await app.reload();
    await app.openSource("Sunny");
    await expect.poll(() => app.grid.rowCount()).toBe(2);
    await openSection(page, "Filter");
    await expect(input(page, "Filter")).toHaveText("feeling:sun");
    await openSection(page, "Display");
    await expect(input(page, "Display")).toHaveText(/\$title\s*\$feeling/);
    await expect(toolbar(page).getByText("2 tracks")).toBeVisible();
    expect(await app.grid.text()).toMatch(/Lovely Rita\tsunny/);
    await look(page, "query-after");
  });

  await test.step("the preset names it too", async () => {
    expect(await presetDefinition(api, "Rainy")).toBe("feeling:rain");
  });
});

test("deleting a column a computed column uses can take the computed column with it", async ({
  app,
  page,
  api,
}) => {
  await test.step("arrange: a mood column, a computed column of it, and a query showing that", async () => {
    await addColumn(api, "track", "mood");
    await api.rpc("metadata.computed_column.set", {
      schemaName: "main",
      tableName: "track",
      name: "mood_again",
      expression: "mood",
    });
    await arrangeQuery(api, "Moods", "track", {
      display: "$title\n$mood_again",
    });
    await app.reload();
  });

  const tree = await openFields(app, page);
  const dialog = review(page, "Delete column");

  await test.step("the review says the computed column will stop working", async () => {
    await treeRow(tree, "mood").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete column…" }).click();
    await reviewed(dialog, "Delete");
    await expect(dialog).toContainText("Computed column track.mood_again");
    await expect(dialog).toContainText("Will stop working");
    await expect(
      dialog.getByRole("checkbox", { name: "Remove the computed column" }),
    ).not.toBeChecked();
    await expect(dialog).toContainText("1 will stop working");
    await look(page, "broken");
  });

  await test.step("ticking its removal shows the query it updates in turn", async () => {
    await tick(dialog, "Remove the computed column");
    await expect(dialog).toMatchAriaSnapshot({
      name: "delete-column-remedy.aria.yml",
    });
    await expect(dialog).not.toContainText("will stop working");
    await look(page, "remedy-ticked");
  });

  await test.step("confirming deletes the column and the computed column", async () => {
    const sent = await confirm(page, "Delete column", "Delete");
    expect(sent.operations).toEqual([
      expect.objectContaining({ op: "dropComputedColumn", name: "mood_again" }),
      expect.objectContaining({ op: "dropColumn", columnName: "mood" }),
    ]);
    await expect(treeRow(tree, "mood")).toHaveCount(0);
    await expect(treeRow(tree, "mood_again")).toHaveCount(0);
  });

  await test.step("after a reload, the query runs without it", async () => {
    await app.reload();
    await expect(treeRow(structureTree(page), "mood_again")).toHaveCount(0);
    await app.openSource("Moods");
    await expect.poll(() => app.grid.rowCount()).toBe(63);
    await openSection(page, "Display");
    await expect(input(page, "Display")).toHaveText("$title");
    expect(await app.grid.text(1)).not.toContain("\t");
    await look(page, "query-after");
  });
});

test("deleting a table a saved query is over can delete the query with it", async ({
  app,
  page,
  api,
  db,
}) => {
  await test.step("arrange: a concert table and a query of its records", async () => {
    await api.rpc("ddl", {
      operations: [
        { op: "createTable", schemaName: "main", tableName: "concert" },
      ],
    });
    await addColumn(api, "concert", "venue");
    await api.rpc("dml", {
      operations: [
        {
          operation: "insert",
          id: "c",
          table: "concert",
          values: { venue: "Paradiso" },
        },
      ],
    });
    await arrangeQuery(api, "Concerts", "concert", { display: "$venue" });
    await app.reload();
  });

  await test.step("the query is there, and runs", async () => {
    await app.openSource("Concerts");
    await expect.poll(() => app.grid.rowCount()).toBe(1);
  });

  const tree = await openFields(app, page, /^concert \d/);
  // Once its statistics are in, which the review reads its record count
  // from. They summarize every table, which the debug server's DuckDB is slow
  // at while the whole suite runs, so this wait is longer than the default.
  await expect(treeRow(tree, /^concert 1 row\b/)).toBeVisible({
    timeout: 30_000,
  });
  const dialog = review(page, "Delete table");

  await test.step("the review says the query will stop working", async () => {
    await treeRow(tree, /^concert \d/).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete table…" }).click();
    await reviewed(dialog, "Delete");
    await expect(dialog).toContainText(
      "Delete the table concert and its 1 record?",
    );
    await expect(dialog).toContainText("Query “Concerts”");
    await expect(dialog).toContainText("Will stop working");
    await tick(dialog, "Delete the query");
    await expect(dialog).not.toContainText("will stop working");
    await look(page, "review");
  });

  await test.step("confirming deletes the table and the query", async () => {
    const sent = await confirm(page, "Delete table", "Delete");
    expect(sent.rewrites).toEqual([
      expect.objectContaining({ kind: "deleteQuery" }),
    ]);
    await expect(treeRow(tree, /^concert \d/)).toHaveCount(0);
    await expect(app.source("Concerts")).toHaveCount(0);
    // Its open tab went with it.
    await expect(tabHandle(page, "Concerts")).toHaveCount(0);
    expect(
      await db.query(
        "SELECT table_name FROM duckdb_tables() WHERE table_name = 'concert'",
      ),
    ).toEqual([]);
  });

  await test.step("it stays gone after a reload", async () => {
    await app.reload();
    await app.openExplorer();
    await expect(app.source("Tracks")).toBeVisible();
    await expect(app.source("Concerts")).toHaveCount(0);
  });
});

test("an open query takes a rename without running, and a rename nothing names needs no review", async ({
  app,
  page,
  api,
  db,
}) => {
  await test.step("arrange: two columns, one named by an open query", async () => {
    await addColumn(api, "track", "mood");
    await addColumn(api, "track", "energy");
    await setOnTracks(api, db, "mood", "sunny", ["Lovely Rita"]);
    await arrangeQuery(api, "Sunny", "track", {
      filter: "mood:sun",
      display: "$title\n$mood",
    });
    await app.reload();
    await app.openSource("Sunny");
    await expect.poll(() => app.grid.rowCount()).toBe(1);
    await openSection(page, "Filter");
    await expect(input(page, "Filter")).toHaveText("mood:sun");
    await app.settled();
  });

  // From here on, any query the page sends under the new name is a run the
  // rename caused.
  const runs: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname !== "/api/query") return;
    const sql = request.postData() ?? "";
    if (sql.includes("feeling")) runs.push(sql);
  });

  const tree = await openFields(app, page);

  await test.step("rename the column the query names", async () => {
    await treeRow(tree, "mood").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Edit column…" }).click();
    await page.getByRole("dialog").getByLabel("Name").fill("feeling");
    await page.getByRole("button", { name: "Save" }).click();
    const dialog = review(page, "Rename column");
    await reviewed(dialog, "Rename");
    await expect(dialog).toContainText("Query “Sunny”");
    await confirm(page, "Rename column", "Rename");
  });

  await test.step("the open page shows the new name, unrun and marked out of date", async () => {
    await tabHandle(page, "Sunny").click();
    await expect.poll(() => app.activeTabName()).toBe("Sunny");
    await expect(input(page, "Filter")).toHaveText("feeling:sun");
    await expect
      .poll(() =>
        page.evaluate(() => {
          const s = window.__appStore;
          return s.state.pages[s.activeTabId()!]?.changedElsewhere ?? false;
        }),
      )
      .toBe(true);
    const refresh = toolbar(page).getByRole("button", { name: "Refresh" });
    // The dot on Refresh.
    await expect(refresh.locator("span[aria-hidden]")).toHaveCount(1);
    expect(runs).toEqual([]);
    await look(page, "out-of-date");
  });

  await test.step("Refresh runs it under the new name", async () => {
    await toolbar(page).getByRole("button", { name: "Refresh" }).click();
    await expect.poll(() => runs.length).toBe(1);
    await expect.poll(() => app.grid.rowCount()).toBe(1);
    expect(await app.grid.text()).toMatch(/Lovely Rita\tsunny/);
    await expect(
      toolbar(page)
        .getByRole("button", { name: "Refresh" })
        .locator("span[aria-hidden]"),
    ).toHaveCount(0);
  });

  await test.step("renaming a column nothing names is made at once", async () => {
    await tabHandle(page, "Data structure").click();
    await treeRow(tree, "energy").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Edit column…" }).click();
    await page.getByRole("dialog").getByLabel("Name").fill("vigor");
    const changed = rpcAnswered(page, "ddl");
    await page.getByRole("button", { name: "Save" }).click();
    // Nothing else is clicked: the change goes out by itself.
    const response = await changed;
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON()).toMatchObject({
      params: {
        operations: [
          { op: "renameColumn", columnName: "energy", newName: "vigor" },
        ],
      },
    });
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(treeRow(tree, "vigor")).toBeVisible();
    await expect(treeRow(tree, "energy")).toHaveCount(0);
  });
});

test("removing a computed column nothing uses says so, from the record editor", async ({
  app,
  page,
  api,
}) => {
  const editor = editorPanel(page);
  /** A field's label in the form: where its menu is raised. */
  const label = (name: string) =>
    editor.locator("[data-form-item]", { hasText: new RegExp(`^${name}$`) });

  await test.step("arrange: a computed column nothing uses", async () => {
    await api.rpc("metadata.computed_column.set", {
      schemaName: "main",
      tableName: "track",
      name: "shouted",
      expression: "title",
    });
    await app.reload();
  });

  await app.openSource("Tracks");
  await expect.poll(() => app.grid.rowCount()).toBe(63);
  await (await app.grid.row("Lovely Rita")).openMenu();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await expect(editor.getByRole("heading")).toHaveText("Edit track");
  const dialog = review(page, "Remove computed column");

  await test.step("the review says nothing refers to it", async () => {
    await label("shouted").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await reviewed(dialog, "Remove");
    await expect(dialog).toContainText("Remove “shouted” from every track?");
    await expect(dialog).toContainText(
      /Nothing refers to it\. Checked \d+ pieces of saved Querydown\./,
    );
    await expect(dialog.getByRole("checkbox")).toHaveCount(0);
    await look(page, "review");
  });

  await test.step("confirming removes it from the form", async () => {
    const sent = await confirm(page, "Remove computed column", "Remove");
    expect(sent.operations).toEqual([
      expect.objectContaining({ op: "dropComputedColumn", name: "shouted" }),
    ]);
    expect(sent.rewrites ?? []).toEqual([]);
    await expect(label("shouted")).toHaveCount(0);
    await expect(label("title")).toBeVisible();
    await app.reload();
    const computed = await api.rpc<{ name: string }[]>(
      "metadata.computed_column.list",
    );
    expect(computed.map((c) => c.name)).not.toContain("shouted");
  });
});
