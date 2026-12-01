import type { Locator, Page } from "@playwright/test";
import { test, expect, look } from "./fixtures";
import { rpcAnswered, type App } from "./support/app";

// Changing the database's structure against the real server: a table and a
// column of the user's own made, changed and deleted from the Data structure
// page and the record editor, and the app's own left alone. What the dialogs
// look like, and which operations each of them sends, is
// `tests/visual/structure.spec.ts`'s; here it's DuckDB's answer that's under
// test, and the app catching up with it.

/** The record-editor sidebar (the explorer is an `<aside>` too, so it's
 * matched on its name). */
const editorPanel = (page: Page) =>
  page.getByRole("complementary", { name: /^Edit / });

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

/** Opens the Data structure page from the Settings menu. */
async function openStructure(app: App, page: Page): Promise<Locator> {
  await app.openExplorer();
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("menuitem", { name: "Data structure" }).click();
  await expect.poll(() => app.activeTabName()).toBe("Data structure");
  return structureTree(page);
}

/** Confirms the open dialog with its `button`, and waits for the change to be
 * made and the dialog to go. The button of the review a rename or a deletion
 * raises is enabled once it has checked the saved Querydown, and a rename that
 * changes nothing goes out by itself, after the dialog that named it. */
async function confirm(page: Page, button: string): Promise<void> {
  const dialog = page.getByRole("dialog");
  const changed = rpcAnswered(page, "ddl");
  await dialog.getByRole("button", { name: button, exact: true }).click();
  expect((await changed).ok()).toBe(true);
  await expect(dialog).toHaveCount(0);
}

/** The columns of a table of `main`, in order, as the database has them. */
async function columnsOf(
  db: { query: (sql: string) => Promise<Record<string, unknown>[]> },
  table: string,
): Promise<string[]> {
  const rows = await db.query(
    `SELECT column_name || ' ' || data_type AS c FROM duckdb_columns()
     WHERE schema_name = 'main' AND table_name = '${table}' ORDER BY column_index`,
  );
  return rows.map((row) => String(row.c));
}

test("a table of the user's own is made, given a column, changed and deleted", async ({
  app,
  page,
  api,
  db,
}) => {
  // A dozen changes to the structure, each read back, and a reload, on the
  // debug server: about 90 s under four workers.
  test.setTimeout(150_000);
  const tree = await openStructure(app, page);
  const dialog = page.getByRole("dialog");

  await test.step("the app's own tables are locked", async () => {
    const track = treeRow(tree, /^track \d/);
    await expect(track.getByTestId("lock")).toHaveCount(1);
    await track.click({ button: "right" });
    await expect(
      page.getByRole("menuitem", { name: "Rename table…" }),
    ).toBeDisabled();
    await expect(
      page.getByRole("menuitem", { name: "Delete table…" }),
    ).toBeDisabled();
    await page.keyboard.press("Escape");
  });

  await test.step("make a table", async () => {
    await tree.getByRole("button", { name: "New table", exact: true }).click();
    await dialog.getByLabel("Name").fill("concert");
    await confirm(page, "Create table");
    const concert = treeRow(tree, "concert");
    // It's listed with the one column it starts with, and no lock.
    await expect(concert).toContainText("1 column");
    await expect(concert.getByTestId("lock")).toHaveCount(0);
    expect(await columnsOf(db, "concert")).toEqual(["id UUID"]);
    await look(page, "table-made");
  });

  await test.step("give it a column, linked to the app's artists", async () => {
    await treeRow(tree, "concert").click();
    const fields = treeRow(tree, "Fields");
    await fields.getByRole("button", { name: "Add field" }).click();
    await page.getByRole("menuitem", { name: "Column…" }).click();
    await dialog.getByLabel("Name").fill("venue");
    await confirm(page, "Add column");

    await fields.getByRole("button", { name: "Add field" }).click();
    await page.getByRole("menuitem", { name: "Column…" }).click();
    await dialog.getByLabel("Name").fill("headliner");
    await dialog.getByLabel("Links to").selectOption("artist");
    await confirm(page, "Add column");

    await expect(treeRow(tree, /^venue Column VARCHAR/)).toBeVisible();
    // The linked column took the type of the key it holds, and the link is
    // declared.
    await expect(treeRow(tree, /^headliner Column UUID/)).toBeVisible();
    expect(
      await db.query(
        `SELECT column_name, target_table_name FROM metadata.relationship
         WHERE table_name = 'concert'`,
      ),
    ).toEqual([{ column_name: "headliner", target_table_name: "artist" }]);
    await look(page, "columns-added");
  });

  await test.step("rename a column and require a value in it", async () => {
    await treeRow(tree, "venue").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Edit column…" }).click();
    await dialog.getByLabel("Name").fill("place");
    await dialog.getByLabel("Default").fill("'somewhere'");
    await dialog.getByText("Required", { exact: true }).click();
    await confirm(page, "Save");
    await expect(treeRow(tree, "place")).toBeVisible();
    await expect(treeRow(tree, "venue")).toHaveCount(0);
    expect(await columnsOf(db, "concert")).toEqual([
      "id UUID",
      "place VARCHAR",
      "headliner UUID",
    ]);
    const [column] = await db.query(
      `SELECT column_default AS d, is_nullable AS n FROM duckdb_columns()
       WHERE table_name = 'concert' AND column_name = 'place'`,
    );
    expect(column).toMatchObject({ d: "'somewhere'", n: false });
  });

  await test.step("a change DuckDB refuses says why, and changes nothing", async () => {
    await api.rpc("dml", {
      operations: [
        {
          operation: "insert",
          id: "c",
          table: "concert",
          values: { place: "Paradiso" },
        },
      ],
    });
    await treeRow(tree, "place").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Edit column…" }).click();
    // A link to artists holds a UUID, which "Paradiso" isn't.
    await dialog.getByLabel("Links to").selectOption("artist");
    const refused = rpcAnswered(page, "ddl");
    await dialog.getByRole("button", { name: "Save" }).click();
    await refused;
    await expect(dialog.getByRole("alert")).toContainText(
      "place couldn't be changed to UUID",
    );
    await dialog.getByRole("button", { name: "Close" }).click();
    expect(await columnsOf(db, "concert")).toContain("place VARCHAR");
  });

  await test.step("a unique constraint is added and removed", async () => {
    const constraints = treeRow(tree, "Constraints");
    await constraints.click();
    await constraints.getByRole("button", { name: "Add constraint" }).click();
    await dialog.getByText("place", { exact: true }).click();
    await confirm(page, "Add constraint");
    const unique = treeRow(tree, /^Unique place/);
    await expect(unique).toBeVisible();
    await unique.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Remove constraint…" }).click();
    await confirm(page, "Remove");
    await expect(unique).toHaveCount(0);
    // The key it was made with is still there.
    await expect(treeRow(tree, /^Primary key id/)).toBeVisible();
  });

  await test.step("it's all still there after a reload", async () => {
    await app.reload();
    await expect(treeRow(structureTree(page), "place")).toBeVisible();
  });

  await test.step("rename the table, then delete it", async () => {
    await treeRow(tree, "concert").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename table…" }).click();
    await dialog.getByLabel("Name").fill("gig");
    await confirm(page, "Rename");
    // What was open under its old name is open under its new one.
    await expect(treeRow(tree, "gig")).toHaveAttribute("aria-expanded", "true");
    await expect(treeRow(tree, "place")).toBeVisible();
    expect(await columnsOf(db, "concert")).toEqual([]);

    await treeRow(tree, "gig").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete table…" }).click();
    // The review of what saved Querydown names it, which is nothing.
    await confirm(page, "Delete");
    await expect(treeRow(tree, "gig")).toHaveCount(0);
    expect(await columnsOf(db, "gig")).toEqual([]);
    // Its link went with it.
    expect(
      await db.query(
        "SELECT * FROM metadata.relationship WHERE table_name IN ('concert', 'gig')",
      ),
    ).toEqual([]);
    await look(page, "table-deleted");
  });
});

test("a column added to tracks from the record editor holds a value, and is deleted from there", async ({
  app,
  page,
  db,
}) => {
  test.setTimeout(60_000);
  const editor = editorPanel(page);
  const dialog = page.getByRole("dialog");
  /** A field's label in the form: its handle, and where its menu is raised. */
  const label = (name: string) =>
    editor.locator("[data-form-item]", { hasText: new RegExp(`^${name}$`) });

  await app.openSource("Tracks");
  await expect.poll(() => app.grid.rowCount()).toBe(63);
  await (await app.grid.row("Lovely Rita")).openMenu();
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await expect(editor.getByRole("heading")).toHaveText("Edit track");

  await test.step("add a column from the record's menu", async () => {
    await editor.getByRole("button", { name: "Record actions" }).click();
    await page.getByRole("menuitem", { name: "Add column…" }).click();
    await dialog.getByLabel("Name").fill("mood");
    await confirm(page, "Add column");
    // The form starts over on the table as it now is.
    await expect(label("mood")).toBeVisible();
    await look(page, "column-added");
  });

  await test.step("the new column takes a value, like any other", async () => {
    // An empty value is entered from its pencil.
    await editor.getByRole("button", { name: "Edit mood" }).click();
    const mood = editor.getByRole("textbox", { name: "mood", exact: true });
    await mood.fill("sunny");
    await mood.press("Enter");
    const saved = rpcAnswered(page, "dml");
    await editor.getByRole("button", { name: "Save" }).click();
    expect((await saved).ok()).toBe(true);
    expect(
      await db.query("SELECT title FROM track WHERE mood = 'sunny'"),
    ).toEqual([{ title: "Lovely Rita" }]);
  });

  await test.step("the app's own columns can't be deleted", async () => {
    await label("title").click({ button: "right" });
    await expect(
      page.getByRole("menuitem", { name: "Delete column…" }),
    ).toBeDisabled();
    await expect(
      page.getByRole("menuitem", { name: "Edit column…" }),
    ).toBeDisabled();
    await page.keyboard.press("Escape");
  });

  await test.step("delete the column from its field's menu", async () => {
    await label("mood").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete column…" }).click();
    // The review of what saved Querydown names it, which is nothing.
    await confirm(page, "Delete");
    await expect(label("mood")).toHaveCount(0);
    await expect(label("title")).toBeVisible();
    expect(await columnsOf(db, "track")).not.toContain("mood VARCHAR");
    // The page's rows are read again, and are all still there.
    await expect.poll(() => app.grid.rowCount()).toBe(63);
  });
});

test("the server refuses to change what the app relies on, whoever asks", async ({
  api,
  db,
}) => {
  const track = { schemaName: "main", tableName: "track" };
  for (const operation of [
    { op: "dropTable", ...track },
    { op: "renameTable", ...track, newName: "song" },
    { op: "dropColumn", ...track, columnName: "title" },
    { op: "renameColumn", ...track, columnName: "title", newName: "name" },
    { op: "setColumnType", ...track, columnName: "title", dataType: "BLOB" },
    { op: "addConstraint", ...track, kind: "unique", columns: ["title"] },
    { op: "dropConstraint", ...track, kind: "primaryKey", columns: ["id"] },
  ]) {
    await expect(
      api.rpc("ddl", { operations: [operation] }),
      operation.op,
    ).rejects.toThrow(/RadioCrate relies on/);
  }
  // One refusal undoes everything asked for with it.
  await expect(
    api.rpc("ddl", {
      operations: [
        { op: "createTable", schemaName: "main", tableName: "concert" },
        { op: "dropTable", ...track },
      ],
    }),
  ).rejects.toThrow(/RadioCrate relies on the table track/);
  expect(
    await db.query(
      "SELECT table_name FROM duckdb_tables() WHERE table_name = 'concert'",
    ),
  ).toEqual([]);
  const [tracks] = await db.query("SELECT count(title) AS n FROM track");
  expect(Number(tracks.n)).toBe(63);
});
