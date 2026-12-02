import { expect, test, type Locator, type Page } from "@playwright/test";
import { SCHEMES, openStory, snapshot } from "./harness";

// The explorer's tree of saved sources (the `explorer/tree` story: "Favorites"
// open, holding Lemonade and a closed "Road trip"; then Deep Cuts and an empty
// "Archive" at the top level): its looks — folders, the filter, a rename, the
// "+" menu and the two drop indicators — and what its controls and drags do.

/** The explorer's tree rows, top to bottom, as "depth:name". */
async function treeRows(page: Page): Promise<string[]> {
  return page
    .getByRole("tree", { name: "Sources" })
    .getByRole("treeitem")
    .evaluateAll((rows) =>
      rows.map(
        (r) =>
          `${Number(r.getAttribute("aria-level")) - 1}:${r.textContent ?? ""}`,
      ),
    );
}

function treeRow(page: Page, name: string): Locator {
  return page
    .getByRole("tree", { name: "Sources" })
    .getByRole("treeitem", { name, exact: true });
}

/** Presses on `from`'s row and moves the mouse to `(x, y)` within `to`'s row —
 * `x` from its left edge in px, `y` as a fraction of its height — leaving the
 * button down. */
async function dragOver(
  page: Page,
  from: string,
  to: string,
  x: number,
  y: number,
) {
  const a = (await treeRow(page, from).boundingBox())!;
  const b = (await treeRow(page, to).boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + x, b.y + b.height * y, { steps: 8 });
}

for (const colorScheme of SCHEMES) {
  for (const story of ["explorer/tree", "explorer/folder-rename"]) {
    test(`${story} - ${colorScheme}`, async ({ page }) => {
      const stage = await openStory(page, story, colorScheme);
      await expect(
        stage.getByText("Deep Cuts").or(stage.getByText("Workout Mix")).first(),
      ).toBeVisible();
      await expect(stage).toHaveScreenshot(snapshot(story, colorScheme));
    });
  }

  test(`explorer/tree-actions-menu - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "explorer/tree", colorScheme);
    await page.getByRole("button", { name: "Source list actions" }).click();
    await expect(
      page.getByRole("menuitem", { name: "Add folder" }),
    ).toBeVisible();
    await expect(stage).toHaveScreenshot(
      snapshot("explorer/tree-actions-menu", colorScheme),
    );
  });

  // Between "Road trip" and "Deep Cuts", pointer to the right: the line is
  // indented one level, into "Favorites" after "Road trip".
  test(`explorer/tree-drop-between - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "explorer/tree", colorScheme);
    await dragOver(page, "Archive", "Road trip", 150, 0.9);
    await expect(stage).toHaveScreenshot(
      snapshot("explorer/tree-drop-between", colorScheme),
    );
  });

  test(`explorer/tree-drop-into - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "explorer/tree", colorScheme);
    await dragOver(page, "Deep Cuts", "Archive", 60, 0.5);
    await expect(stage).toHaveScreenshot(
      snapshot("explorer/tree-drop-into", colorScheme),
    );
  });

  // Result rows dragged over the "Road Trip" playlist (the drag itself is
  // `rowDrag.spec.ts`'s).
  test(`explorer/tracks-drop - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "explorer/tracks-drop", colorScheme);
    await expect(treeRow(page, "Road Trip")).toBeVisible();
    await expect(stage).toHaveScreenshot(
      snapshot("explorer/tracks-drop", colorScheme),
    );
  });
}

test.describe("the query tree", () => {
  // Narrow enough for the "Opened" list, which is how these see what they open.
  test.beforeEach(async ({ page }) => {
    await openStory(page, "explorer/tree", "light", {
      width: 480,
      height: 900,
    });
  });

  test("clicking a folder, or its chevron, opens and closes it", async ({
    page,
  }) => {
    await treeRow(page, "Road trip").click();
    expect(await treeRows(page)).toContain("2:Workout Mix");
    await page.getByRole("button", { name: "Collapse Road trip" }).click();
    expect(await treeRows(page)).not.toContain("2:Workout Mix");
    await page.getByRole("button", { name: "Expand Road trip" }).click();
    expect(await treeRows(page)).toContain("2:Workout Mix");
    await page.getByRole("button", { name: "Collapse Favorites" }).click();
    expect(await treeRows(page)).toEqual([
      "0:Favorites",
      "0:Deep Cuts",
      "0:Archive",
    ]);
  });

  test("double-clicking a folder renames it in place", async ({ page }) => {
    await treeRow(page, "Archive").dblclick();
    const field = page.getByRole("textbox", { name: "Folder name" });
    await expect(field).toBeFocused();
    await field.fill("Old stuff");
    await field.press("Enter");
    await expect(treeRow(page, "Old stuff")).toBeVisible();

    // Escape abandons an edit.
    await treeRow(page, "Old stuff").dblclick();
    await field.fill("Nope");
    await field.press("Escape");
    await expect(treeRow(page, "Old stuff")).toBeVisible();
  });

  test("the actions menu adds a folder at the top, open and ready to name", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Source list actions" }).click();
    await page.getByRole("menuitem", { name: "Add folder" }).click();
    const field = page.getByRole("textbox", { name: "Folder name" });
    await expect(field).toBeFocused();
    await field.fill("Mixes");
    await field.press("Enter");
    expect((await treeRows(page))[0]).toBe("0:Mixes");
    await expect(treeRow(page, "Mixes")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  test("the actions menu names a new query at the top, then saves and opens it", async ({
    page,
  }) => {
    const before = await treeRows(page);
    await page.getByRole("button", { name: "Source list actions" }).click();
    await page.getByRole("menuitem", { name: "Add query" }).click();
    // A name field where it will be saved, and nothing opened yet.
    const field = page.getByRole("textbox", { name: "New query name" });
    await expect(field).toBeFocused();
    expect(await treeRows(page)).toEqual(["0:", ...before]);
    await expect(page.getByRole("heading", { name: "Opened" })).toBeHidden();

    await field.fill("Late Night");
    await field.press("Enter");
    // Saved, under its name, at the top — and open.
    expect(await treeRows(page)).toEqual(["0:Late Night", ...before]);
    await expect(page.getByRole("heading", { name: "Opened" })).toBeVisible();
    await expect(page.getByText("Late Night", { exact: true })).toHaveCount(2);
  });

  test("Escape, or no name, adds no query", async ({ page }) => {
    const before = await treeRows(page);
    await page.getByRole("button", { name: "Source list actions" }).click();
    await page.getByRole("menuitem", { name: "Add query" }).click();
    const field = page.getByRole("textbox", { name: "New query name" });
    await field.fill("Nope");
    await field.press("Escape");
    expect(await treeRows(page)).toEqual(before);

    await page.getByRole("button", { name: "Source list actions" }).click();
    await page.getByRole("menuitem", { name: "Add query" }).click();
    await field.press("Enter");
    expect(await treeRows(page)).toEqual(before);
    await expect(page.getByRole("heading", { name: "Opened" })).toBeHidden();
  });

  test("the actions menu adds a playlist at the top, saved and up for renaming", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Source list actions" }).click();
    await page.getByRole("menuitem", { name: "Add playlist" }).click();
    // Saved as it's made: named for the moment, at the top of the tree, with
    // its name up for editing. It isn't opened, since it's empty.
    const field = page.getByRole("textbox", { name: "Playlist name" });
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    await field.fill("Road Trip 2");
    await field.press("Enter");
    await expect
      .poll(async () => (await treeRows(page))[0])
      .toBe("0:Road Trip 2");
    await expect(page.getByRole("heading", { name: "Opened" })).toBeHidden();
  });

  test("the actions menu collapses every folder, offered only while one is open", async ({
    page,
  }) => {
    await treeRow(page, "Road trip").click();
    expect(await treeRows(page)).toContain("2:Workout Mix");
    await page.getByRole("button", { name: "Source list actions" }).click();
    await page.getByRole("menuitem", { name: "Collapse all" }).click();
    expect(await treeRows(page)).toEqual([
      "0:Favorites",
      "0:Deep Cuts",
      "0:Archive",
    ]);
    // Opened again, Favorites alone: Road trip stays shut.
    await treeRow(page, "Favorites").click();
    expect(await treeRows(page)).not.toContain("2:Workout Mix");
    await treeRow(page, "Favorites").click();

    await page.getByRole("button", { name: "Source list actions" }).click();
    await expect(
      page.getByRole("menuitem", { name: "Add folder" }),
    ).toBeVisible();
    await expect(
      page.getByRole("menuitem", { name: "Collapse all" }),
    ).toHaveCount(0);
  });

  test("a right-click on empty space or the heading raises the actions menu", async ({
    page,
  }) => {
    const tree = (await page
      .getByRole("tree", { name: "Sources" })
      .boundingBox())!;
    await page.mouse.click(tree.x + 40, tree.y + tree.height + 40, {
      button: "right",
    });
    await expect(
      page.getByRole("menuitem", { name: "Add folder" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);

    await page
      .getByRole("heading", { name: "Sources" })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "Collapse all" }).click();
    expect(await treeRows(page)).toEqual([
      "0:Favorites",
      "0:Deep Cuts",
      "0:Archive",
    ]);

    // A row's own menu is still the row's.
    await treeRow(page, "Archive").click({ button: "right" });
    await expect(
      page.getByRole("menuitem", { name: "Delete folder" }),
    ).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Refresh" })).toHaveCount(
      0,
    );
  });

  test("a folder's context menu names a new query inside it", async ({
    page,
  }) => {
    await treeRow(page, "Archive").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Add query" }).click();
    const field = page.getByRole("textbox", { name: "New query name" });
    await expect(field).toBeFocused();
    expect((await treeRows(page)).slice(-2)).toEqual(["0:Archive", "1:"]);
    await field.fill("Shelved");
    await field.press("Enter");
    expect((await treeRows(page)).slice(-2)).toEqual([
      "0:Archive",
      "1:Shelved",
    ]);
    await expect(page.getByRole("heading", { name: "Opened" })).toBeVisible();
  });

  test("a query's context menu renames it in place", async ({ page }) => {
    await treeRow(page, "Deep Cuts").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const field = page.getByRole("textbox", { name: "Query name" });
    await expect(field).toBeFocused();
    await field.fill("Deeper Cuts");
    await field.press("Enter");
    await expect(treeRow(page, "Deeper Cuts")).toBeVisible();
    // Renaming doesn't open it.
    await expect(page.getByText("Deeper Cuts", { exact: true })).toHaveCount(1);
  });

  test("a query's context menu duplicates it into an unsaved tab", async ({
    page,
  }) => {
    await treeRow(page, "Deep Cuts").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Duplicate" }).click();
    // The copy is open, and stays out of the tree until it's saved.
    await expect(page.getByRole("heading", { name: "Opened" })).toBeVisible();
    expect(await treeRows(page)).toHaveLength(5);
  });

  test("a query's context menu deletes it, once confirmed", async ({
    page,
  }) => {
    await treeRow(page, "Deep Cuts").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await expect(page.getByText("Delete “Deep Cuts”?")).toBeVisible();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    expect(await treeRows(page)).not.toContain("0:Deep Cuts");
  });

  test("dropping between rows places an item at the line's depth", async ({
    page,
  }) => {
    // At the far left: after "Favorites", at the top level…
    await dragOver(page, "Archive", "Road trip", 2, 0.9);
    await page.mouse.up();
    expect(await treeRows(page)).toEqual([
      "0:Favorites",
      "1:Lemonade",
      "1:Road trip",
      "0:Archive",
      "0:Deep Cuts",
    ]);
    // …further right: inside "Favorites", after "Road trip".
    await dragOver(page, "Deep Cuts", "Road trip", 150, 0.9);
    await page.mouse.up();
    expect(await treeRows(page)).toEqual([
      "0:Favorites",
      "1:Lemonade",
      "1:Road trip",
      "1:Deep Cuts",
      "0:Archive",
    ]);
  });

  test("dropping onto a folder moves an item to the top of it", async ({
    page,
  }) => {
    await dragOver(page, "Deep Cuts", "Favorites", 60, 0.5);
    await page.mouse.up();
    expect(await treeRows(page)).toEqual([
      "0:Favorites",
      "1:Deep Cuts",
      "1:Lemonade",
      "1:Road trip",
      "0:Archive",
    ]);
  });

  test("dropping into an empty folder opens it", async ({ page }) => {
    await dragOver(page, "Lemonade", "Archive", 60, 0.5);
    await page.mouse.up();
    expect(await treeRows(page)).toEqual([
      "0:Favorites",
      "1:Road trip",
      "0:Deep Cuts",
      "0:Archive",
      "1:Lemonade",
    ]);
  });

  test("a folder can't be dropped inside itself", async ({ page }) => {
    await dragOver(page, "Favorites", "Road trip", 60, 0.5);
    await page.mouse.up();
    expect(await treeRows(page)).toEqual([
      "0:Favorites",
      "1:Lemonade",
      "1:Road trip",
      "0:Deep Cuts",
      "0:Archive",
    ]);
  });

  test("a drag doesn't open the query it picked up; a click does", async ({
    page,
  }) => {
    // An opened query shows in the "Opened" list as well as in the tree.
    const deepCuts = page.getByText("Deep Cuts", { exact: true });
    await dragOver(page, "Deep Cuts", "Deep Cuts", 60, 0.1);
    await page.mouse.up();
    await expect(deepCuts).toHaveCount(1);
    await treeRow(page, "Deep Cuts").click();
    await expect(deepCuts).toHaveCount(2);
  });

  test("a touch picks a row up with a long press", async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    const touch = (
      type: "touchStart" | "touchMove" | "touchEnd",
      x?: number,
      y?: number,
    ) =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: x === undefined ? [] : [{ x, y: y! }],
      });
    const from = (await treeRow(page, "Lemonade").boundingBox())!;
    const to = (await treeRow(page, "Archive").boundingBox())!;
    await touch("touchStart", from.x + 60, from.y + from.height / 2);
    await page.waitForTimeout(700);
    for (let i = 1; i <= 8; i++) {
      const y = from.y + from.height / 2 + ((to.y - from.y) * i) / 8;
      await touch("touchMove", to.x + 60, y);
    }
    await expect(treeRow(page, "Archive")).toHaveClass(/ring-accent/);
    await touch("touchEnd");
    expect(await treeRows(page)).toEqual([
      "0:Favorites",
      "1:Road trip",
      "0:Deep Cuts",
      "0:Archive",
      "1:Lemonade",
    ]);
  });

  test("a touch held and let go without a move raises the context menu", async ({
    page,
  }) => {
    const cdp = await page.context().newCDPSession(page);
    const row = (await treeRow(page, "Deep Cuts").boundingBox())!;
    const x = row.x + 60;
    const y = row.y + row.height / 2;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    await page.waitForTimeout(700);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: x + 4, y: y + 4 }],
    });
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await expect(
      page.getByRole("menuitem", { name: "Duplicate" }),
    ).toBeVisible();
    // Nothing moved, and the release didn't open the query.
    expect(await treeRows(page)).toContain("0:Deep Cuts");
    await expect(page.getByRole("heading", { name: "Opened" })).toHaveCount(0);
  });

  test("a touch that moves straight away is a scroll, not a drag", async ({
    page,
  }) => {
    const cdp = await page.context().newCDPSession(page);
    const from = (await treeRow(page, "Lemonade").boundingBox())!;
    const x = from.x + 60;
    const y = from.y + from.height / 2;
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    for (let i = 1; i <= 6; i++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x, y: y + i * 12 }],
      });
    }
    await page.waitForTimeout(700);
    await expect(page.locator(".ring-accent")).toHaveCount(0);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    expect(await treeRows(page)).toContain("1:Lemonade");
  });

  test("Escape cancels a drag", async ({ page }) => {
    await dragOver(page, "Deep Cuts", "Archive", 60, 0.5);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    expect(await treeRows(page)).toContain("0:Deep Cuts");
  });
});
