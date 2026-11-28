// The timeline manager's actions, and the stretches of their files that tracks
// are, which the audio engine plays by.
//
// Split out of `actions.ts` for its size alone: `createTimelineActions` is
// called once, from `createAppActions`, with the few things of its that this
// needs, and what it returns is spread into the app's actions.

import { dml } from "api-client";
import type { Player, TrackRegion } from "../../audio/engine";
import {
  addTrackAt,
  moveMarker,
  removeAddedTrack,
  resetMarker,
  timelineChanged,
  timelineOperations,
  timelineProblems,
  trackRegions,
  type Edge,
  type TimelineTrack,
} from "../../audio/timeline";
import {
  fetchFileTimeline,
  fetchTrackRegions,
  fetchTrackSources,
} from "../../api/timeline";
import { castDraft } from "immer";
import type { TimelineState } from "./state";
import { selectTimelineDuration } from "./selectors";
import type { AppVanillaStore } from "./vanillaStore";

export interface TimelineActions {
  /** Reads which stretch of its file each track is, for the audio engine to
   * play by. A boot load, and run again whenever a track is played. */
  loadTrackRegions: () => Promise<void>;
  /** Opens the timeline manager on the playing track's audio file. Playback
   * goes on as it was, over the whole file from here on (the now-playing bar
   * gives way to the dialog). A no-op with nothing loaded. */
  openTimeline: () => void;
  /** Closes the timeline manager, dropping any edits that weren't saved, and
   * gives playback back to the now-playing bar: still going, if it was. */
  closeTimeline: () => void;
  /** Chooses the track whose markers the timeline manager sets. */
  selectTimelineTrack: (id: string) => void;
  /** Moves a marker of track `id` to `seconds` into the file: as near as the
   * neighboring tracks, and the track's other marker, allow. */
  setTimelineMarker: (id: string, edge: Edge, seconds: number) => void;
  /** Clears a marker of track `id`: it goes back to the end of the file, or
   * to the neighboring track. */
  resetTimelineMarker: (id: string, edge: Edge) => void;
  /** Adds a track at `seconds` into the file, and selects it: the second half
   * of the track there, cut in two, or the whole of a stretch no track
   * covers. */
  addTimelineTrack: (seconds: number) => void;
  /** Takes back a track added since the timeline manager opened. */
  removeTimelineTrack: (id: string) => void;
  setTimelineTitle: (id: string, title: string) => void;
  setTimelineTrackNumber: (id: string, text: string) => void;
  /** Plays the file from `from` seconds into it, stopping at `until` when
   * that's given: the previews of how a track starts and ends. Called from
   * the click itself. */
  playTimelineRange: (from: number, until: number | null) => void;
  /** Saves the tracks as edited, then closes the timeline manager. A save
   * that fails leaves it open, saying why. */
  saveTimeline: () => Promise<void>;
  /** How far into the track playback is right now, read from the engine
   * rather than from state (which follows it a few times a second): what the
   * timeline manager's waveform scrolls by. The file's position, while the
   * timeline manager is open. */
  playbackPosition: () => number;
}

/** What the timeline's actions need of the rest of the app's. */
export interface TimelineDeps {
  store: AppVanillaStore;
  /** The audio engine, once there is one. */
  player: () => Player | undefined;
  /** Mirrors the engine's transport state into the store. */
  syncTransport: () => void;
  /** Reads the playing track's title and artists again. */
  loadMetadata: (id: string) => Promise<void>;
  /** Runs page `tabId`'s query again, as a refresh. */
  refreshPage: (tabId: string) => void;
  showToast: (text: string) => void;
  newId: () => string;
}

function sameRegion(a: TrackRegion | undefined, b: TrackRegion | undefined) {
  return (
    a === b ||
    (a !== undefined &&
      b !== undefined &&
      a.file === b.file &&
      a.start === b.start &&
      a.end === b.end)
  );
}

export function createTimelineActions(deps: TimelineDeps): {
  actions: TimelineActions;
  /** The stretch of its file that track `id` is, for the audio engine. */
  regionOf: (id: string) => TrackRegion | undefined;
  /** Takes what a fresh read of track `id` says its stretch is (`null` for
   * its whole file), telling the engine when that's news. */
  noteRegion: (id: string, region: TrackRegion | null) => void;
  /** Closes the timeline manager without touching the engine, for when the
   * playing track is going away anyway. */
  dropTimeline: () => void;
} {
  const { store } = deps;
  const get = store.getState;
  const set = store.setState;

  // Which stretch of its file each track is, for every track that isn't its
  // whole file. Non-reactive: only the engine reads it.
  let regions = new Map<string, TrackRegion>();
  /** The latest read of the regions: an earlier one answering late is
   * dropped. */
  let regionsRun = 0;
  /** The latest opening of the timeline manager, likewise. */
  let openRun = 0;

  const noteRegion = (id: string, region: TrackRegion | null) => {
    const was = regions.get(id);
    if (sameRegion(was, region ?? undefined)) return;
    if (region === null) regions.delete(id);
    else regions.set(id, region);
    deps.player()?.regionsChanged();
    deps.syncTransport();
  };

  /** Edits the open timeline's tracks, when it's ready to be edited: its
   * file's length is known. */
  const edit = (
    change: (
      timeline: TimelineState,
      duration: number,
    ) => Partial<Pick<TimelineState, "tracks" | "selected">> | undefined,
  ) => {
    const s = get();
    const timeline = s.timeline;
    const duration = selectTimelineDuration(s);
    if (timeline?.status !== "ready" || timeline.saving || duration === null) {
      return;
    }
    const next = change(timeline, duration);
    if (!next) return;
    set((d) => {
      if (!d.timeline) return;
      if (next.tracks) d.timeline.tracks = castDraft(next.tracks);
      if (next.selected !== undefined) d.timeline.selected = next.selected;
      d.timeline.error = null;
    });
  };

  const patchTrack = (id: string, patch: Partial<TimelineTrack>) =>
    edit((timeline) => ({
      tracks: timeline.tracks.map((track) =>
        track.id === id ? { ...track, ...patch } : track,
      ),
    }));

  const dropTimeline = () => {
    openRun++;
    if (get().timeline === null) return;
    set((s) => {
      s.timeline = null;
    });
  };

  const actions: TimelineActions = {
    loadTrackRegions: async () => {
      const run = ++regionsRun;
      let read: Map<string, TrackRegion>;
      try {
        read = await fetchTrackRegions();
      } catch (err) {
        console.error("track regions fetch failed", err);
        return;
      }
      if (run !== regionsRun) return;
      const changed =
        read.size !== regions.size ||
        [...read].some(([id, region]) => !sameRegion(regions.get(id), region));
      regions = read;
      if (!changed) return;
      deps.player()?.regionsChanged();
      deps.syncTransport();
    },

    openTimeline: () => {
      const trackId = get().currentTrack?.id;
      const player = deps.player();
      if (trackId === undefined || !player || get().timeline) return;
      const run = ++openRun;
      set((s) => {
        s.timeline = {
          trackId,
          status: "loading",
          error: null,
          file: null,
          saved: [],
          tracks: [],
          selected: trackId,
          saving: false,
        };
      });
      player.inspect(true);
      deps.syncTransport();
      const current = () => openRun === run && get().timeline !== null;
      fetchFileTimeline(trackId).then(
        (found) => {
          if (!current()) return;
          set((s) => {
            if (!s.timeline) return;
            if (!found) {
              s.timeline.status = "error";
              s.timeline.error = "The track is no longer in the library";
              return;
            }
            s.timeline.status = "ready";
            s.timeline.file = found.file;
            s.timeline.saved = castDraft(found.tracks);
            s.timeline.tracks = castDraft(found.tracks);
          });
        },
        (err: unknown) => {
          console.error("timeline fetch failed", err);
          if (!current()) return;
          set((s) => {
            if (!s.timeline) return;
            s.timeline.status = "error";
            s.timeline.error = "The file's tracks couldn't be loaded";
          });
        },
      );
    },

    closeTimeline: () => {
      if (get().timeline === null) return;
      dropTimeline();
      deps.player()?.inspect(false);
      deps.syncTransport();
    },

    selectTimelineTrack: (id) =>
      edit((timeline) =>
        timeline.tracks.some((track) => track.id === id)
          ? { selected: id }
          : undefined,
      ),

    setTimelineMarker: (id, edge, seconds) =>
      edit((timeline, duration) => ({
        tracks: moveMarker(timeline.tracks, id, edge, seconds, duration),
      })),

    resetTimelineMarker: (id, edge) =>
      edit((timeline, duration) => ({
        tracks: resetMarker(timeline.tracks, id, edge, duration),
      })),

    addTimelineTrack: (seconds) =>
      edit((timeline, duration) => {
        const id = deps.newId();
        const tracks = addTrackAt(
          timeline.tracks,
          seconds,
          duration,
          id,
          timeline.trackId,
        );
        return tracks ? { tracks, selected: id } : undefined;
      }),

    removeTimelineTrack: (id) =>
      edit((timeline, duration) => {
        const tracks = removeAddedTrack(timeline.tracks, id, duration);
        if (tracks.length === timeline.tracks.length) return undefined;
        return {
          tracks,
          // The track it was cut from is the nearest thing to it that's left.
          selected:
            timeline.selected === id
              ? (timeline.tracks.find((track) => track.id === id)?.splitFrom ??
                timeline.trackId)
              : timeline.selected,
        };
      }),

    setTimelineTitle: (id, title) => patchTrack(id, { title }),
    setTimelineTrackNumber: (id, text) => patchTrack(id, { trackNumber: text }),

    playTimelineRange: (from, until) => {
      if (get().timeline === null) return;
      deps.player()?.playRange(from, until);
      deps.syncTransport();
    },

    saveTimeline: async () => {
      const s = get();
      const timeline = s.timeline;
      const duration = selectTimelineDuration(s);
      if (
        timeline?.status !== "ready" ||
        timeline.saving ||
        timeline.file === null ||
        duration === null
      ) {
        return;
      }
      const { file, saved, tracks, trackId } = timeline;
      if (!timelineChanged(saved, tracks)) {
        actions.closeTimeline();
        return;
      }
      if (timelineProblems(tracks, duration).size > 0) return;
      const run = openRun;
      const current = () => openRun === run && get().timeline !== null;
      set((d) => {
        if (!d.timeline) return;
        d.timeline.saving = true;
        d.timeline.error = null;
      });
      try {
        const copied = [
          ...new Set(tracks.flatMap((track) => track.copyOf ?? [])),
        ];
        const sources = await fetchTrackSources(copied);
        await dml({
          operations: timelineOperations(saved, tracks, file.id, sources),
        });
      } catch (err) {
        console.error("timeline save failed", err);
        if (!current()) return;
        set((d) => {
          if (!d.timeline) return;
          d.timeline.saving = false;
          d.timeline.error =
            err instanceof Error && err.message !== ""
              ? `Couldn't save: ${err.message}`
              : "Couldn't save";
        });
        return;
      }
      // The engine plays by the new stretches from here on, starting with
      // the track it goes back to as the dialog closes.
      for (const [id, region] of trackRegions(tracks, file.id)) {
        if (region === null) regions.delete(id);
        else regions.set(id, region);
      }
      if (current()) actions.closeTimeline();
      deps.player()?.regionsChanged();
      deps.syncTransport();
      const added = tracks.filter((track) => track.added).length;
      deps.showToast(
        added === 0
          ? "Timeline saved"
          : `Timeline saved, with ${added} new ${added === 1 ? "track" : "tracks"}`,
      );
      // The playing track's title may be one of the things that changed, and
      // the rows it's playing from show what was edited (and lack what was
      // added).
      const playing = get().currentTrack;
      if (playing?.id === trackId) void deps.loadMetadata(trackId);
      if (playing?.sourceTabId != null) deps.refreshPage(playing.sourceTabId);
    },

    playbackPosition: () => deps.player()?.position ?? get().playback.position,
  };

  return {
    actions,
    regionOf: (id) => regions.get(id),
    noteRegion,
    dropTimeline,
  };
}
