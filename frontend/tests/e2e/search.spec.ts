import type { Page } from "@playwright/test";
import { test, expect, look } from "./fixtures";
import { rpcAnswered } from "./support/app";

// The global search: finding a record by its own name, from the tab bar, and
// going to it. What's under test is the real server's answer to the searches,
// each kind's on its own and without the tables' "Text search" settings, and
// where taking a result leads.

/** The search dialog. */
const dialog = (page: Page) => page.getByRole("dialog", { name: "Search" });

/** Its search box. */
const box = (page: Page) =>
  dialog(page).getByRole("combobox", {
    name: "Search artists, albums and tracks",
  });

/** Its results. */
const results = (page: Page) =>
  dialog(page).getByRole("listbox", { name: "Results" });

/** A result, by its name. */
const result = (page: Page, name: string) =>
  results(page).getByRole("option", { name, exact: false });

/** Opens the search from the tab bar and types `text` into it. */
async function search(page: Page, text: string): Promise<void> {
  await page
    .getByTestId("tab-bar")
    .getByRole("button", { name: "Search", exact: true })
    .click();
  await expect(box(page)).toBeFocused();
  await box(page).fill(text);
}

test("finds records by their own names, and opens them", async ({
  app,
  page,
}) => {
  await test.step("each kind is searched by its name alone", async () => {
    await search(page, "rain");
    // An album and two tracks, by their titles. Searched with the tracks'
    // "Text search", every track on "Purple Rain" would be found too.
    await expect(results(page)).toMatchAriaSnapshot(`
      - listbox "Results":
        - group "Albums":
          - heading "Albums"
          - option /Purple Rain Prince · 1984/
        - group "Tracks":
          - heading "Tracks"
          - option /Purple Rain Prince · Purple Rain/
          - option /Brain Damage Pink Floyd · The Dark Side of the Moon/
    `);
    await look(page, "rain");
  });

  await test.step("an album opens onto its tracks", async () => {
    await result(page, "Purple Rain Prince · 1984").click();
    await expect(dialog(page)).toBeHidden();
    await expect.poll(() => app.grid.rowCount()).toBe(9);
    await expect.poll(() => app.activeTabName()).toBe("Purple Rain: tracks");
    await look(page, "album-tracks");
  });

  await test.step("an artist slides aside to offer their albums and tracks", async () => {
    await search(page, "floyd");
    await expect(results(page)).toMatchAriaSnapshot(`
      - listbox "Results":
        - group "Artists":
          - heading "Artists"
          - option /Pink Floyd 10 tracks · 1 album/
    `);
    const artist = result(page, "Pink Floyd");
    await artist.click();
    await expect(artist).toHaveAttribute("aria-expanded", "true");
    // The first of the two actions takes focus.
    const albums = artist.getByRole("button", { name: "Show albums" });
    const tracks = artist.getByRole("button", { name: "Show tracks" });
    await expect(albums).toBeFocused();
    await look(page, "artist-revealed");
    // Escape slides it back, and the caret returns to the box.
    await page.keyboard.press("Escape");
    await expect(artist).toHaveAttribute("aria-expanded", "false");
    await expect(box(page)).toBeFocused();
    // Enter on the highlighted artist slides it aside again, and Right reaches
    // "Show tracks".
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowRight");
    await expect(tracks).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog(page)).toBeHidden();
    await expect.poll(() => app.grid.rowCount()).toBe(10);
    await expect.poll(() => app.activeTabName()).toBe("Pink Floyd: tracks");
  });
});

test("remembers which kind of result it shows", async ({ app, page }) => {
  await search(page, "the");
  await dialog(page).getByRole("radio", { name: "Track" }).click();
  // Tracks alone, under no heading: all 14 on the one page, not 10 of them.
  await expect(results(page).getByRole("heading")).toHaveCount(0);
  await expect(results(page).getByRole("option")).toHaveCount(14);
  await expect(
    results(page).getByRole("option", {
      name: "The Dark Side of the Moon Pink Floyd · 1973",
    }),
  ).toBeHidden();

  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();
  await app.reload();
  await search(page, "the");
  await expect(
    dialog(page).getByRole("radio", { name: "Track" }),
  ).toHaveAttribute("aria-checked", "true");
});

// Plays a second or two of real audio, past a seek.
test("plays a track on its own, stopping when it ends", async ({
  app,
  page,
}) => {
  await app.settled();
  test.setTimeout(60_000);
  const bar = page.getByTestId("now-playing");
  const seek = bar.getByRole("slider", { name: "Seek" });

  await page.keyboard.press("Control+K");
  await expect(box(page)).toBeFocused();
  await box(page).fill("speak");
  await expect(result(page, "Speak to Me")).toBeVisible();
  // A track can be played or queued: Enter offers both, "Play" first, and
  // Enter again plays it.
  await page.keyboard.press("Enter");
  const play = result(page, "Speak to Me").getByRole("button", {
    name: "Play",
  });
  await expect(play).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toBeHidden();

  await expect(bar.getByText("Speak to Me", { exact: true })).toBeVisible();
  await expect(bar.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect(seek).toHaveAttribute("aria-valuemax", "67");
  await look(page, "playing");

  // Played out to its end, it's logged, and nothing plays after it: with
  // nothing to go on to, the bar closes.
  const logged = rpcAnswered(page, "dml");
  const where = await seek.boundingBox();
  if (!where) throw new Error("The timeline isn't on screen");
  await seek.click({
    position: { x: where.width * 0.98, y: where.height / 2 },
  });
  expect((await logged).ok()).toBe(true);
  await expect(bar).toBeHidden();
  await look(page, "ended");
});

test("searches one kind with Querydown, and opens the results in a tab", async ({
  app,
  page,
}) => {
  await test.step("Track, then Querydown, under the prelude", async () => {
    await search(page, "");
    await dialog(page).getByRole("radio", { name: "Track" }).click();
    await dialog(page).getByRole("button", { name: "Filter strategy" }).click();
    await page.getByRole("menuitemradio", { name: "Querydown" }).click();
    const editor = dialog(page).getByRole("textbox", {
      name: "Search tracks with Querydown",
    });
    await expect(editor).toBeFocused();
    // A computed column, which only the prelude defines.
    await page.keyboard.type("title:rain play_count:>0");
    await expect(results(page)).toMatchAriaSnapshot(`
      - listbox "Results":
        - group "Tracks":
          - option /Purple Rain Prince · Purple Rain/
          - option /Brain Damage Pink Floyd · The Dark Side of the Moon/
    `);
    await look(page, "querydown");
  });

  await test.step("the tracks open in a tab of their own, the same ones", async () => {
    await dialog(page)
      .getByRole("button", { name: "Open tracks in new tab" })
      .click();
    await expect(dialog(page)).toBeHidden();
    await expect
      .poll(() => app.activeTabName())
      .toBe('Tracks matching "title:rain play_count:>0"');
    await expect.poll(() => app.grid.rowCount()).toBe(2);
    await look(page, "tab");
  });

  await test.step("it opens on basic text again", async () => {
    await search(page, "rain");
    await expect(
      dialog(page).getByRole("radio", { name: "Track" }),
    ).toHaveAttribute("aria-checked", "true");
    await expect(box(page)).toHaveValue("rain");
  });
});
