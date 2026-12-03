import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { test, expect, look } from "./fixtures";
import { rpcAnswered } from "./support/app";

// What a new user sees: a server on a freshly migrated database with nothing
// scanned. It opens to the onboarding page, not the app, and the page's scan
// brings in the collection: the suite's shared copy of the sample files, which
// this database has never seen. A scan reads the files and writes only to the
// database, so the shared copy is safe.
//
// The app is set up for music before there is any: its presets for every
// table, its field and table settings and its contextual queries are built
// into the code (`src/query/builtIns/`), and a new library is seeded with
// saved queries of its tracks, albums and artists
// (`backend/src/new_library.rs`).

test.use({ library: "empty" });

/** Makes `to` a copy of the file or folder `from`, whose files are hard links
 * to the originals. */
function linkTree(from: string, to: string): void {
  if (fs.statSync(from).isDirectory()) {
    fs.mkdirSync(to, { recursive: true });
    for (const entry of fs.readdirSync(from)) {
      linkTree(path.join(from, entry), path.join(to, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.linkSync(from, to);
  }
}

/** The active page's toolbar (other tabs' pages stay mounted, hidden). */
function toolbar(page: Page) {
  return page.getByTestId("query-toolbar").filter({ visible: true });
}

/** Opens a section's options menu ("Filter options", …) from its toggle,
 * opening the section first: the ⋮ shows on an open section's toggle. */
async function openOptions(page: Page, section: "Filter" | "Sort" | "Display") {
  const input = page.getByPlaceholder(section).filter({ visible: true });
  if ((await input.count()) === 0) {
    await toolbar(page)
      .getByRole("button", { name: section, exact: true })
      .click();
  }
  await toolbar(page)
    .getByRole("button", { name: `${section} options` })
    .click();
  return page.getByRole("menu");
}

test.describe("a library scanned with no music in it", () => {
  test.use({ privateCollection: true });

  test.beforeEach(async ({ app, api, server }) => {
    // The scan is the onboarding page's to start, which the next test does
    // through the page. Here it's arranged, over a collection emptied first.
    for (const entry of fs.readdirSync(server.collection)) {
      fs.rmSync(path.join(server.collection, entry), {
        recursive: true,
        force: true,
      });
    }
    await api.rpc("collection.rescan");
    await app.reload();
  });

  test("opens to its default sources, presets and tables, with no tracks", async ({
    app,
    page,
  }) => {
    await test.step("the explorer offers the seeded saved queries", async () => {
      await expect(app.sources).toMatchAriaSnapshot(`
      - tree "Sources":
        - treeitem "Tracks" [level=1]
        - treeitem "Albums" [level=1]
        - treeitem "Artists" [level=1]
    `);
      await look(page, "explorer");
    });

    await test.step("Tracks opens to no tracks", async () => {
      await app.openSource("Tracks");
      await expect(toolbar(page).getByText("0 tracks")).toBeVisible();
      await expect.poll(() => app.grid.rowCount()).toBe(0);
      expect(await app.grid.text()).toBe("\n");
      await look(page, "no-tracks");
    });

    await test.step("the grid says so", async () => {
      // The canvas paints "No results" itself; nothing in the DOM says it.
      await page.evaluate(() => document.fonts.ready);
      await expect(app.grid.canvas).toHaveScreenshot("no-tracks.png");
    });

    await test.step("the builder offers the track presets", async () => {
      await expect(await openOptions(page, "Filter")).toMatchAriaSnapshot(`
      - menu:
        - menuitemcheckbox "Custom filter" [checked] [disabled]
        - menuitemcheckbox "Good"
        - menuitemcheckbox "Great"
        - menuitemcheckbox "Not played"
        - menuitemcheckbox "Not played recently"
        - menuitem "Add new"
        - menuitem "Manage presets"
    `);
      await look(page, "filter-presets");
      await page.keyboard.press("Escape");

      // The saved query wears its table's default sort and display presets.
      await expect(await openOptions(page, "Sort")).toMatchAriaSnapshot(`
      - menu:
        - menuitemradio "Custom sort"
        - menuitemradio "Shuffle"
        - menuitemradio "Added recently"
        - menuitemradio "Artist, album, year" [checked]
        - menuitem "Add new"
        - menuitem "Manage presets"
    `);
      await page.keyboard.press("Escape");

      await expect(await openOptions(page, "Display")).toMatchAriaSnapshot(`
      - menu:
        - menuitemradio "Custom display"
        - menuitemradio "Basic" [checked]
        - menuitem "Add new"
        - menuitem "Manage presets"
    `);
      await page.keyboard.press("Escape");
    });

    await test.step("Data structure lists the library's tables, empty but for the seeded ones", async () => {
      await app.openExplorer();
      await page.getByRole("button", { name: "Settings" }).click();
      // The rows' counts land after the tables do, from `table.summarize`,
      // which reads every table and can take longer than an assertion waits
      // while other workers share the machine: wait for its answer instead.
      const summarized = rpcAnswered(page, "table.summarize", 60_000);
      await page.getByRole("menuitem", { name: "Data structure" }).click();
      await summarized;
      await expect(page.getByRole("tree", { name: "Data structure" }))
        .toMatchAriaSnapshot(`
      - tree "Data structure":
        - treeitem "Tables 30 tables New table Refresh" [expanded] [level=1]:
          - group:
            - treeitem "track 0 rows × 9 columns Open all tracks in new tab" [level=2]
            - treeitem "artist 0 rows × 2 columns Open all artists in new tab" [level=2]
            - treeitem "album 0 rows × 4 columns Open all albums in new tab" [level=2]
            - treeitem "credit 0 rows × 4 columns Open all credits in new tab" [level=2]
            - treeitem "role 3 rows × 2 columns Open all roles in new tab" [level=2]
            - treeitem "tag 0 rows × 2 columns Open all tags in new tab" [level=2]
            - treeitem "track_tag 0 rows × 2 columns Open all track tags in new tab" [level=2]
            - treeitem "file 0 rows × 8 columns Open all files in new tab" [level=2]
            - treeitem "play 0 rows × 2 columns Open all plays in new tab" [level=2]
            - treeitem "rating 4 rows × 4 columns Open all ratings in new tab" [level=2]
            - treeitem "ignored_album 0 rows × 5 columns Open all ignored albums in new tab" [level=2]
            - treeitem "artist_ignored_album 0 rows × 2 columns Open all artist ignored albums in new tab" [level=2]
            - treeitem "app 9 tables" [level=2]
            - treeitem "meta 1 table" [level=2]
            - treeitem "metadata 6 tables" [level=2]
            - treeitem "settings 2 tables" [level=2]
        - treeitem "Querydown prelude" [level=1]
    `);
      await look(page, "data-structure");
    });
  });
});

test("a new library opens to the onboarding page, whose scan brings in the collection", async ({
  app,
  page,
  server,
}) => {
  const scanSection = page.getByRole("region", { name: "First scan" });

  await test.step("the page welcomes the user, without the app around it", async () => {
    await expect(
      page.getByRole("heading", { name: "Welcome to RadioCrate" }),
    ).toBeVisible();
    await expect(page.getByTestId("onboarding-version")).toHaveText(
      /^Version \S+/,
    );
    await expect(page.getByTestId("onboarding-music-collection")).toHaveText(
      fs.realpathSync(server.collection),
    );
    await expect(page.getByTestId("onboarding-library-data")).toHaveText(
      /[/\\]db$/,
    );
    await expect(page.getByRole("tree", { name: "Sources" })).toHaveCount(0);
    await expect(page.getByRole("tab")).toHaveCount(0);
    await look(page, "welcome");
  });

  await test.step("its theme can be changed", async () => {
    const theme = page.getByRole("radiogroup", { name: "Theme" });
    await theme.getByRole("radio", { name: "Dark" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await look(page, "dark");
    await theme.getByRole("radio", { name: "System" }).click();
    await expect(page.locator("html")).not.toHaveAttribute("data-theme");
  });

  await test.step("the scan runs to its end, and says what it found", async () => {
    await expect(
      scanSection.getByRole("checkbox", { name: "Find album covers" }),
    ).toBeChecked();
    await scanSection.getByRole("button", { name: "Scan collection" }).click();
    await expect(
      scanSection.getByRole("heading", { name: "Your library is ready" }),
    ).toBeVisible({ timeout: 30_000 });
    await expect(scanSection).toContainText("63 tracks in 6 albums");
    await look(page, "scanned");
  });

  await test.step("then the app opens on the collection", async () => {
    await scanSection
      .getByRole("button", { name: "Open your library" })
      .click();
    await app.ready();
    await expect(app.sources).toMatchAriaSnapshot(`
      - tree "Sources":
        - treeitem "Tracks" [level=1]
        - treeitem "Albums" [level=1]
        - treeitem "Artists" [level=1]
    `);
    await app.openSource("Tracks");
    await expect(toolbar(page).getByText("63 tracks")).toBeVisible();
    await expect.poll(() => app.grid.rowCount()).toBe(63);
    // In a dependable order, Tracks' default sort ("Artist, album, year"),
    // which goes by nothing the scan doesn't bring in: ratings and plays come
    // only from the sample library's generator, which this database has never
    // run.
    await expect
      .poll(() => app.grid.text(1))
      .toMatch(/^Fleetwood Mac\tSecond Hand News\t/);
    expect(await app.grid.text()).toMatchSnapshot(
      "tracks-after-first-scan.txt",
    );
    await look(page, "tracks");
    await app.openSource("Albums");
    await expect(toolbar(page).getByText("6 albums")).toBeVisible();
    await look(page, "albums");
  });

  await test.step("and from then on the app opens at once", async () => {
    await app.reload();
    await expect(
      page.getByRole("heading", { name: "Welcome to RadioCrate" }),
    ).toHaveCount(0);
    await expect(toolbar(page).getByText("6 albums")).toBeVisible();
  });
});

test("a scan without album covers keeps to that from then on", async ({
  app,
  page,
  db,
}) => {
  const scanSection = page.getByRole("region", { name: "First scan" });
  // The box is drawn over the input, so it's the label that's clicked.
  const covers = scanSection.getByRole("checkbox", {
    name: "Find album covers",
  });
  await scanSection.getByText("Find album covers").click();
  await expect(covers).not.toBeChecked();
  await scanSection.getByRole("button", { name: "Scan collection" }).click();
  await expect(
    scanSection.getByRole("heading", { name: "Your library is ready" }),
  ).toBeVisible({ timeout: 30_000 });

  // The covers aren't anything the onboarding page shows.
  expect(
    await db.value("SELECT count(*) FROM album WHERE cover IS NOT NULL"),
  ).toBe(0n);
  expect(
    await db.value(
      "SELECT value FROM settings.settings WHERE key = 'scan_album_covers'",
    ),
  ).toBe("skip");

  await scanSection.getByRole("button", { name: "Open your library" }).click();
  await app.ready();
  await app.openSource("Albums");
  await expect(toolbar(page).getByText("6 albums")).toBeVisible();
});

test.describe("a scan under way", () => {
  test.use({ privateCollection: true });

  test("is picked up again by the page after a reload, which forgets what the browser remembered", async ({
    app,
    page,
    server,
  }) => {
    // Enough music that the scan is still going once the page is back:
    // copies of the collection, as links to its files.
    const originals = fs.readdirSync(server.collection);
    for (let i = 0; i < 250; i++) {
      for (const entry of originals) {
        linkTree(
          path.join(server.collection, entry),
          path.join(server.collection, `copy-${i}`, entry),
        );
      }
    }
    const scanSection = page.getByRole("region", { name: "First scan" });
    const theme = page.getByRole("radiogroup", { name: "Theme" });

    await theme.getByRole("radio", { name: "Dark" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await scanSection.getByRole("button", { name: "Scan collection" }).click();
    await expect(
      scanSection.getByRole("progressbar", { name: "Scan progress" }),
    ).toBeVisible();

    // Back on the page, which follows the scan rather than offering another,
    // and has forgotten the theme: a new library starts with nothing the
    // browser remembered.
    await app.reload();
    await expect(
      scanSection.getByRole("progressbar", { name: "Scan progress" }),
    ).toBeVisible();
    await expect(theme.getByRole("radio", { name: "System" })).toBeChecked();
    await expect(page.locator("html")).not.toHaveAttribute("data-theme");
    await look(page, "picked-up");

    await expect(
      scanSection.getByRole("heading", { name: "Your library is ready" }),
    ).toBeVisible({ timeout: 60_000 });
  });
});
