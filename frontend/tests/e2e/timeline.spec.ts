import type { Locator, Page } from "@playwright/test";
import { test, expect, look } from "./fixtures";
import type { Db } from "./support/api";
import { rpcAnswered, type App } from "./support/app";

// Each test plays real audio in real time: a few seconds of it at a stretch,
// more than once.
test.describe.configure({ timeout: 90_000 });

// The timeline manager against the real system: the dialog raised from the
// now-playing bar on the playing track's audio file, which marks out the
// stretch of the file the track is, and cuts a file into several tracks.
//
// What's under test is what only the real server and a real media element
// can answer: that the markers are stored, that the track then plays from one
// to the other and is logged as played at the second, that a file cut in two
// is two tracks in the library, and that listening to the file inside the
// dialog is never a play of anything.

/** The shortest track in the sample library, and its length in seconds. */
const TITLE = "Speak to Me";
const LENGTH = 67;

const bar = (page: Page) => page.getByTestId("now-playing");
const seekSlider = (page: Page) =>
  bar(page).getByRole("slider", { name: "Seek" });
const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "Manage timeline" });

/** A position the dialog shows (`1:02.50`), in seconds. */
function seconds(clock: string): number {
  const [minutes, rest] = clock.trim().split(":");
  return Number(minutes) * 60 + Number(rest);
}

/** Where the dialog says the playhead is, in seconds into the file. */
async function playhead(page: Page): Promise<number> {
  const text = await dialog(page).getByTestId("timeline-position").innerText();
  return seconds(text.split("/")[0]!);
}

/** Where the dialog says a marker of the selected track is. */
async function marker(page: Page, edge: "start" | "end"): Promise<number> {
  return seconds(
    await dialog(page).getByTestId(`timeline-${edge}`).innerText(),
  );
}

/** The id of the track titled `title`. */
async function trackId(db: Db, title: string): Promise<string> {
  return String(
    await db.value(
      `select id::text from track where title = '${title.replace(/'/g, "''")}'`,
    ),
  );
}

/** How many plays of track `id` are logged. */
async function plays(db: Db, id: string): Promise<number> {
  return Number(
    await db.value(`select count(*) from play where track = '${id}'`),
  );
}

/** The account the media element streaming track `id` gives of itself. (The
 * engine keeps a second element, which holds the next track ready.) */
function media(page: Page, id: string) {
  return page.evaluate((track) => {
    const playing = [...document.querySelectorAll("audio")].find((el) =>
      el.src.includes(`/api/tracks/${track}/`),
    );
    return playing
      ? {
          src: playing.src,
          paused: playing.paused,
          at: playing.currentTime,
        }
      : null;
  }, id);
}

async function openTracks(app: App): Promise<void> {
  await app.openSource("Tracks");
  await expect.poll(() => app.grid.rowCount()).toBe(63);
}

/** Double-clicks the row titled `title` and waits until it's playing. */
async function playRow(app: App, page: Page, title: string): Promise<void> {
  await (await app.grid.row(title)).dblclick();
  await expect(bar(page).getByText(title, { exact: true })).toBeVisible();
  const toggle = bar(page).getByRole("button", { name: "Pause", exact: true });
  await expect(toggle).toHaveAttribute("aria-busy", "false");
  await expect
    .poll(async () =>
      Number(await seekSlider(page).getAttribute("aria-valuenow")),
    )
    .toBeGreaterThanOrEqual(1);
}

/** Opens the timeline manager from the now-playing bar's menu, and waits for
 * the file's tracks and its waveform. */
async function openTimeline(page: Page, id: string): Promise<void> {
  const waveform = page.waitForResponse(
    (r) => new URL(r.url()).pathname === `/api/tracks/${id}/waveform`,
  );
  await bar(page).getByRole("button", { name: "Playback actions" }).click();
  await page.getByRole("menuitem", { name: "Manage timeline" }).click();
  await expect(dialog(page)).toBeVisible();
  const served = await waveform;
  expect(served.status()).toBe(200);
  await expect(
    dialog(page).getByRole("list", { name: "Tracks in this file" }),
  ).toContainText("0:00.00");
  await expect(dialog(page).getByText("Loading waveform…")).toBeHidden();
}

/** Puts the playhead at `fraction` of the way through the file, by pressing
 * the strip under the waveform there. */
async function goTo(page: Page, fraction: number): Promise<void> {
  const strip = dialog(page).getByTestId("timeline-overview");
  const box = await strip.boundingBox();
  if (!box) throw new Error("The overview isn't on screen");
  await strip.click({
    position: { x: box.width * fraction, y: box.height / 2 },
  });
}

/** Scrubs the bar's timeline to `fraction` of the track. */
async function seekTo(slider: Locator, fraction: number): Promise<void> {
  const box = await slider.boundingBox();
  if (!box) throw new Error("The timeline isn't on screen");
  await slider.click({
    position: { x: box.width * fraction, y: box.height / 2 },
  });
}

test("a track cropped in the timeline manager plays only what's left", async ({
  app,
  page,
  db,
}) => {
  await openTracks(app);
  const id = await trackId(db, TITLE);
  const playsBefore = await plays(db, id);
  await playRow(app, page, TITLE);
  const before = await media(page, id);

  await test.step("the dialog takes over a track that goes on playing", async () => {
    await openTimeline(page, id);
    await expect(bar(page)).toBeHidden();
    await expect(
      dialog(page).getByRole("button", { name: "Pause", exact: true }),
    ).toBeVisible();
    // The same stream, further on: nothing was reloaded.
    const now = await media(page, id);
    expect(now?.src).toBe(before?.src);
    expect(now?.paused).toBe(false);
    expect(now?.at).toBeGreaterThanOrEqual(before?.at ?? Infinity);
    await look(page, "opened");
  });

  await test.step("set the start and the end at the playhead", async () => {
    await dialog(page)
      .getByRole("button", { name: "Pause", exact: true })
      .click();
    await goTo(page, 0.15);
    await expect.poll(() => playhead(page)).toBeCloseTo(LENGTH * 0.15, 0);
    await dialog(page).getByRole("button", { name: "Set start here" }).click();
    expect(await marker(page, "start")).toBeCloseTo(LENGTH * 0.15, 0);

    await goTo(page, 0.9);
    await expect.poll(() => playhead(page)).toBeCloseTo(LENGTH * 0.9, 0);
    await dialog(page).getByRole("button", { name: "Set end here" }).click();
    expect(await marker(page, "end")).toBeCloseTo(LENGTH * 0.9, 0);
    await look(page, "marked");
  });

  const start = await marker(page, "start");
  const end = await marker(page, "end");

  await test.step("playback stops at the end marker, and plays on past it", async () => {
    const play = dialog(page).getByRole("button", {
      name: "Play",
      exact: true,
    });
    const pause = dialog(page).getByRole("button", {
      name: "Pause",
      exact: true,
    });
    await dialog(page).getByRole("button", { name: "Go to start" }).click();
    await expect.poll(() => playhead(page)).toBeCloseTo(start, 1);

    // Two seconds short of the end, played: it stops on the marker.
    await dialog(page).getByRole("button", { name: "Go to end" }).click();
    await expect.poll(() => playhead(page)).toBeCloseTo(end, 1);
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => playhead(page)).toBeCloseTo(end - 2, 1);
    await play.click();
    await expect(pause).toBeVisible();
    await expect(play).toBeVisible();
    expect(await playhead(page)).toBeCloseTo(end, 1);
    await look(page, "stopped-at-end");

    // Played from the marker, or from past it, it plays on.
    await play.click();
    await expect.poll(() => playhead(page)).toBeGreaterThan(end + 0.5);
    await expect(pause).toBeVisible();
    await pause.click();
    await goTo(page, 0.95);
    await play.click();
    await expect
      .poll(() => playhead(page))
      .toBeGreaterThan(LENGTH * 0.95 + 0.5);
    await pause.click();
  });

  await test.step("saving stores the markers and gives the bar back", async () => {
    const saved = rpcAnswered(page, "dml");
    await dialog(page).getByRole("button", { name: "Save" }).click();
    expect((await saved).ok()).toBe(true);
    await expect(dialog(page)).toBeHidden();
    await expect(page.getByText("Timeline saved")).toBeVisible();
    await expect(bar(page).getByText(TITLE, { exact: true })).toBeVisible();
    const [row] = await db.query(
      `select epoch(start_position) as s, epoch(end_position) as e ` +
        `from track where id = '${id}'`,
    );
    expect(Number(row!.s)).toBeCloseTo(start, 2);
    expect(Number(row!.e)).toBeCloseTo(end, 2);
    // The bar's timeline is the track's own length now, not the file's.
    await expect(seekSlider(page)).toHaveAttribute(
      "aria-valuemax",
      String(Math.round(end - start)),
    );
    // Listening inside the dialog was no play of the track.
    expect(await plays(db, id)).toBe(playsBefore);
    await look(page, "saved");
  });

  await test.step("the track ends at its end marker, and that's a play", async () => {
    const logged = rpcAnswered(page, "dml");
    await bar(page).getByRole("button", { name: "Play", exact: true }).click();
    await seekTo(seekSlider(page), 0.97);
    const answer = await logged;
    const body = answer.request().postDataJSON() as {
      params: { operations: { table: string; operation: string }[] };
    };
    expect(body.params.operations).toEqual([
      expect.objectContaining({ table: "play", operation: "insert" }),
    ]);
    // On to the next track, well short of the end of the file.
    await expect(bar(page).getByText(TITLE, { exact: true })).toBeHidden();
    await expect.poll(() => plays(db, id)).toBe(playsBefore + 1);
  });

  await test.step("played again, it starts at its start marker", async () => {
    await page.clock.setFixedTime(new Date("2026-01-15T12:05:00Z"));
    await (await app.grid.row(TITLE)).dblclick();
    await expect(bar(page).getByText(TITLE, { exact: true })).toBeVisible();
    await expect(
      bar(page).getByRole("button", { name: "Pause", exact: true }),
    ).toHaveAttribute("aria-busy", "false");
    await expect
      .poll(async () => (await media(page, id))?.at ?? 0)
      .toBeGreaterThan(start);
    expect((await media(page, id))?.at).toBeLessThan(start + 5);
    expect(
      Number(await seekSlider(page).getAttribute("aria-valuenow")),
    ).toBeLessThan(5);
  });
});

test("a file cut in two is two tracks, and its end is not a play", async ({
  app,
  page,
  db,
}) => {
  await openTracks(app);
  const id = await trackId(db, TITLE);
  const playsBefore = await plays(db, id);
  // Every write the page makes from here on, to see that none logs a play.
  const written: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname !== "/api/rpc") return;
    const body = request.postDataJSON() as {
      method?: string;
      params?: { operations?: { table: string }[] };
    } | null;
    if (body?.method !== "dml") return;
    for (const op of body.params?.operations ?? []) written.push(op.table);
  });
  await playRow(app, page, TITLE);
  await openTimeline(page, id);

  await test.step("the end of the file stops playback where it is", async () => {
    await goTo(page, 0.985);
    // It plays out its last second, and stays put.
    await expect(
      dialog(page).getByRole("button", { name: "Play", exact: true }),
    ).toBeVisible();
    await expect.poll(() => playhead(page)).toBeGreaterThan(LENGTH - 1);
    await expect(dialog(page)).toBeVisible();
    await expect(bar(page)).toBeHidden();
    expect((await media(page, id))?.paused).toBe(true);
    await look(page, "file-ended");
  });

  await test.step("cut the track in two at the playhead", async () => {
    await goTo(page, 0.5);
    await expect.poll(() => playhead(page)).toBeCloseTo(LENGTH * 0.5, 0);
    await dialog(page)
      .getByRole("button", { name: "Split track here" })
      .click();
    const rows = dialog(page)
      .getByRole("list", { name: "Tracks in this file" })
      .getByRole("listitem");
    await expect(rows).toHaveCount(2);
    // The new half is selected, numbered after the track it came from.
    await expect(rows.nth(1)).toHaveAttribute("aria-current", "true");
    await expect(rows.nth(1).getByLabel("Track number")).toHaveValue("1.1");
    await rows.nth(1).getByLabel("Title").fill("Speak to Me (reprise)");
    await look(page, "split");
  });

  const cut = await marker(page, "start");

  await test.step("saving makes the second track", async () => {
    const saved = rpcAnswered(page, "dml");
    await dialog(page).getByRole("button", { name: "Save" }).click();
    expect((await saved).ok()).toBe(true);
    await expect(dialog(page)).toBeHidden();
    await expect(
      page.getByText("Timeline saved, with 1 new track"),
    ).toBeVisible();
    // The bar is back on the track the dialog was opened from.
    await expect(bar(page).getByText(TITLE, { exact: true })).toBeVisible();
    // The page lists the new track without being asked to.
    await expect.poll(() => app.grid.rowCount()).toBe(64);
    await (await app.grid.row("Speak to Me (reprise)")).box();
    await look(page, "two-tracks");
  });

  await test.step("the two halves meet, and share an album and credits", async () => {
    const rows = await db.query(
      `select t.title, t.track_number as number, ` +
        `epoch(t.start_position) as s, epoch(t.end_position) as e, ` +
        `t.album::text as album, t.file::text as file, ` +
        `(select count(*) from credit c where c.track = t.id) as credits ` +
        `from track t where t.file = (select file from track where id = '${id}') ` +
        `order by s nulls first`,
    );
    expect(rows).toHaveLength(2);
    const [first, second] = rows;
    expect(first).toMatchObject({ title: TITLE, number: 1, s: null });
    expect(Number(first!.e)).toBeCloseTo(cut, 2);
    expect(second).toMatchObject({
      title: "Speak to Me (reprise)",
      number: 1.1,
      e: null,
      album: first!.album,
      file: first!.file,
    });
    expect(Number(second!.s)).toBeCloseTo(cut, 2);
    expect(Number(second!.credits)).toBe(Number(first!.credits));
    expect(Number(second!.credits)).toBeGreaterThan(0);
  });

  await test.step("and still does after a reload", async () => {
    await app.reload();
    if ((await app.activeTabName()) !== "Tracks")
      await app.openSource("Tracks");
    await expect.poll(() => app.grid.rowCount()).toBe(64);
    await (await app.grid.row("Speak to Me (reprise)")).box();
  });

  // Nothing heard in the dialog was logged, the end of the file included.
  expect(written).not.toContain("play");
  expect(await plays(db, id)).toBe(playsBefore);
});
