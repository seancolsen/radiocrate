// The timeline manager's drawing: an audio file's waveform on a canvas, with
// the tracks on the file marked out over it, and a strip under it showing the
// whole file.
//
// ## How it's laid out
//
// The playhead doesn't move: it's a line down the middle of the waveform, and
// the audio scrolls under it, as tape does under a head. So finding a place
// in the file and putting the playhead there are the same gesture (drag the
// waveform), a marker set "here" is set at the one place the eye is already
// on, and zooming keeps that place still. The strip underneath shows where in
// the file this is, and takes a press anywhere to go there.
//
// ## Who drives it
//
// Framework-free, like `grid/canvasGrid.ts`: the component that owns the
// canvases makes one of these, feeds it state as the store changes, and tears
// it down. It asks for the playhead through `position` on every frame while
// playing, which is what makes the scroll smooth: the store hears of the
// position only a few times a second.
//
// Everything is in seconds into the file; `pxPerSec` is the zoom.

import {
  formatPosition,
  inFileOrder,
  trackEnd,
  trackStart,
  type Edge,
  type TimelineTrack,
} from "./timeline";
import type { Waveform } from "./waveform";

/** What the view draws. */
export interface TimelineViewState {
  /** The file's waveform, as much of it as has arrived. */
  waveform: Waveform | null;
  /** The file's length in seconds, or `null` while it isn't known: nothing
   * can be placed until it is. */
  duration: number | null;
  tracks: readonly TimelineTrack[];
  /** The track whose markers can be dragged. */
  selected: string | null;
  /** Whether the playhead is moving, so every frame needs drawing. */
  playing: boolean;
}

/** What the view asks of, and tells, whoever owns it. */
export interface TimelineViewHandlers {
  /** Where the playhead is, in seconds into the file, right now. */
  position: () => number;
  /** The user let go of the waveform (or pressed it) at `seconds`. */
  seek: (seconds: number) => void;
  /** The user pressed the waveform at `seconds`, without dragging it: what's
   * there is what they mean to work on. Called before the `seek` there. */
  pick: (seconds: number) => void;
  /** The user is dragging a marker of the selected track to `seconds`. */
  moveMarker: (id: string, edge: Edge, seconds: number) => void;
  /** The position under the playhead while the user is dragging the
   * waveform, which the audio hasn't been moved to yet; `null` once it
   * has. */
  scrubbing: (seconds: number | null) => void;
  /** The zoom changed: whether it can go further each way. */
  zoomed: (zoom: { canZoomIn: boolean; canZoomOut: boolean }) => void;
}

/** The most the waveform is magnified: 2.5 ms to a pixel, at which the
 * waveform's own stretches (5 ms) are two pixels wide. */
const MAX_PX_PER_SEC = 400;

/** How much of the file the waveform shows when it opens, at most. */
const OPENING_SPAN_SECS = 60;

/** How far a press can move and still be a press rather than a drag. */
const TAP_SLOP_PX = 4;

/** How near a marker's line a press has to be to pick it up. */
const MARKER_SLOP_MOUSE_PX = 6;
const MARKER_SLOP_TOUCH_PX = 18;

/** The height of the ruler along the top of the waveform. */
const RULER_PX = 18;

/** The height of the lane under the ruler where each track is named, over
 * the stretch of the waveform that it is. */
const LANE_PX = 18;

/** The grip at the foot of each of the selected track's markers. */
const GRIP_WIDTH_PX = 14;
const GRIP_HEIGHT_PX = 22;

/** How long the wheel has to rest before the audio is moved to where it
 * scrolled the waveform. */
const WHEEL_SETTLE_MS = 180;

/** The steps the ruler's marks can be apart, in seconds. */
const RULER_STEPS = [
  0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800,
  3600,
];

/** The least room a ruler label wants, in pixels. */
const RULER_LABEL_PX = 64;

interface Theme {
  panel: string;
  sheet: string;
  ink: string;
  inkWeak: string;
  accent: string;
  edge: string;
}

/** What the pointer is doing on the waveform. */
type Gesture =
  | { kind: "press"; pointer: number; x: number; center: number }
  | { kind: "scrub"; pointer: number; x: number; center: number }
  | { kind: "marker"; pointer: number; id: string; edge: Edge; grab: number }
  | { kind: "pinch"; distance: number; pxPerSec: number }
  | { kind: "overview"; pointer: number };

const clamp = (value: number, low: number, high: number) =>
  Math.min(Math.max(value, low), high);

/** `color` at `alpha`, for a color the theme gave as `rgb(…)`. */
function withAlpha(color: string, alpha: number): string {
  const parts = /^rgba?\(([^)]+)\)$/.exec(color.trim());
  if (!parts) return color;
  const [r, g, b] = parts[1]!.split(/[\s,/]+/).filter((p) => p !== "");
  return `rgb(${r} ${g} ${b} / ${alpha})`;
}

/** The ruler's step for a zoom: the smallest that leaves its labels room. */
export function rulerStep(pxPerSec: number): number {
  return (
    RULER_STEPS.find((step) => step * pxPerSec >= RULER_LABEL_PX) ??
    RULER_STEPS[RULER_STEPS.length - 1]!
  );
}

/** How many digits of a second a ruler label needs at `step`. */
export function rulerDecimals(step: number): number {
  return step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
}

export class TimelineView {
  private state: TimelineViewState = {
    waveform: null,
    duration: null,
    tracks: [],
    selected: null,
    playing: false,
  };
  /** The zoom, or `null` until the canvas has a width and the file a
   * length. */
  private pxPerSec: number | null = null;
  /** Where the user has dragged the waveform to, which the audio hasn't been
   * moved to yet. */
  private scrub: number | null = null;
  private gesture: Gesture | null = null;
  /** Every pointer down on the waveform, by id: two make a pinch. */
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private wheelTimer: ReturnType<typeof setTimeout> | undefined;
  private frame: number | undefined;
  private destroyed = false;
  private theme: Theme;
  private fontFamily = "sans-serif";
  private width = 0;
  private height = 0;
  private overviewWidth = 0;
  private overviewHeight = 0;
  private lastZoom = "false:false";
  private readonly offs: (() => void)[] = [];

  constructor(
    private readonly main: HTMLCanvasElement,
    private readonly overview: HTMLCanvasElement,
    private readonly handlers: TimelineViewHandlers,
  ) {
    this.theme = this.readTheme();
    const on = <K extends keyof HTMLElementEventMap>(
      el: HTMLElement,
      type: K,
      listener: (e: HTMLElementEventMap[K]) => void,
      options?: AddEventListenerOptions,
    ) => {
      el.addEventListener(type, listener, options);
      this.offs.push(() => el.removeEventListener(type, listener, options));
    };
    on(main, "pointerdown", (e) => this.onPointerDown(e));
    on(main, "pointermove", (e) => this.onPointerMove(e));
    on(main, "pointerup", (e) => this.onPointerUp(e));
    on(main, "pointercancel", (e) => this.onPointerCancel(e));
    on(main, "lostpointercapture", (e) => this.onPointerCancel(e));
    // Not passive: the wheel zooms the waveform, not the page.
    on(main, "wheel", (e) => this.onWheel(e), { passive: false });
    on(overview, "pointerdown", (e) => this.onOverviewDown(e));
    on(overview, "pointermove", (e) => this.onOverviewMove(e));
    on(overview, "pointerup", (e) => this.onOverviewUp(e));
    on(overview, "pointercancel", () => this.endOverview());
    on(overview, "lostpointercapture", () => this.endOverview());
    this.resize();
  }

  // ── What the owner calls ───────────────────────────────────────────────────

  /** Takes what's changed of what's drawn. */
  setState(patch: Partial<TimelineViewState>): void {
    const was = this.state;
    this.state = { ...was, ...patch };
    if (this.state.duration !== was.duration) this.fitZoom();
    this.invalidate();
  }

  /** Draws again: more of the waveform has arrived, or the playhead has been
   * moved while it's still. */
  invalidate(): void {
    if (this.destroyed || this.frame !== undefined) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = undefined;
      this.draw();
      if (this.state.playing) this.invalidate();
    });
  }

  /** Magnifies the waveform by `factor` (less than one zooms out), about the
   * playhead. */
  zoomBy(factor: number): void {
    if (this.pxPerSec === null) return;
    this.setZoom(this.pxPerSec * factor);
  }

  /** Takes the canvases' size from their boxes, at the screen's density. */
  resize(): void {
    const dpr = window.devicePixelRatio || 1;
    const fit = (canvas: HTMLCanvasElement): [number, number] => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      const w = Math.max(Math.round(width * dpr), 1);
      const h = Math.max(Math.round(height * dpr), 1);
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      return [width, height];
    };
    [this.width, this.height] = fit(this.main);
    [this.overviewWidth, this.overviewHeight] = fit(this.overview);
    this.fitZoom();
    this.invalidate();
  }

  /** Reads the colors again: the theme changed. */
  refreshTheme(): void {
    this.theme = this.readTheme();
    this.invalidate();
  }

  destroy(): void {
    this.destroyed = true;
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    clearTimeout(this.wheelTimer);
    for (const off of this.offs) off();
  }

  // ── Geometry ───────────────────────────────────────────────────────────────

  /** The position under the playhead: where the user has dragged to, or
   * where the audio is. */
  private center(): number {
    const duration = this.state.duration;
    const at = this.scrub ?? this.handlers.position();
    return duration === null ? Math.max(at, 0) : clamp(at, 0, duration);
  }

  /** The zoom at which the whole file is as wide as the waveform. */
  private minPxPerSec(): number | null {
    const duration = this.state.duration;
    if (duration === null || duration <= 0 || this.width <= 0) return null;
    return Math.min(this.width / duration, MAX_PX_PER_SEC);
  }

  /** Sets the opening zoom once there's a width and a length to set it by,
   * and keeps a zoom already chosen within what they allow. */
  private fitZoom(): void {
    const min = this.minPxPerSec();
    const duration = this.state.duration;
    if (min === null || duration === null) {
      this.pxPerSec = null;
      this.reportZoom();
      return;
    }
    if (this.pxPerSec === null) {
      this.pxPerSec = this.width / Math.min(duration, OPENING_SPAN_SECS);
    }
    this.pxPerSec = clamp(this.pxPerSec, min, MAX_PX_PER_SEC);
    this.reportZoom();
  }

  private setZoom(pxPerSec: number): void {
    const min = this.minPxPerSec();
    if (min === null) return;
    this.pxPerSec = clamp(pxPerSec, min, MAX_PX_PER_SEC);
    this.reportZoom();
    this.invalidate();
  }

  private reportZoom(): void {
    const min = this.minPxPerSec();
    const zoom = {
      canZoomIn:
        this.pxPerSec !== null && this.pxPerSec < MAX_PX_PER_SEC * 0.999,
      canZoomOut:
        this.pxPerSec !== null && min !== null && this.pxPerSec > min * 1.001,
    };
    const key = `${zoom.canZoomIn}:${zoom.canZoomOut}`;
    if (key === this.lastZoom) return;
    this.lastZoom = key;
    this.handlers.zoomed(zoom);
  }

  /** The position at pixel `x` of the waveform. */
  private timeAt(x: number, center: number): number {
    return center + (x - this.width / 2) / (this.pxPerSec ?? 1);
  }

  /** The pixel of the waveform that position `seconds` is at. */
  private xOf(seconds: number, center: number): number {
    return this.width / 2 + (seconds - center) * (this.pxPerSec ?? 1);
  }

  private selectedTrack(): TimelineTrack | undefined {
    return this.state.tracks.find((t) => t.id === this.state.selected);
  }

  /** The marker of the selected track that a press at `x`, `y` picks up, if
   * it's on one: on its line, or on the grip at its foot. */
  private markerAt(
    x: number,
    y: number,
    touch: boolean,
  ): { id: string; edge: Edge; grab: number } | undefined {
    const track = this.selectedTrack();
    const duration = this.state.duration;
    if (!track || duration === null || this.pxPerSec === null) return undefined;
    const center = this.center();
    const slop = touch ? MARKER_SLOP_TOUCH_PX : MARKER_SLOP_MOUSE_PX;
    const onGripRow = y >= this.height - GRIP_HEIGHT_PX - (touch ? 10 : 2);
    const startX = this.xOf(trackStart(track), center);
    const endX = this.xOf(trackEnd(track, duration), center);
    // The start's grip sits inside the track, to the right of its line; the
    // end's to the left of its own.
    const reach = (edge: Edge, line: number): number | undefined => {
      const inward = edge === "start" ? x - line : line - x;
      const within =
        Math.abs(x - line) <= slop ||
        (onGripRow && inward >= 0 && inward <= GRIP_WIDTH_PX + slop / 2);
      return within ? Math.abs(x - line) : undefined;
    };
    const start = reach("start", startX);
    const end = reach("end", endX);
    if (start === undefined && end === undefined) return undefined;
    // Both in reach (a short track, zoomed out): the side of its middle.
    const edge: Edge =
      start !== undefined && end !== undefined
        ? x <= (startX + endX) / 2
          ? "start"
          : "end"
        : start !== undefined
          ? "start"
          : "end";
    return { id: track.id, edge, grab: x - (edge === "start" ? startX : endX) };
  }

  // ── Gestures: the waveform ─────────────────────────────────────────────────

  private local(e: PointerEvent | WheelEvent, canvas: HTMLCanvasElement) {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private onPointerDown(e: PointerEvent): void {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (this.pxPerSec === null) return;
    const at = this.local(e, this.main);
    this.pointers.set(e.pointerId, at);
    this.main.setPointerCapture(e.pointerId);
    this.settleWheel();
    if (this.pointers.size === 2) {
      // A second finger: whatever the first was doing, the two now pinch.
      this.endScrub(false);
      const [a, b] = [...this.pointers.values()];
      this.gesture = {
        kind: "pinch",
        distance: Math.max(Math.hypot(a!.x - b!.x, a!.y - b!.y), 1),
        pxPerSec: this.pxPerSec,
      };
      return;
    }
    if (this.pointers.size > 2) return;
    const marker = this.markerAt(at.x, at.y, e.pointerType !== "mouse");
    this.gesture = marker
      ? { kind: "marker", pointer: e.pointerId, ...marker }
      : { kind: "press", pointer: e.pointerId, x: at.x, center: this.center() };
    this.updateCursor(at.x, at.y);
  }

  private onPointerMove(e: PointerEvent): void {
    const at = this.local(e, this.main);
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, at);
    const gesture = this.gesture;
    if (!gesture) {
      if (e.pointerType === "mouse") this.updateCursor(at.x, at.y);
      return;
    }
    if (gesture.kind === "pinch") {
      if (this.pointers.size < 2) return;
      const [a, b] = [...this.pointers.values()];
      const distance = Math.max(Math.hypot(a!.x - b!.x, a!.y - b!.y), 1);
      this.setZoom(gesture.pxPerSec * (distance / gesture.distance));
      return;
    }
    if (gesture.kind === "overview" || gesture.pointer !== e.pointerId) return;
    if (gesture.kind === "marker") {
      const seconds = this.timeAt(at.x - gesture.grab, this.center());
      this.handlers.moveMarker(gesture.id, gesture.edge, seconds);
      return;
    }
    if (gesture.kind === "press" && Math.abs(at.x - gesture.x) > TAP_SLOP_PX) {
      this.gesture = { ...gesture, kind: "scrub" };
      this.updateCursor(at.x, at.y);
    }
    if (this.gesture?.kind === "scrub") {
      const duration = this.state.duration ?? 0;
      this.setScrub(
        clamp(
          gesture.center - (at.x - gesture.x) / (this.pxPerSec ?? 1),
          0,
          duration,
        ),
      );
    }
  }

  private onPointerUp(e: PointerEvent): void {
    const at = this.local(e, this.main);
    const gesture = this.gesture;
    this.pointers.delete(e.pointerId);
    if (!gesture) return;
    if (gesture.kind === "pinch") {
      // A finger left: the pinch is over, and the other finger's lift isn't a
      // press.
      if (this.pointers.size < 2) this.gesture = null;
      return;
    }
    if (gesture.kind === "overview" || gesture.pointer !== e.pointerId) return;
    this.gesture = null;
    if (gesture.kind === "press") {
      // A press that didn't move goes to where it was pressed.
      const duration = this.state.duration ?? 0;
      const to = clamp(this.timeAt(at.x, gesture.center), 0, duration);
      this.handlers.pick(to);
      this.handlers.seek(to);
      this.invalidate();
    } else if (gesture.kind === "scrub") {
      this.endScrub(true);
    }
    this.updateCursor(at.x, at.y);
  }

  private onPointerCancel(e: PointerEvent): void {
    this.pointers.delete(e.pointerId);
    const gesture = this.gesture;
    if (!gesture || gesture.kind === "overview") return;
    if (gesture.kind === "pinch") {
      if (this.pointers.size < 2) this.gesture = null;
      return;
    }
    if (gesture.pointer !== e.pointerId) return;
    this.gesture = null;
    // A drag the browser took away goes nowhere.
    this.endScrub(false);
  }

  private setScrub(seconds: number): void {
    this.scrub = seconds;
    this.handlers.scrubbing(seconds);
    this.invalidate();
  }

  /** Ends a drag of the waveform: the audio goes to where it was dragged to
   * (`commit`), or stays where it is. */
  private endScrub(commit: boolean): void {
    const to = this.scrub;
    if (to === null) return;
    // Sought first: once the audio is there, the playhead reads the same
    // position from it, and the waveform doesn't jump back for a frame.
    if (commit) this.handlers.seek(to);
    this.scrub = null;
    this.handlers.scrubbing(null);
    this.invalidate();
  }

  private onWheel(e: WheelEvent): void {
    if (this.pxPerSec === null) return;
    e.preventDefault();
    const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY);
    if (!horizontal || e.ctrlKey) {
      // A trackpad's pinch arrives as a wheel with Ctrl held, in small steps.
      const rate = e.ctrlKey ? 0.01 : 0.0025;
      this.zoomBy(Math.exp(-e.deltaY * rate));
      return;
    }
    // Sideways scrolls the waveform. The audio follows once the wheel rests.
    const duration = this.state.duration ?? 0;
    this.setScrub(clamp(this.center() + e.deltaX / this.pxPerSec, 0, duration));
    clearTimeout(this.wheelTimer);
    this.wheelTimer = setTimeout(() => this.settleWheel(), WHEEL_SETTLE_MS);
  }

  /** Moves the audio to where the wheel has scrolled the waveform, if it has
   * and that's still to do. */
  private settleWheel(): void {
    if (this.wheelTimer === undefined) return;
    clearTimeout(this.wheelTimer);
    this.wheelTimer = undefined;
    this.endScrub(true);
  }

  private updateCursor(x: number, y: number): void {
    const kind = this.gesture?.kind;
    this.main.style.cursor =
      kind === "marker" || (!kind && this.markerAt(x, y, false))
        ? "ew-resize"
        : kind === "scrub"
          ? "grabbing"
          : "grab";
  }

  // ── Gestures: the overview ─────────────────────────────────────────────────

  private overviewTime(e: PointerEvent): number {
    const duration = this.state.duration ?? 0;
    const { x } = this.local(e, this.overview);
    return this.overviewWidth > 0
      ? clamp((x / this.overviewWidth) * duration, 0, duration)
      : 0;
  }

  private onOverviewDown(e: PointerEvent): void {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (this.state.duration === null || this.gesture) return;
    this.settleWheel();
    this.overview.setPointerCapture(e.pointerId);
    this.gesture = { kind: "overview", pointer: e.pointerId };
    this.setScrub(this.overviewTime(e));
  }

  private onOverviewMove(e: PointerEvent): void {
    if (this.gesture?.kind !== "overview") return;
    if (this.gesture.pointer !== e.pointerId) return;
    this.setScrub(this.overviewTime(e));
  }

  private onOverviewUp(e: PointerEvent): void {
    if (this.gesture?.kind !== "overview") return;
    if (this.gesture.pointer !== e.pointerId) return;
    this.gesture = null;
    this.endScrub(true);
  }

  private endOverview(): void {
    if (this.gesture?.kind !== "overview") return;
    this.gesture = null;
    this.endScrub(false);
  }

  // ── Drawing ────────────────────────────────────────────────────────────────

  /** The view's colors, from app.css's tokens, read the way the results grid
   * reads its own: through a hidden probe, since a token can be
   * `light-dark(…)`, which a canvas can't parse. */
  private readTheme(): Theme {
    const cs = getComputedStyle(this.main);
    const probe = document.createElement("span");
    probe.hidden = true;
    (this.main.parentElement ?? document.body).append(probe);
    const resolved = getComputedStyle(probe);
    const v = (name: string, fallback: string): string => {
      if (cs.getPropertyValue(name).trim() === "") return fallback;
      probe.style.color = `var(${name})`;
      return resolved.color;
    };
    const family = cs.fontFamily.trim();
    if (family) this.fontFamily = family;
    const theme: Theme = {
      panel: v("--panel", "rgb(248 248 248)"),
      sheet: v("--sheet", "rgb(240 240 240)"),
      ink: v("--ink", "rgb(27 27 27)"),
      inkWeak: v("--ink-weak", "rgb(90 90 90)"),
      accent: v("--accent", "rgb(46 124 246)"),
      edge: v("--edge", "rgb(200 200 200)"),
    };
    probe.remove();
    return theme;
  }

  private draw(): void {
    if (this.destroyed) return;
    const dpr = window.devicePixelRatio || 1;
    const center = this.center();
    this.drawMain(dpr, center);
    this.drawOverview(dpr, center);
  }

  /** The tracks as stretches of pixels across the waveform, in file order,
   * for a canvas `width` wide whose pixel `x` is at position `timeOf(x)`. */
  private bands(
    xOf: (seconds: number) => number,
    width: number,
  ): { track: TimelineTrack; from: number; to: number; selected: boolean }[] {
    const duration = this.state.duration;
    if (duration === null) return [];
    return inFileOrder(this.state.tracks).flatMap((track) => {
      const from = xOf(trackStart(track));
      const to = xOf(trackEnd(track, duration));
      if (to < 0 || from > width) return [];
      return [{ track, from, to, selected: track.id === this.state.selected }];
    });
  }

  /** Draws the waveform's columns from pixel `from` to `to`, in `color`. */
  private drawColumns(
    ctx: CanvasRenderingContext2D,
    dpr: number,
    from: number,
    to: number,
    timeOf: (x: number) => number,
    top: number,
    height: number,
    color: string,
  ): void {
    const waveform = this.state.waveform;
    if (!waveform || waveform.rate === 0) return;
    const step = 1 / dpr;
    const middle = top + height / 2;
    // A quiet recording is drawn as tall as a loud one, a little short of
    // the full height so its loudest moments don't run into the edges.
    const scale = ((height / 2) * 0.92) / Math.max(waveform.peak, 0.05);
    ctx.fillStyle = color;
    const first = Math.floor(from * dpr) / dpr;
    for (let x = first; x < to; x += step) {
      const extremes = waveform.extremes(timeOf(x), timeOf(x + step));
      if (!extremes) continue;
      const y = middle - extremes.high * scale;
      const h = Math.max((extremes.high - extremes.low) * scale, step);
      ctx.fillRect(x, y, step, h);
    }
  }

  private drawMain(dpr: number, center: number): void {
    const ctx = this.main.getContext("2d");
    if (!ctx) return;
    const { width, height, theme } = this;
    const duration = this.state.duration;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = theme.panel;
    ctx.fillRect(0, 0, width, height);
    if (duration === null || this.pxPerSec === null) return;
    const pxPerSec = this.pxPerSec;
    const xOf = (seconds: number) => this.xOf(seconds, center);
    const timeOf = (x: number) => this.timeAt(x, center);
    const fileFrom = Math.max(xOf(0), 0);
    const fileTo = Math.min(xOf(duration), width);
    const lane = RULER_PX;
    const top = RULER_PX + LANE_PX;
    const body = height - top;

    // The file itself, as a sheet on the panel: past either end is nothing.
    ctx.fillStyle = theme.sheet;
    ctx.fillRect(fileFrom, lane, Math.max(fileTo - fileFrom, 0), height - lane);

    const bands = this.bands(xOf, width);
    for (const band of bands) {
      const from = Math.max(band.from, 0);
      const to = Math.min(band.to, width);
      ctx.fillStyle = band.selected
        ? withAlpha(theme.accent, 0.14)
        : withAlpha(theme.ink, 0.07);
      ctx.fillRect(from, top, Math.max(to - from, 0), body);
    }

    // The waveform: faint where no track covers it (it won't be played),
    // and in the accent where the selected track does.
    let x = fileFrom;
    for (const band of bands) {
      const from = clamp(band.from, fileFrom, fileTo);
      const to = clamp(band.to, fileFrom, fileTo);
      if (from > x) {
        this.drawColumns(
          ctx,
          dpr,
          x,
          from,
          timeOf,
          top,
          body,
          withAlpha(theme.inkWeak, 0.45),
        );
      }
      if (to > Math.max(from, x)) {
        this.drawColumns(
          ctx,
          dpr,
          Math.max(from, x),
          to,
          timeOf,
          top,
          body,
          band.selected ? theme.accent : theme.inkWeak,
        );
      }
      x = Math.max(x, to);
    }
    if (x < fileTo) {
      this.drawColumns(
        ctx,
        dpr,
        x,
        fileTo,
        timeOf,
        top,
        body,
        withAlpha(theme.inkWeak, 0.45),
      );
    }

    // What hasn't arrived yet is a flat line.
    const loaded = this.state.waveform?.complete
      ? duration
      : (this.state.waveform?.seconds ?? 0);
    const pendingFrom = clamp(xOf(loaded), fileFrom, fileTo);
    if (pendingFrom < fileTo) {
      ctx.fillStyle = theme.edge;
      ctx.fillRect(pendingFrom, top + body / 2, fileTo - pendingFrom, 1);
    }

    this.drawRuler(ctx, center, pxPerSec, duration);

    // Each track's edges, and above its stretch of the waveform a bar with
    // its title at the left (or at the waveform's left, while its own is
    // scrolled off).
    ctx.font = `11px ${this.fontFamily}`;
    ctx.textBaseline = "middle";
    for (const band of bands) {
      ctx.fillStyle = band.selected ? theme.accent : withAlpha(theme.ink, 0.45);
      const line = band.selected ? 2 : 1;
      ctx.fillRect(Math.round(band.from) - line / 2, lane, line, height - lane);
      ctx.fillRect(Math.round(band.to) - line / 2, lane, line, height - lane);
      const from = Math.max(band.from, -4);
      const to = Math.min(band.to, width + 4);
      ctx.fillStyle = band.selected ? theme.accent : withAlpha(theme.ink, 0.16);
      ctx.fillRect(from + 1, lane + 1, Math.max(to - from - 2, 0), LANE_PX - 2);
      const labelFrom = Math.max(band.from, 0) + 6;
      const room = Math.min(band.to, width) - labelFrom - 6;
      if (room > 16) {
        ctx.fillStyle = band.selected ? "rgb(255 255 255)" : theme.ink;
        ctx.fillText(
          this.fitText(ctx, band.track.title, room),
          labelFrom,
          lane + LANE_PX / 2 + 0.5,
        );
      }
      if (band.selected) {
        this.drawGrip(ctx, band.from, "start");
        this.drawGrip(ctx, band.to, "end");
      }
    }

    // The playhead: fixed, down the middle.
    const mid = Math.round(width / 2);
    ctx.fillStyle = theme.ink;
    ctx.fillRect(mid - 0.75, 0, 1.5, height);
    ctx.beginPath();
    ctx.moveTo(mid - 5, 0);
    ctx.lineTo(mid + 5, 0);
    ctx.lineTo(mid, 7);
    ctx.closePath();
    ctx.fill();
  }

  private drawRuler(
    ctx: CanvasRenderingContext2D,
    center: number,
    pxPerSec: number,
    duration: number,
  ): void {
    const { width, theme } = this;
    const step = rulerStep(pxPerSec);
    const decimals = rulerDecimals(step);
    const first = Math.max(
      Math.ceil(this.timeAt(0, center) / step - 1e-9) * step,
      0,
    );
    const last = Math.min(this.timeAt(width, center), duration);
    ctx.font = `10px ${this.fontFamily}`;
    ctx.textBaseline = "top";
    for (let t = first; t <= last + 1e-9; t += step) {
      const x = Math.round(this.xOf(t, center));
      ctx.fillStyle = theme.edge;
      ctx.fillRect(x, RULER_PX - 5, 1, 5);
      ctx.fillStyle = theme.inkWeak;
      ctx.fillText(formatPosition(t, decimals), x + 3, 3);
    }
  }

  /** The grip at the foot of a marker of the selected track: a tab on the
   * track's side of the line, with two ridges to say it can be dragged. */
  private drawGrip(ctx: CanvasRenderingContext2D, line: number, edge: Edge) {
    const { height, theme } = this;
    const x =
      edge === "start" ? Math.round(line) : Math.round(line) - GRIP_WIDTH_PX;
    const y = height - GRIP_HEIGHT_PX;
    const r = 4;
    ctx.fillStyle = theme.accent;
    ctx.beginPath();
    if (edge === "start") {
      ctx.moveTo(x, y);
      ctx.lineTo(x + GRIP_WIDTH_PX - r, y);
      ctx.arcTo(x + GRIP_WIDTH_PX, y, x + GRIP_WIDTH_PX, y + r, r);
      ctx.lineTo(x + GRIP_WIDTH_PX, height);
      ctx.lineTo(x, height);
    } else {
      ctx.moveTo(x + GRIP_WIDTH_PX, y);
      ctx.lineTo(x + r, y);
      ctx.arcTo(x, y, x, y + r, r);
      ctx.lineTo(x, height);
      ctx.lineTo(x + GRIP_WIDTH_PX, height);
    }
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "rgb(255 255 255 / 0.9)";
    const ridge = x + GRIP_WIDTH_PX / 2;
    ctx.fillRect(ridge - 2.5, y + 6, 1.5, GRIP_HEIGHT_PX - 12);
    ctx.fillRect(ridge + 1, y + 6, 1.5, GRIP_HEIGHT_PX - 12);
  }

  /** `text`, cut short with an ellipsis if it's wider than `room`. */
  private fitText(
    ctx: CanvasRenderingContext2D,
    text: string,
    room: number,
  ): string {
    if (ctx.measureText(text).width <= room) return text;
    let low = 0;
    let high = text.length;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (ctx.measureText(`${text.slice(0, mid)}…`).width <= room) low = mid;
      else high = mid - 1;
    }
    return low === 0 ? "" : `${text.slice(0, low).trimEnd()}…`;
  }

  private drawOverview(dpr: number, center: number): void {
    const ctx = this.overview.getContext("2d");
    if (!ctx) return;
    const width = this.overviewWidth;
    const height = this.overviewHeight;
    const { theme } = this;
    const duration = this.state.duration;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = theme.sheet;
    ctx.fillRect(0, 0, width, height);
    if (duration === null || duration <= 0 || width <= 0) return;
    const xOf = (seconds: number) => (seconds / duration) * width;
    const timeOf = (x: number) => (x / width) * duration;

    const bands = this.bands(xOf, width);
    for (const band of bands) {
      ctx.fillStyle = band.selected
        ? withAlpha(theme.accent, 0.2)
        : withAlpha(theme.ink, 0.1);
      ctx.fillRect(band.from, 0, Math.max(band.to - band.from, 1), height);
    }
    let x = 0;
    const faint = withAlpha(theme.inkWeak, 0.45);
    for (const band of bands) {
      if (band.from > x) {
        this.drawColumns(ctx, dpr, x, band.from, timeOf, 0, height, faint);
      }
      if (band.to > Math.max(band.from, x)) {
        this.drawColumns(
          ctx,
          dpr,
          Math.max(band.from, x),
          band.to,
          timeOf,
          0,
          height,
          band.selected ? theme.accent : theme.inkWeak,
        );
      }
      x = Math.max(x, band.to);
    }
    if (x < width) {
      this.drawColumns(ctx, dpr, x, width, timeOf, 0, height, faint);
    }
    // Each track's edges, so two that meet can be told apart.
    for (const band of bands) {
      ctx.fillStyle = band.selected ? theme.accent : withAlpha(theme.ink, 0.4);
      ctx.fillRect(Math.round(band.from), 0, 1, height);
      ctx.fillRect(Math.round(band.to) - 1, 0, 1, height);
    }

    // What the waveform above is showing, as a window on the file, and the
    // playhead in the middle of it.
    if (this.pxPerSec !== null) {
      const half = this.width / 2 / this.pxPerSec;
      const from = clamp(xOf(center - half), 0, width);
      const to = clamp(xOf(center + half), 0, width);
      ctx.fillStyle = withAlpha(theme.ink, 0.1);
      ctx.fillRect(from, 0, Math.max(to - from, 1), height);
      ctx.strokeStyle = withAlpha(theme.ink, 0.55);
      ctx.lineWidth = 1;
      ctx.strokeRect(from + 0.5, 0.5, Math.max(to - from - 1, 1), height - 1);
    }
    ctx.fillStyle = theme.ink;
    ctx.fillRect(Math.round(xOf(center)) - 0.75, 0, 1.5, height);
  }
}
