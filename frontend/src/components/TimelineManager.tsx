import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
} from "react";
import { trackWaveformUrl } from "api-client";
import {
  addKindAt,
  formatPosition,
  markerIsClear,
  timelineChanged,
  timelineProblems,
  trackAt,
  trackEnd,
  trackStart,
  type Edge,
  type TimelineTrack,
  type TrackProblems,
} from "../audio/timeline";
import { TimelineView } from "../audio/timelineView";
import { loadWaveform, Waveform } from "../audio/waveform";
import { Icons, type IconComponent } from "../icons";
import { selectTimelineDuration } from "../stores/app";
import { useApp, useAppActions, useStores } from "../stores/react";
import { PLAY_BUTTON_CLASS, PlaybackError, PlayButtonFace } from "./NowPlaying";
import IconButton from "./ui/IconButton";
import { Modal } from "./ui/Modal";
import { useTooltip } from "./ui/Tooltip";
import { cx } from "./ui/cx";

// The timeline manager: a dialog on the audio file the playing track plays
// from, for marking out which stretch of the file each track on it is. Raised
// from the now-playing bar's menu, whose place it takes while it's open: the
// track goes on playing, with its transport here instead.
//
// What it's for (see `audio/timeline.ts` for the model):
//
// - cropping a track: an intro or an outro left out, by moving the track's
//   start or end marker in from the end of the file;
// - a file that holds several songs: the track is cut in two wherever one
//   song gives way to the next, each piece a track of its own.
//
// The waveform is drawn by `audio/timelineView.ts`, which also takes the
// gestures on it. Everything else here is ordinary controls: nothing can only
// be done on the canvas, and every marker can be set from a button, at the
// playhead.
//
// Playback here is of the whole file, but it stops at the selected track's
// end marker when it gets there from before it, so the end of the track can
// be heard as it will play. From past the marker it plays on.
//
// Nothing is written until Save. Closing with changes unsaved asks first.

const EMPTY_TRACKS: readonly TimelineTrack[] = [];

/** How far an arrow key moves the playhead, and how far with Shift held. */
const NUDGE_SECS = 1;
const FINE_NUDGE_SECS = 0.1;

const BUTTON_CLASS =
  "control text-ink border-edge enabled:hover:bg-hover flex shrink-0 items-center gap-1.5 rounded-md disabled:opacity-40";

const INPUT_CLASS =
  "control bg-panel border-edge text-ink placeholder:text-ink-weak focus:border-accent min-w-0 rounded-md outline-none disabled:opacity-60";

/** A file's name, from where it is in the collection. */
function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** Whether a key pressed on `target` is the target's own to use: text being
 * typed, or (for Space) a button being pressed. */
function keyBelongsTo(target: EventTarget | null, key: string): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest("input, textarea, select, [contenteditable=true]")) {
    return true;
  }
  return key === " " && target.closest("button, a[href]") !== null;
}

export default function TimelineManager(): JSX.Element | null {
  const open = useApp((s) => s.timeline !== null);
  // Its own body, so everything it holds (the zoom, the waveform) starts
  // afresh each time it's opened.
  return open ? <TimelineDialog /> : null;
}

function TimelineDialog(): JSX.Element {
  const status = useApp((s) => s.timeline?.status ?? "loading");
  const error = useApp((s) => s.timeline?.error ?? null);
  const saving = useApp((s) => s.timeline?.saving ?? false);
  const path = useApp((s) => s.timeline?.file?.path ?? null);
  const saved = useApp((s) => s.timeline?.saved ?? EMPTY_TRACKS);
  const tracks = useApp((s) => s.timeline?.tracks ?? EMPTY_TRACKS);
  const duration = useApp(selectTimelineDuration);
  const actions = useAppActions();
  // Whether the user has asked to close with changes unsaved, and is being
  // asked whether they meant it.
  const [confirming, setConfirming] = useState(false);

  const changed = useMemo(
    () => timelineChanged(saved, tracks),
    [saved, tracks],
  );
  const problems = useMemo(
    () =>
      duration === null
        ? new Map<string, TrackProblems>()
        : timelineProblems(tracks, duration),
    [tracks, duration],
  );

  // The keyboard's transport, for as long as the dialog is up: the global
  // shortcuts stand down under a dialog, and Space is too useful here to do
  // without.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (keyBelongsTo(e.target, e.key)) return;
      if (e.key === " ") {
        e.preventDefault();
        actions.togglePlayPause();
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        const step = e.shiftKey ? FINE_NUDGE_SECS : NUDGE_SECS;
        actions.seek(
          actions.playbackPosition() + (e.key === "ArrowLeft" ? -step : step),
        );
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [actions]);

  const requestClose = () => {
    if (saving) return;
    if (changed) setConfirming(true);
    else actions.closeTimeline();
  };

  const ready = status === "ready" && duration !== null;
  const canSave = ready && changed && problems.size === 0 && !saving;

  return (
    <Modal
      title="Manage timeline"
      subtitle={path === null ? undefined : fileName(path)}
      onClose={requestClose}
      width="760px"
      footer={
        confirming ? (
          <>
            <span className="text-ink mr-auto text-sm">
              Discard the changes you haven&rsquo;t saved?
            </span>
            <button
              type="button"
              className={BUTTON_CLASS}
              onClick={() => setConfirming(false)}
            >
              Keep editing
            </button>
            <button
              type="button"
              className="control bg-danger rounded-md text-white"
              onClick={() => actions.closeTimeline()}
            >
              Discard
            </button>
          </>
        ) : (
          <>
            {saving ? (
              <span className="text-ink-weak mr-auto flex items-center gap-2 text-sm">
                <Icons.Spinner className="size-4" />
                Saving…
              </span>
            ) : (
              status === "ready" &&
              error !== null && (
                <span
                  role="alert"
                  className="text-danger mr-auto min-w-0 text-sm break-words"
                >
                  {error}
                </span>
              )
            )}
            <button
              type="button"
              className="control bg-accent text-panel rounded-md disabled:opacity-40"
              disabled={!canSave}
              onClick={() => void actions.saveTimeline()}
            >
              Save
            </button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-3">
        <TimelineStage />
        {status === "error" ? (
          <p role="alert" className="text-danger text-sm">
            {error ?? "The file's tracks couldn't be loaded"}
          </p>
        ) : (
          <>
            <MarkerControls />
            <TrackList problems={problems} />
          </>
        )}
      </div>
    </Modal>
  );
}

/** The waveform, the strip showing the whole file under it, and the
 * transport: play and pause, where the playhead is, and the zoom. */
function TimelineStage(): JSX.Element {
  const stores = useStores();
  const actions = useAppActions();
  const trackId = useApp((s) => s.timeline?.trackId);
  const playing = useApp((s) => s.playback.playing);
  const loading = useApp((s) => s.playback.loading);
  const playbackError = useApp((s) => s.playback.error);
  const position = useApp((s) => s.playback.position);
  const duration = useApp(selectTimelineDuration);
  const mainRef = useRef<HTMLCanvasElement>(null);
  const overviewRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<TimelineView | undefined>(undefined);
  const [zoom, setZoom] = useState({ canZoomIn: false, canZoomOut: false });
  // Where the waveform has been dragged to, until the audio is moved there.
  const [scrub, setScrub] = useState<number | null>(null);
  const [waveform, setWaveform] = useState<{
    state: "loading" | "ready" | "failed";
    message?: string;
  }>({ state: "loading" });
  const { triggerProps, tooltip } = useTooltip({
    label: playbackError !== null ? "Retry" : playing ? "Pause" : "Play",
  });

  // The view, for the dialog's life: made over the canvases, sized to them,
  // repainted when the theme changes, and fed from the store.
  useLayoutEffect(() => {
    const main = mainRef.current;
    const overview = overviewRef.current;
    if (!main || !overview) return;
    const store = stores.app.store;
    const view = new TimelineView(main, overview, {
      position: () => actions.playbackPosition(),
      seek: (seconds) => actions.seek(seconds),
      pick: (seconds) => {
        const s = store.getState();
        const length = selectTimelineDuration(s);
        if (!s.timeline || length === null) return;
        const track = trackAt(s.timeline.tracks, seconds, length);
        if (track) actions.selectTimelineTrack(track.id);
      },
      moveMarker: (id, edge, seconds) =>
        actions.setTimelineMarker(id, edge, seconds),
      scrubbing: setScrub,
      zoomed: setZoom,
    });
    viewRef.current = view;

    const ro = new ResizeObserver(() => view.resize());
    ro.observe(main);
    ro.observe(overview);
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onTheme = () => view.refreshTheme();
    mq.addEventListener("change", onTheme);
    const mo = new MutationObserver(onTheme);
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    const subscriptions = [
      store.subscribe(
        selectTimelineDuration,
        (length) => view.setState({ duration: length }),
        { fireImmediately: true },
      ),
      store.subscribe(
        (s) => s.timeline?.tracks ?? EMPTY_TRACKS,
        (tracks) => view.setState({ tracks }),
        { fireImmediately: true },
      ),
      store.subscribe(
        (s) => s.timeline?.selected ?? null,
        (selected) => view.setState({ selected }),
        { fireImmediately: true },
      ),
      store.subscribe(
        (s) => s.playback.playing,
        (isPlaying) => view.setState({ playing: isPlaying }),
        { fireImmediately: true },
      ),
      // While it's still, the playhead only moves when it's put somewhere.
      store.subscribe(
        (s) => s.playback.position,
        () => view.invalidate(),
      ),
    ];

    return () => {
      for (const unsubscribe of subscriptions) unsubscribe();
      ro.disconnect();
      mq.removeEventListener("change", onTheme);
      mo.disconnect();
      view.destroy();
      viewRef.current = undefined;
    };
  }, [stores, actions]);

  // The waveform, fetched as the dialog opens and drawn as it arrives.
  useEffect(() => {
    if (trackId === undefined) return;
    const data = new Waveform();
    const controller = new AbortController();
    viewRef.current?.setState({ waveform: data });
    loadWaveform(
      trackWaveformUrl(trackId),
      data,
      () => viewRef.current?.invalidate(),
      controller.signal,
    ).then(
      () => setWaveform({ state: "ready" }),
      (err: unknown) => {
        if (controller.signal.aborted) return;
        console.error("waveform load failed", err);
        setWaveform({
          state: "failed",
          message:
            err instanceof Error && err.message !== ""
              ? err.message
              : "The waveform couldn't be loaded",
        });
      },
    );
    return () => controller.abort();
  }, [trackId]);

  const shown = scrub ?? position;

  return (
    <div className="flex flex-col gap-2">
      <div className="border-edge relative overflow-hidden rounded-md border">
        <canvas
          ref={mainRef}
          role="img"
          aria-label="Waveform"
          data-testid="timeline-waveform"
          className="block h-36 w-full touch-none select-none sm:h-44"
        />
        <canvas
          ref={overviewRef}
          role="img"
          aria-label="Whole file"
          data-testid="timeline-overview"
          className="border-edge block h-8 w-full cursor-pointer touch-none border-t select-none"
        />
        {waveform.state !== "ready" && (
          <div
            className={cx(
              "bg-panel/85 pointer-events-none absolute top-6 right-1.5 flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[11px]",
              waveform.state === "failed" ? "text-danger" : "text-ink-weak",
            )}
          >
            {waveform.state === "loading" ? (
              <>
                <Icons.Spinner className="size-3" />
                Loading waveform…
              </>
            ) : (
              waveform.message
            )}
          </div>
        )}
      </div>
      <div className="flex items-center gap-3">
        <button
          type="button"
          {...triggerProps}
          aria-busy={loading}
          className={PLAY_BUTTON_CLASS}
          onClick={() => actions.togglePlayPause()}
        >
          <PlayButtonFace
            playing={playing}
            loading={loading}
            failed={playbackError !== null}
          />
        </button>
        {tooltip}
        {playbackError !== null ? (
          <div className="min-w-0 flex-1">
            <PlaybackError message={playbackError} />
          </div>
        ) : (
          <div
            data-testid="timeline-position"
            className="text-ink min-w-0 flex-1 truncate text-sm tabular-nums"
          >
            {formatPosition(shown)}
            <span className="text-ink-weak">
              {" / "}
              {duration === null ? "-:--" : formatPosition(duration)}
            </span>
          </div>
        )}
        <IconButton
          icon={Icons.ZoomOut}
          label="Zoom out"
          disabled={!zoom.canZoomOut}
          onClick={() => viewRef.current?.zoomBy(0.5)}
        />
        <IconButton
          icon={Icons.ZoomIn}
          label="Zoom in"
          disabled={!zoom.canZoomIn}
          onClick={() => viewRef.current?.zoomBy(2)}
        />
      </div>
    </div>
  );
}

/** The selected track's two markers, a row each: where it is, and the
 * buttons that put it at the playhead, put the playhead at it, and clear
 * it. */
function MarkerControls(): JSX.Element | null {
  const track = useApp((s) =>
    s.timeline?.tracks.find((t) => t.id === s.timeline?.selected),
  );
  const tracks = useApp((s) => s.timeline?.tracks ?? EMPTY_TRACKS);
  const duration = useApp(selectTimelineDuration);
  const busy = useApp((s) => s.timeline?.saving ?? false);
  const several = tracks.length > 1;
  if (!track) return null;
  const disabled = duration === null || busy;
  return (
    <div className="flex flex-col gap-1">
      {several && (
        <div className="text-ink-weak truncate text-xs">
          Markers of{" "}
          <span className="text-ink">{track.title || "this track"}</span>
        </div>
      )}
      {/* One grid for both rows, so their buttons line up. */}
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-1.5 gap-y-1 sm:grid-cols-[auto_minmax(0,1fr)_auto_auto_auto]">
        <MarkerRow
          edge="start"
          track={track}
          tracks={tracks}
          duration={duration}
          disabled={disabled}
        />
        <MarkerRow
          edge="end"
          track={track}
          tracks={tracks}
          duration={duration}
          disabled={disabled}
        />
      </div>
    </div>
  );
}

const MARKER_TEXT: Record<
  Edge,
  {
    name: string;
    set: string;
    goTo: string;
    goToIcon: IconComponent;
    clear: string;
  }
> = {
  start: {
    name: "Start",
    set: "Set start here",
    goTo: "Go to start",
    goToIcon: Icons.GoToStart,
    clear: "Clear start marker",
  },
  end: {
    name: "End",
    set: "Set end here",
    goTo: "Go to end",
    goToIcon: Icons.GoToEnd,
    clear: "Clear end marker",
  },
};

/** A marker's text buttons: halves of their line on a narrow screen. */
const MARKER_BUTTON_CLASS = "max-sm:flex-1 max-sm:justify-center";

function MarkerRow(props: {
  edge: Edge;
  track: TimelineTrack;
  tracks: readonly TimelineTrack[];
  duration: number | null;
  disabled: boolean;
}): JSX.Element {
  const { edge, track, tracks, duration, disabled } = props;
  const actions = useAppActions();
  const text = MARKER_TEXT[edge];
  const GoToIcon = text.goToIcon;
  const at =
    duration === null
      ? null
      : edge === "start"
        ? trackStart(track)
        : trackEnd(track, duration);
  const clear =
    duration === null || markerIsClear(tracks, track.id, edge, duration);
  return (
    // A line to a marker; on a narrow screen, its buttons take a second line,
    // under the rest.
    <div className="col-span-3 grid grid-cols-subgrid items-center gap-y-1 sm:col-span-5">
      <span className="text-ink-weak w-9 text-xs">{text.name}</span>
      <span
        data-testid={`timeline-${edge}`}
        className="text-ink min-w-0 truncate text-sm tabular-nums"
      >
        {at === null ? "-:--" : formatPosition(at)}
      </span>
      <div className="col-span-3 flex gap-1.5 sm:contents">
        <button
          type="button"
          className={cx(BUTTON_CLASS, MARKER_BUTTON_CLASS)}
          disabled={disabled}
          onClick={() =>
            actions.setTimelineMarker(
              track.id,
              edge,
              actions.playbackPosition(),
            )
          }
        >
          <Icons.SetMarker className="size-4" />
          {text.set}
        </button>
        <button
          type="button"
          className={cx(BUTTON_CLASS, MARKER_BUTTON_CLASS)}
          disabled={at === null}
          onClick={() => {
            if (at !== null) actions.seek(at);
          }}
        >
          <GoToIcon className="size-4" />
          {text.goTo}
        </button>
      </div>
      <span className="col-start-3 row-start-1 flex sm:col-start-auto sm:row-start-auto">
        <IconButton
          icon={Icons.Clear}
          label={text.clear}
          disabled={disabled || clear}
          onClick={() => actions.resetTimelineMarker(track.id, edge)}
        />
      </span>
    </div>
  );
}

/** The tracks on the file, in the order they come in it, each with its
 * number and title to edit, and the button that adds another at the
 * playhead. */
function TrackList(props: {
  problems: ReadonlyMap<string, TrackProblems>;
}): JSX.Element {
  const tracks = useApp((s) => s.timeline?.tracks ?? EMPTY_TRACKS);
  const selected = useApp((s) => s.timeline?.selected ?? null);
  const duration = useApp(selectTimelineDuration);
  const busy = useApp((s) => s.timeline?.saving ?? false);
  const ready = useApp((s) => s.timeline?.status === "ready");
  // What adding a track at the playhead would do there, which is what the
  // button says.
  const addKind = useApp((s) =>
    s.timeline?.status !== "ready" || duration === null
      ? null
      : addKindAt(s.timeline.tracks, s.playback.position, duration),
  );
  const actions = useAppActions();
  const AddIcon = addKind === "fill" ? Icons.Add : Icons.SplitTrack;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <span className="text-ink-weak min-w-0 flex-1 truncate text-xs">
          {tracks.length === 1
            ? "1 track in this file"
            : `${tracks.length} tracks in this file`}
        </span>
        <button
          type="button"
          className={BUTTON_CLASS}
          disabled={addKind === null || busy}
          onClick={() => actions.addTimelineTrack(actions.playbackPosition())}
        >
          <AddIcon className="size-4" />
          {addKind === "fill" ? "Add track here" : "Split track here"}
        </button>
      </div>
      <ul
        aria-label="Tracks in this file"
        className="border-edge max-h-[32vh] min-h-0 overflow-y-auto overscroll-contain rounded-md border"
      >
        {tracks.map((track) => (
          <TrackRow
            key={track.id}
            track={track}
            selected={track.id === selected}
            duration={duration}
            problems={props.problems.get(track.id)}
            disabled={busy}
          />
        ))}
        {tracks.length === 0 && (
          <li className="text-ink-weak flex h-[34px] items-center gap-2 px-2 text-sm">
            {!ready && <Icons.Spinner className="size-4" />}
            {ready ? "No tracks" : "Loading…"}
          </li>
        )}
      </ul>
    </div>
  );
}

function TrackRow(props: {
  track: TimelineTrack;
  selected: boolean;
  duration: number | null;
  problems: TrackProblems | undefined;
  disabled: boolean;
}): JSX.Element {
  const { track, selected, duration, problems, disabled } = props;
  const actions = useAppActions();
  const rowRef = useRef<HTMLLIElement>(null);
  // A track picked on the waveform may be out of sight in the list.
  useEffect(() => {
    if (selected) rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  const problem =
    problems?.overlap ?? problems?.title ?? problems?.trackNumber ?? null;
  const select = () => {
    if (!selected) actions.selectTimelineTrack(track.id);
  };
  return (
    <li
      ref={rowRef}
      aria-current={selected ? "true" : undefined}
      className={cx(
        "border-edge flex flex-col gap-0.5 border-b px-2 py-1.5 last:border-b-0",
        selected ? "bg-accent/10" : "hover:bg-hover",
      )}
      onClick={select}
    >
      <div className="flex items-center gap-1.5">
        <input
          type="text"
          inputMode="decimal"
          aria-label="Track number"
          aria-invalid={problems?.trackNumber !== undefined}
          placeholder="#"
          className={cx(
            INPUT_CLASS,
            "w-12 shrink-0 text-right tabular-nums",
            problems?.trackNumber !== undefined && "border-danger",
          )}
          value={track.trackNumber}
          disabled={disabled}
          onFocus={select}
          onChange={(e) =>
            actions.setTimelineTrackNumber(track.id, e.currentTarget.value)
          }
        />
        <input
          type="text"
          aria-label="Title"
          aria-invalid={problems?.title !== undefined}
          placeholder="Title"
          className={cx(
            INPUT_CLASS,
            "flex-1",
            problems?.title !== undefined && "border-danger",
          )}
          value={track.title}
          disabled={disabled}
          onFocus={select}
          onChange={(e) =>
            actions.setTimelineTitle(track.id, e.currentTarget.value)
          }
        />
        {track.added && (
          <IconButton
            icon={Icons.Delete}
            label="Remove new track"
            disabled={disabled}
            onClick={(e) => {
              e.stopPropagation();
              actions.removeTimelineTrack(track.id);
            }}
          />
        )}
      </div>
      <div className="flex items-center gap-2 pl-[54px] text-xs">
        <span className="text-ink-weak tabular-nums">
          {duration === null
            ? "-:--"
            : `${formatPosition(trackStart(track))} – ${formatPosition(trackEnd(track, duration))}`}
        </span>
        {track.added && <span className="text-accent">New</span>}
        {problem !== null && (
          <span role="alert" className="text-danger truncate">
            {problem}
          </span>
        )}
      </div>
    </li>
  );
}
