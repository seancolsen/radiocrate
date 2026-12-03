import { test, expect, type Locator, type Page } from "@playwright/test";
import { SCHEMES, openStory, snapshot } from "./harness";

/** A window too short for the `modal/overflow` story's dialog. */
const SHORT_VIEWPORT = { width: 1280, height: 400 };

function tabHandle(page: Page, name: string): Locator {
  return page.locator("[data-tab-id]").filter({ hasText: name });
}

/** The tab bar's handles, left to right, by name. */
async function tabOrder(page: Page): Promise<string[]> {
  return page.locator("[data-tab-id]").allTextContents();
}

/** Presses on `from`'s handle and moves the mouse to `x` (a fraction of its
 * width) across `to`'s, leaving the button down. */
async function dragTab(page: Page, from: string, to: string, x: number) {
  const a = (await tabHandle(page, from).boundingBox())!;
  const b = (await tabHandle(page, to).boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * x, b.y + b.height / 2, { steps: 8 });
}

// The app's furniture, each piece on its own: the left sidebar in both of its
// layouts, the explorer that fills it, the tab bar, the settings menu with the
// log page and rebind dialog it raises,
// the client-update and failed-RPC bars and the About dialog, the now-playing bar
// and its menu,
// and the command palette.

for (const colorScheme of SCHEMES) {
  // Wide enough for a persistent column beside the content.
  test(`sidebar-left/open-persistent - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(
      page,
      "sidebar-left/open-persistent",
      colorScheme,
      { width: 1280, height: 800 },
    );
    await expect(stage).toHaveScreenshot(
      snapshot("sidebar-left/open-persistent", colorScheme),
    );
  });

  // Narrower than PERSISTENT_MIN_WIDTH: a modal drawer over the content, behind
  // a dimming scrim.
  test(`sidebar-left/open-ephemeral - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(
      page,
      "sidebar-left/open-ephemeral",
      colorScheme,
      { width: 390, height: 844 },
    );
    await expect(stage).toHaveScreenshot(
      snapshot("sidebar-left/open-ephemeral", colorScheme),
    );
  });

  // The explorer's own contents: the "Opened" list (first tab active), the
  // saved-query list under its filter, and the Settings footer.
  test(`explorer/basic - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "explorer/basic", colorScheme, {
      width: 390,
      height: 844,
    });
    await expect(stage.getByText("Workout Mix")).toBeVisible();
    await expect(stage).toHaveScreenshot(
      snapshot("explorer/basic", colorScheme),
    );
  });

  // A saved query's handle beside a new query's, which has no name yet and
  // reads "new" in gray.
  test(`tab-bar/new-query - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "tab-bar/new-query", colorScheme);
    await expect(stage.getByText("new", { exact: true })).toBeVisible();
    await expect(stage).toHaveScreenshot(
      snapshot("tab-bar/new-query", colorScheme),
    );
  });

  // A playlist tab beside a query's: its handle carries the playlist icon.
  test(`tab-bar/playlist - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "tab-bar/playlist", colorScheme);
    await expect(stage.getByText("Road Trip", { exact: true })).toBeVisible();
    await expect(stage).toHaveScreenshot(
      snapshot("tab-bar/playlist", colorScheme),
    );
  });

  // The explorer toggle hovered: its label and its shortcut, as keycaps.
  test(`tab-bar/tooltip - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "tab-bar/tooltip", colorScheme);
    await stage.getByRole("button", { name: /explorer$/ }).hover();
    await expect(page.getByTestId("tooltip")).toContainText("Ctrl+B");
    await expect(stage).toHaveScreenshot(
      snapshot("tab-bar/tooltip", colorScheme),
    );
  });

  test(`no-tabs-page/narrow - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "no-tabs-page/narrow", colorScheme);
    await expect(stage).toHaveScreenshot(
      snapshot("no-tabs-page/narrow", colorScheme),
    );
  });

  // The page a collection that's never been scanned opens to, before, during
  // and after its first scan.
  for (const story of [
    "onboarding/welcome",
    "onboarding/welcome-narrow",
    "onboarding/scanning",
    "onboarding/done",
    "onboarding/failed",
  ]) {
    test(`${story} - ${colorScheme}`, async ({ page }) => {
      const stage = await openStory(page, story, colorScheme);
      // The logo is an image of its own, which loads after the page.
      await expect(stage.locator("img")).toHaveJSProperty("complete", true);
      await expect(stage).toHaveScreenshot(snapshot(story, colorScheme));
    });
  }

  // The new query dragged over Road Trip's left half: its handle stays where
  // it is, dimmed, and the drop line stands between Lemonade and Road Trip.
  test(`tab-bar/drop-line - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "tab-bar/reorder", colorScheme);
    await dragTab(page, "new", "Road Trip", 0.25);
    await expect(stage).toHaveScreenshot(
      snapshot("tab-bar/drop-line", colorScheme),
    );
  });

  test(`settings/menu - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "settings/menu", colorScheme);
    await expect(
      page.getByRole("menuitem", { name: "Keyboard shortcuts" }),
    ).toBeVisible();
    await expect(stage).toHaveScreenshot(
      snapshot("settings/menu", colorScheme),
    );
  });

  test(`menu/columns - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "menu/columns", colorScheme);
    await expect(page.getByRole("menuitem", { name: "Delete" })).toBeVisible();
    await expect(stage).toHaveScreenshot(snapshot("menu/columns", colorScheme));
  });

  test(`settings/menu-rescanning - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(
      page,
      "settings/menu-rescanning",
      colorScheme,
    );
    await expect(
      page.getByRole("menuitem", { name: "Re-scan collection" }),
    ).toBeDisabled();
    await expect(stage).toHaveScreenshot(
      snapshot("settings/menu-rescanning", colorScheme),
    );
  });

  // The Logging page, logging, with a stretch of log.
  test(`settings/logging - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "settings/logging", colorScheme);
    await expect(
      stage.getByRole("button", { name: "Stop logging" }),
    ).toBeVisible();
    await expect(stage.getByRole("button", { name: "Copy log" })).toBeVisible();
    await expect(stage).toHaveScreenshot(
      snapshot("settings/logging", colorScheme),
    );
  });

  // Logging off and nothing logged: no Copy log or Clear log.
  test(`settings/logging-off - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "settings/logging-off", colorScheme);
    await expect(
      stage.getByRole("button", { name: "Start logging" }),
    ).toBeVisible();
    await expect(stage.getByRole("button", { name: "Copy log" })).toHaveCount(
      0,
    );
    await expect(stage.getByRole("button", { name: "Clear log" })).toHaveCount(
      0,
    );
    await expect(stage).toHaveScreenshot(
      snapshot("settings/logging-off", colorScheme),
    );
  });

  // The "?" clicked: the help in a popover, which Escape closes.
  test(`settings/logging-help - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "settings/logging-help", colorScheme);
    const help = stage.getByRole("button", { name: "About logging" });
    await help.click();
    const popover = page.getByRole("dialog", { name: "About logging" });
    await expect(popover).toContainText("Players A and B");
    await page.mouse.move(0, 0);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await expect(stage).toHaveScreenshot(
      snapshot("settings/logging-help", colorScheme),
    );
    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);
    await expect(help).toBeFocused();
  });

  // The rebind dialog, holding a chord another command already owns — so the
  // "currently bound to" warning shows too. Shot through the dialog: it renders
  // itself through a portal, outside the stage.
  test(`settings/keyboard-shortcuts/modal-assign - ${colorScheme}`, async ({
    page,
  }) => {
    await openStory(
      page,
      "settings/keyboard-shortcuts/modal-assign",
      colorScheme,
    );
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText(/Currently bound to/)).toBeVisible();
    await expect(dialog).toHaveScreenshot(
      snapshot("settings/keyboard-shortcuts/modal-assign", colorScheme),
    );
  });

  // The client-update bar in both of its notices: the dismissible "ready" one
  // over the persistent "stale" one.
  test(`update/banner - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "update/banner", colorScheme);
    await expect(
      page.getByRole("button", { name: "Reload", exact: true }),
    ).toBeVisible();
    await expect(stage).toHaveScreenshot(
      snapshot("update/banner", colorScheme),
    );
  });

  // The failed-RPC bar: a first failure over a repeated one.
  test(`error/banner - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "error/banner", colorScheme);
    await expect(stage.getByRole("alert")).toHaveCount(2);
    await expect(stage).toHaveScreenshot(snapshot("error/banner", colorScheme));
  });

  // The failed-RPC bar on a phone with an enormous message: bounded, with
  // Dismiss still on screen.
  test(`error/banner-long - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "error/banner-long", colorScheme);
    const bar = stage.getByRole("alert");
    await expect(bar.getByRole("button", { name: "Dismiss" })).toBeInViewport();
    expect((await bar.boundingBox())?.height).toBeLessThan(120);
    await expect(stage).toHaveScreenshot(
      snapshot("error/banner-long", colorScheme),
    );
  });

  // The About dialog on a mismatched pair of build ids, so the "didn't come
  // from the server that's running" verdict shows. Shot through the dialog: it
  // portals out of the stage.
  // A dialog too tall for a short viewport: its body scrolls between the
  // title row and the footer, shaded along the bottom, where there's more.
  test(`modal/overflow - ${colorScheme}`, async ({ page }) => {
    await openStory(page, "modal/overflow", colorScheme, SHORT_VIEWPORT);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Confirm" })).toBeVisible();
    await expect(dialog).toHaveScreenshot(
      snapshot("modal/overflow", colorScheme),
    );
  });

  test(`about/modal - ${colorScheme}`, async ({ page }) => {
    await openStory(page, "about/modal", colorScheme);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText(/didn’t come from the server/)).toBeVisible();
    await expect(dialog).toHaveScreenshot(snapshot("about/modal", colorScheme));
  });

  // The now-playing bar: the round play/pause button, title + artists with Next
  // and the overflow trigger at the right, and the seek timeline with elapsed and
  // remaining time beneath them.
  test(`now-playing/playing - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "now-playing/playing", colorScheme);
    await expect(page.getByTestId("now-playing")).toBeVisible();
    await expect(stage).toHaveScreenshot(
      snapshot("now-playing/playing", colorScheme),
    );
  });

  // The album's cover at the far left, before the play button, where the
  // other stories show its placeholder.
  test(`now-playing/cover - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "now-playing/cover", colorScheme);
    const cover = page.getByRole("img", { name: "Album cover" });
    await expect
      .poll(() => cover.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
    await expect(stage).toHaveScreenshot(
      snapshot("now-playing/cover", colorScheme),
    );
  });

  // The cover's context menu: enlarge it, or hide covers from the bar.
  test(`now-playing/cover-menu - ${colorScheme}`, async ({ page }) => {
    await openStory(page, "now-playing/cover-menu", colorScheme);
    await page.getByTestId("now-playing-cover").click({ button: "right" });
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem")).toHaveText([
      "View album cover",
      "Hide album cover",
    ]);
    await expect(menu).toHaveScreenshot(
      snapshot("now-playing/cover-menu", colorScheme),
    );
  });
}

// Hiding the cover from its menu writes the setting, and the bar's actions
// menu brings it back, deleting the setting again.
test("the album cover hides from its menu, and shows from the actions menu", async ({
  page,
}) => {
  await openStory(page, "now-playing/cover-menu", "light");
  const cover = page.getByTestId("now-playing-cover");
  const settingWrites = () =>
    page.evaluate(() =>
      (window.__rpcCalls ?? []).filter(
        (c) => c.method === "setting.set" || c.method === "setting.delete",
      ),
    );
  await cover.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Hide album cover" }).click();
  await expect(cover).toHaveCount(0);
  expect(await settingWrites()).toEqual([
    {
      method: "setting.set",
      params: { key: "now_playing_album_cover", value: "hidden" },
    },
  ]);

  await page.getByRole("button", { name: "Playback actions" }).click();
  await page.getByRole("menuitem", { name: "Show album cover" }).click();
  await expect(cover).toBeVisible();
  expect((await settingWrites())[1]).toEqual({
    method: "setting.delete",
    params: { key: "now_playing_album_cover" },
  });
  await page.getByRole("button", { name: "Playback actions" }).click();
  await expect(
    page.getByRole("menuitem", { name: "Show album cover" }),
  ).toHaveCount(0);
});

// With no cover to show, the menu offers to find one, for the playing track's
// album.
test("the cover's menu finds a missing cover", async ({ page }) => {
  await openStory(page, "now-playing/no-cover-menu", "light");
  await page.getByTestId("now-playing-cover").click({ button: "right" });
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
    "Find cover art…",
    "Hide album cover",
  ]);
  await page.getByRole("menuitem", { name: "Find cover art…" }).click();
  await expect(
    page.getByRole("dialog", { name: "Find cover art" }),
  ).toBeVisible();
});

for (const colorScheme of SCHEMES) {
  // A track waiting on its first bytes: the spinner ring around the play
  // button, and the downloaded stretch of the timeline.
  test(`now-playing/loading - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "now-playing/loading", colorScheme);
    await expect(page.getByTestId("now-playing")).toBeVisible();
    await expect(stage).toHaveScreenshot(
      snapshot("now-playing/loading", colorScheme),
    );
  });

  // A track that couldn't be played: the reason in the timeline's place, and
  // Retry on the play button.
  test(`now-playing/error - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "now-playing/error", colorScheme);
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(stage).toHaveScreenshot(
      snapshot("now-playing/error", colorScheme),
    );
  });

  // Its overflow menu on its own — Next / Close / Locate, the last disabled
  // because the seeded track isn't located in any result set.
  test(`now-playing/menu - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "now-playing/menu", colorScheme);
    await expect(page.getByRole("menuitem", { name: "Locate" })).toBeVisible();
    await expect(stage).toHaveScreenshot(
      snapshot("now-playing/menu", colorScheme),
    );
  });

  // The same menu with a track queued, which adds "Clear queue".
  test(`now-playing/menu-queued - ${colorScheme}`, async ({ page }) => {
    const stage = await openStory(page, "now-playing/menu-queued", colorScheme);
    await expect(
      page.getByRole("menuitem", { name: "Clear queue" }),
    ).toBeVisible();
    await expect(stage).toHaveScreenshot(
      snapshot("now-playing/menu-queued", colorScheme),
    );
  });

  // The timeline manager on a track with its intro and outro cropped off:
  // the waveform under its fixed playhead, the whole file in the strip below,
  // and the track's two markers. Shot through the dialog (it portals out of
  // the stage), once the stubbed waveform has arrived.
  test(`timeline/cropped - ${colorScheme}`, async ({ page }) => {
    await openStory(page, "timeline/cropped", colorScheme);
    const dialog = page.getByRole("dialog", { name: "Manage timeline" });
    await expect(dialog.getByText("Loading waveform…")).toBeHidden();
    await expect(dialog).toHaveScreenshot(
      snapshot("timeline/cropped", colorScheme),
    );
  });

  // A file holding three songs, the last of them just cut out of the second
  // and not saved yet: each named over its stretch of the waveform, and
  // listed below with its number and title.
  test(`timeline/tracks - ${colorScheme}`, async ({ page }) => {
    await openStory(page, "timeline/tracks", colorScheme);
    const dialog = page.getByRole("dialog", { name: "Manage timeline" });
    await expect(dialog.getByText("Loading waveform…")).toBeHidden();
    await expect(dialog).toHaveScreenshot(
      snapshot("timeline/tracks", colorScheme),
    );
  });

  // The same on a phone: everything still reachable in a narrow dialog.
  test(`timeline/phone - ${colorScheme}`, async ({ page }) => {
    await openStory(page, "timeline/phone", colorScheme, {
      width: 375,
      height: 667,
    });
    const dialog = page.getByRole("dialog", { name: "Manage timeline" });
    await expect(dialog.getByText("Loading waveform…")).toBeHidden();
    await expect(dialog).toHaveScreenshot(
      snapshot("timeline/phone", colorScheme),
    );
  });

  // The palette filtered by a typed query, which also drops the non-matching
  // commands. Shot through the dialog (it portals out of the stage).
  test(`command-palette/filtered - ${colorScheme}`, async ({ page }) => {
    await openStory(page, "command-palette/filtered", colorScheme);
    await expect(
      page.getByRole("option", { name: "Tabs: Save all unsaved tabs" }),
    ).toBeVisible();
    await expect(page.getByTestId("command-palette")).toHaveScreenshot(
      snapshot("command-palette/filtered", colorScheme),
    );
  });

  // The global search with every kind of result showing, one kind alone with
  // an artist's row slid aside, tracks searched with Querydown, and a search
  // under way. Shot through the dialog (it portals out of the stage).
  for (const story of [
    "global-search/all",
    "global-search/artist-revealed",
    "global-search/track-revealed",
    "global-search/querydown",
    "global-search/loading",
  ]) {
    test(`${story} - ${colorScheme}`, async ({ page }) => {
      await openStory(page, story, colorScheme);
      await expect(
        page.getByRole("option", { name: /The Weeknd/ }).first(),
      ).toBeVisible();
      await expect(page.getByTestId("global-search")).toHaveScreenshot(
        snapshot(story, colorScheme),
      );
    });
  }
}

test.describe("an icon-only button's tooltip", () => {
  const tooltip = (page: Page) => page.getByTestId("tooltip");

  test("says the button's name and its shortcut, to the eye and to ARIA", async ({
    page,
  }) => {
    const stage = await openStory(page, "tab-bar/tooltip", "light");
    const toggle = stage.getByRole("button", { name: /explorer$/ });
    await expect(toggle).toHaveAttribute("aria-keyshortcuts", "Control+B");
    await toggle.hover();
    await expect(tooltip(page)).toHaveText(
      `${await toggle.getAttribute("aria-label")}Ctrl+B`,
    );
    // Its text is the button's name already, so it's hidden from ARIA.
    await expect(tooltip(page)).toHaveAttribute("aria-hidden", "true");
  });

  test("hides when the button is pressed, and stays hidden", async ({
    page,
  }) => {
    const stage = await openStory(page, "tab-bar/tooltip", "light");
    const newQuery = stage.getByRole("button", { name: "New query" });
    await newQuery.hover();
    await expect(tooltip(page)).toHaveText("New queryCtrl+N");
    await page.mouse.down();
    await expect(tooltip(page)).toHaveCount(0);
    await page.mouse.up();
    await page.waitForTimeout(800);
    await expect(tooltip(page)).toHaveCount(0);
  });

  test.describe("under a finger", () => {
    test.use({ hasTouch: true });

    test("shows on touch-and-hold, lingers past the release", async ({
      page,
    }) => {
      const stage = await openStory(page, "tab-bar/tooltip", "light");
      const newQuery = stage.getByRole("button", { name: "New query" });
      const box = (await newQuery.boundingBox())!;
      const touchPoints = [
        { x: box.x + box.width / 2, y: box.y + box.height / 2 },
      ];
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints,
      });
      await expect(tooltip(page)).toHaveText("New queryCtrl+N");
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await page.waitForTimeout(300);
      await expect(tooltip(page)).toHaveCount(1);
      await expect(tooltip(page)).toHaveCount(0);
    });

    test("a quick tap shows none", async ({ page }) => {
      const stage = await openStory(page, "tab-bar/tooltip", "light");
      await stage.getByRole("button", { name: "New query" }).tap();
      await page.waitForTimeout(800);
      await expect(tooltip(page)).toHaveCount(0);
    });
  });

  test("shows at once on keyboard focus, and Escape hides it", async ({
    page,
  }) => {
    const stage = await openStory(page, "tab-bar/tooltip", "light");
    await stage.getByRole("button", { name: /explorer$/ }).focus();
    await page.keyboard.press("Tab");
    await expect(tooltip(page)).toContainText("Close Lemonade");
    await page.keyboard.press("Escape");
    await expect(tooltip(page)).toHaveCount(0);
  });
});

test.describe("dragging a tab", () => {
  const dropLine = (page: Page) =>
    page.getByTestId("tab-bar").locator("[aria-hidden=true].bg-accent");

  test.beforeEach(async ({ page }) => {
    await openStory(page, "tab-bar/reorder", "light");
  });

  test("moves it only when it's let go, without selecting it", async ({
    page,
  }) => {
    await dragTab(page, "new", "Lemonade", 0.25);
    await expect(dropLine(page)).toBeVisible();
    expect(await tabOrder(page)).toEqual(["Lemonade", "Road Trip", "new"]);
    await page.mouse.up();
    await expect(dropLine(page)).toHaveCount(0);
    expect(await tabOrder(page)).toEqual(["new", "Lemonade", "Road Trip"]);

    await dragTab(page, "new", "Road Trip", 0.75);
    await page.mouse.up();
    expect(await tabOrder(page)).toEqual(["Lemonade", "Road Trip", "new"]);

    await dragTab(page, "Lemonade", "Road Trip", 0.6);
    await page.mouse.up();
    expect(await tabOrder(page)).toEqual(["Road Trip", "Lemonade", "new"]);
    // The new query was active all along; no drag selected another tab.
    await expect(tabHandle(page, "new").locator(".bg-accent")).toBeVisible();
    await expect(
      tabHandle(page, "Lemonade").locator(".bg-accent"),
    ).toBeHidden();
  });

  test("beside the tab itself shows no line, and drops nothing", async ({
    page,
  }) => {
    await dragTab(page, "Road Trip", "Road Trip", 0.9);
    await expect(dropLine(page)).toHaveCount(0);
    await page.mouse.up();
    expect(await tabOrder(page)).toEqual(["Lemonade", "Road Trip", "new"]);
  });

  test("Escape cancels it", async ({ page }) => {
    await dragTab(page, "Lemonade", "new", 0.75);
    await expect(dropLine(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dropLine(page)).toHaveCount(0);
    await page.mouse.up();
    expect(await tabOrder(page)).toEqual(["Lemonade", "Road Trip", "new"]);
  });
});

test.describe("a modal dialog", () => {
  test("taller than the viewport, scrolls its body and keeps its title and footer in view", async ({
    page,
  }) => {
    await openStory(page, "modal/overflow", "light", SHORT_VIEWPORT);
    const dialog = page.getByRole("dialog", { name: "A long dialog" });
    const box = (await dialog.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(SHORT_VIEWPORT.height);
    await expect(
      dialog.getByRole("heading", { name: "A long dialog" }),
    ).toBeInViewport();
    await expect(
      dialog.getByRole("button", { name: "Confirm" }),
    ).toBeInViewport();

    const body = dialog.getByTestId("modal-body");
    /** Which edges are shaded: the shade after the body is the top's, then
     * the bottom's. */
    const shades = () =>
      body.evaluate((el) =>
        [...el.parentElement!.children]
          .slice(1)
          .map((shade) => getComputedStyle(shade).opacity),
      );
    await expect.poll(shades).toEqual(["0", "1"]);
    await body.evaluate((el) => el.scrollTo(0, el.scrollHeight / 2));
    await expect.poll(shades).toEqual(["1", "1"]);
    await body.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect.poll(shades).toEqual(["1", "0"]);
  });

  test("names itself, wears a ×, and keeps Tab inside it", async ({ page }) => {
    await openStory(page, "about/modal", "light");
    const dialog = page.getByRole("dialog", { name: "About RadioCrate" });
    // Focus starts on the dialog itself.
    await expect(dialog).toBeFocused();
    const close = dialog.getByRole("button", { name: "Close" });
    const logging = dialog.getByRole("button", { name: "Logging" });
    const reload = dialog.getByRole("button", { name: "Reload fresh copy" });
    const check = dialog.getByRole("button", { name: "Check for updates" });

    await page.keyboard.press("Tab");
    await expect(close).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(logging).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(reload).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(check).toBeFocused();
    // Off the end, back round to the start — never out to the page.
    await page.keyboard.press("Tab");
    await expect(close).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(check).toBeFocused();
  });
});
