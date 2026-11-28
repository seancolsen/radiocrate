import { test, expect, type CDPSession, type Page } from "@playwright/test";
import { openStory } from "./harness";

// Behavioral (not screenshot) coverage of the timeline manager's dialog over
// the component harness: the gestures on its waveform, by touch as a phone
// makes them, and what its buttons do to the tracks.
//
// The harness has no audio engine behind it, so nothing here is about sound:
// the playhead stays where the story put it (two minutes in), and a drag of
// the waveform shows where it would go for as long as the finger is down.
// Playback itself is `tests/e2e/timeline.spec.ts`'s.

/** A phone's viewport. */
const PHONE = { width: 375, height: 667 };

/** The story: three songs on a 4:15 file, "Signal" (1:36.20 to 2:51.50)
 * selected, the playhead at 2:00. The waveform opens a minute wide. */
const PLAYHEAD = 120;
const SIGNAL_START = 96.2;
const OPENING_SPAN = 60;

const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "Manage timeline" });
const waveform = (page: Page) => dialog(page).getByTestId("timeline-waveform");
const rows = (page: Page) =>
  dialog(page)
    .getByRole("list", { name: "Tracks in this file" })
    .getByRole("listitem");

/** A position the dialog shows (`1:02.50`), in seconds. */
function seconds(clock: string): number {
  const [minutes, rest] = clock.trim().split(":");
  return Number(minutes) * 60 + Number(rest);
}

async function playhead(page: Page): Promise<number> {
  const text = await dialog(page).getByTestId("timeline-position").innerText();
  return seconds(text.split("/")[0]!);
}

async function marker(page: Page, edge: "start" | "end"): Promise<number> {
  return seconds(
    await dialog(page).getByTestId(`timeline-${edge}`).innerText(),
  );
}

/** Where the waveform is on screen, and how many pixels a second of it is
 * as it opens. */
async function geometry(page: Page) {
  const box = (await waveform(page).boundingBox())!;
  return { box, pxPerSec: box.width / OPENING_SPAN };
}

/** Sends the fingers that are down, as a phone's screen would. */
function touch(
  cdp: CDPSession,
  type: "touchStart" | "touchMove" | "touchEnd",
  points: readonly (readonly [number, number])[] = [],
) {
  return cdp.send("Input.dispatchTouchEvent", {
    type,
    touchPoints: points.map(([x, y], id) => ({ x, y, id })),
  });
}

test.describe("on a phone", () => {
  test.beforeEach(async ({ page }) => {
    await openStory(page, "timeline/phone", "light", PHONE);
    await expect(dialog(page).getByText("Loading waveform…")).toBeHidden();
    await expect(rows(page)).toHaveCount(3);
  });

  test("everything fits the screen's width", async ({ page }) => {
    const frame = (await dialog(page).boundingBox())!;
    expect(frame.x).toBeGreaterThanOrEqual(0);
    expect(frame.x + frame.width).toBeLessThanOrEqual(PHONE.width);
    for (const name of [
      "Set start here",
      "Set end here",
      "Play from start",
      "Play to end",
      "Split track here",
      "Zoom in",
      "Save",
    ]) {
      const box = (await dialog(page)
        .getByRole("button", { name })
        .boundingBox())!;
      expect(box.x, name).toBeGreaterThanOrEqual(frame.x);
      expect(box.x + box.width, name).toBeLessThanOrEqual(
        frame.x + frame.width,
      );
    }
  });

  test("a finger drags the waveform under the playhead", async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    const { box, pxPerSec } = await geometry(page);
    const y = box.y + box.height / 2;
    const from = box.x + box.width * 0.7;
    expect(await playhead(page)).toBe(PLAYHEAD);
    await touch(cdp, "touchStart", [[from, y]]);
    for (let i = 1; i <= 6; i++) {
      await touch(cdp, "touchMove", [[from - i * 10, y]]);
    }
    // Sixty pixels to the left is that much later in the file.
    await expect
      .poll(() => playhead(page))
      .toBeCloseTo(PLAYHEAD + 60 / pxPerSec, 0);
    // The page under the dialog didn't scroll or zoom with it.
    expect(await page.evaluate(() => window.scrollX + window.scrollY)).toBe(0);
    await touch(cdp, "touchEnd");
  });

  test("a tap on the waveform picks the track there", async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    const { box } = await geometry(page);
    await expect(rows(page).nth(1)).toHaveAttribute("aria-current", "true");
    await expect(dialog(page).getByText("Markers of Signal")).toBeVisible();
    // The left edge shows 1:30, which is still the first song.
    const x = box.x + 8;
    const y = box.y + box.height / 2;
    await touch(cdp, "touchStart", [[x, y]]);
    await touch(cdp, "touchEnd");
    await expect(rows(page).nth(0)).toHaveAttribute("aria-current", "true");
    await expect(dialog(page).getByText("Markers of Uncatena")).toBeVisible();
  });

  test("two fingers pinch the waveform out to the whole file", async ({
    page,
  }) => {
    const cdp = await page.context().newCDPSession(page);
    const { box } = await geometry(page);
    const y = box.y + box.height / 2;
    const middle = box.x + box.width / 2;
    const zoomOut = dialog(page).getByRole("button", { name: "Zoom out" });
    await expect(zoomOut).toBeEnabled();
    // Fingers closing from 240 px apart to 40: a sixth of the magnification,
    // which is past the whole file's width (a minute to four and a bit).
    await touch(cdp, "touchStart", [
      [middle - 120, y],
      [middle + 120, y],
    ]);
    for (let i = 1; i <= 10; i++) {
      await touch(cdp, "touchMove", [
        [middle - 120 + i * 10, y],
        [middle + 120 - i * 10, y],
      ]);
    }
    await touch(cdp, "touchEnd");
    await expect(zoomOut).toBeDisabled();
    await expect(
      dialog(page).getByRole("button", { name: "Zoom in" }),
    ).toBeEnabled();
    // The pinch moved nothing but the zoom.
    expect(await playhead(page)).toBe(PLAYHEAD);
    expect(await marker(page, "start")).toBe(SIGNAL_START);
  });

  test("a finger on a marker's grip drags the marker", async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    const { box, pxPerSec } = await geometry(page);
    // Signal's start marker, and the grip at its foot, inside the track.
    const line = box.x + box.width / 2 + (SIGNAL_START - PLAYHEAD) * pxPerSec;
    const x = line + 7;
    const y = box.y + box.height - 8;
    await touch(cdp, "touchStart", [[x, y]]);
    for (let i = 1; i <= 8; i++) {
      await touch(cdp, "touchMove", [[x + i * 5, y]]);
    }
    await expect
      .poll(() => marker(page, "start"))
      .toBeCloseTo(SIGNAL_START + 40 / pxPerSec, 0);
    // The playhead stayed put: this was the marker, not the waveform.
    expect(await playhead(page)).toBe(PLAYHEAD);
    // Back the other way, it stops at the song before it.
    for (let i = 1; i <= 12; i++) {
      await touch(cdp, "touchMove", [[x + 40 - i * 10, y]]);
    }
    await expect.poll(() => marker(page, "start")).toBe(SIGNAL_START);
    await touch(cdp, "touchEnd");
    await expect(rows(page).nth(0)).toContainText("0:00.00 – 1:36.20");
  });
});

test.describe("its buttons", () => {
  test.beforeEach(async ({ page }) => {
    await openStory(page, "timeline/phone", "light");
    await expect(rows(page)).toHaveCount(3);
  });

  test("set a marker at the playhead, and clear it again", async ({ page }) => {
    const save = dialog(page).getByRole("button", { name: "Save" });
    await expect(save).toBeDisabled();
    await dialog(page).getByRole("button", { name: "Set start here" }).click();
    expect(await marker(page, "start")).toBe(PLAYHEAD);
    await expect(rows(page).nth(1)).toContainText("2:00.00 – 2:51.50");
    await expect(save).toBeEnabled();
    // Cleared, it goes back as far as the song before allows.
    await dialog(page)
      .getByRole("button", { name: "Clear start marker" })
      .click();
    expect(await marker(page, "start")).toBe(SIGNAL_START);
    await expect(
      dialog(page).getByRole("button", { name: "Clear start marker" }),
    ).toBeDisabled();
    await expect(save).toBeDisabled();
  });

  test("cut the track at the playhead in two, and take that back", async ({
    page,
  }) => {
    await dialog(page)
      .getByRole("button", { name: "Split track here" })
      .click();
    await expect(rows(page)).toHaveCount(4);
    // The second half: selected, numbered after the others, new.
    const added = rows(page).nth(2);
    await expect(added).toHaveAttribute("aria-current", "true");
    await expect(added.getByLabel("Title")).toHaveValue("New track");
    await expect(added.getByLabel("Track number")).toHaveValue("7.3");
    await expect(added).toContainText("2:00.00 – 2:51.50");
    await expect(rows(page).nth(1)).toContainText("1:36.20 – 2:00.00");
    // Right on a marker there's nothing to cut.
    await expect(
      dialog(page).getByRole("button", { name: "Split track here" }),
    ).toBeDisabled();

    await added.getByRole("button", { name: "Remove new track" }).click();
    await expect(rows(page)).toHaveCount(3);
    await expect(rows(page).nth(1)).toContainText("1:36.20 – 2:51.50");
    await expect(rows(page).nth(1)).toHaveAttribute("aria-current", "true");
  });

  test("a track number that isn't one can't be saved", async ({ page }) => {
    const number = rows(page).nth(1).getByLabel("Track number");
    await number.fill("7.5");
    const save = dialog(page).getByRole("button", { name: "Save" });
    await expect(save).toBeEnabled();
    await number.fill("seven");
    await expect(rows(page).nth(1).getByRole("alert")).toHaveText(
      "Not a number",
    );
    await expect(save).toBeDisabled();
  });

  test("closing with changes unsaved asks first", async ({ page }) => {
    await rows(page).nth(1).getByLabel("Title").fill("Signal (edit)");
    await dialog(page).getByRole("button", { name: "Close" }).click();
    await expect(
      dialog(page).getByText("Discard the changes you haven’t saved?"),
    ).toBeVisible();
    await dialog(page).getByRole("button", { name: "Keep editing" }).click();
    await expect(rows(page).nth(1).getByLabel("Title")).toHaveValue(
      "Signal (edit)",
    );
    await page.keyboard.press("Escape");
    await dialog(page).getByRole("button", { name: "Discard" }).click();
    await expect(dialog(page)).toBeHidden();
  });

  test("closing with nothing changed just closes", async ({ page }) => {
    await dialog(page).getByRole("button", { name: "Close" }).click();
    await expect(dialog(page)).toBeHidden();
  });
});

test.describe("with a mouse", () => {
  test.beforeEach(async ({ page }) => {
    await openStory(page, "timeline/phone", "light");
    await expect(dialog(page).getByText("Loading waveform…")).toBeHidden();
    await expect(rows(page)).toHaveCount(3);
  });

  test("the wheel zooms the waveform, as far as it goes each way", async ({
    page,
  }) => {
    const { box } = await geometry(page);
    await page.mouse.move(box.x + box.width / 3, box.y + box.height / 2);
    const zoomIn = dialog(page).getByRole("button", { name: "Zoom in" });
    const zoomOut = dialog(page).getByRole("button", { name: "Zoom out" });
    await expect(zoomIn).toBeEnabled();
    for (let i = 0; i < 12; i++) await page.mouse.wheel(0, -400);
    await expect(zoomIn).toBeDisabled();
    for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 400);
    await expect(zoomOut).toBeDisabled();
    // Zoomed about the playhead: it's where it was.
    expect(await playhead(page)).toBe(PLAYHEAD);
    // The buttons step back in.
    await zoomIn.click();
    await expect(zoomOut).toBeEnabled();
  });

  test("a drag scrolls the waveform, and a marker's line moves the marker", async ({
    page,
  }) => {
    const { box, pxPerSec } = await geometry(page);
    const y = box.y + box.height / 2;
    // A drag of the waveform itself, to the right: earlier in the file.
    await page.mouse.move(box.x + box.width * 0.75, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.75 + 90, y, { steps: 6 });
    await expect
      .poll(() => playhead(page))
      .toBeCloseTo(PLAYHEAD - 90 / pxPerSec, 0);
    await page.mouse.up();

    // A drag that starts on the selected track's start line moves that.
    const line = box.x + box.width / 2 + (SIGNAL_START - PLAYHEAD) * pxPerSec;
    await page.mouse.move(line, y);
    await page.mouse.down();
    await page.mouse.move(line + 60, y, { steps: 6 });
    await page.mouse.up();
    expect(await marker(page, "start")).toBeCloseTo(
      SIGNAL_START + 60 / pxPerSec,
      0,
    );
    expect(await playhead(page)).toBe(PLAYHEAD);
  });

  test("the strip under the waveform shows where a press would go", async ({
    page,
  }) => {
    const strip = dialog(page).getByTestId("timeline-overview");
    const box = (await strip.boundingBox())!;
    await page.mouse.move(box.x + box.width / 4, box.y + box.height / 2);
    await page.mouse.down();
    // A quarter of the way through a 4:15 file.
    await expect.poll(() => playhead(page)).toBeCloseTo(255 / 4, 0);
    await page.mouse.up();
  });
});
