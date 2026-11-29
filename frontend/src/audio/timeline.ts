// The timeline manager's model: the tracks that share one audio file, each a
// stretch of it, as the user is rearranging them — and what it takes to save
// that. Pure: the store holds the tracks (`s.timeline`) and calls in here.
//
// A track's stretch is its `start_position` and `end_position`, either of
// which is NULL when the track runs to that end of the file. So a track that
// is its whole file, as nearly every track is, has neither.
//
// The one rule is that no two tracks of a file cover the same audio. Every
// change made here keeps to it: a marker stops at the neighboring track, and a
// new track is cut out of one that's there, or put where there's none.

import type { DmlOperation } from "api-client";
import type { TrackRegion } from "./engine";

/** One track on the file being managed, as edited so far. */
export interface TimelineTrack {
  /** The track's id. A track added here has one from the start, which its
   * record is saved under. */
  id: string;
  /** Not saved yet: added here, by {@link addTrackAt}. */
  added: boolean;
  /** For an added track, the saved track it takes its album, disc and
   * credits from: the one it was cut out of, or the one the timeline manager
   * was opened on. */
  copyOf: string | null;
  /** For an added track cut out of another, that other's id: removing it
   * again gives its stretch back. */
  splitFrom: string | null;
  title: string;
  /** The track number as typed, so a half-typed "12." stays as it is. */
  trackNumber: string;
  /** Where the track starts, in seconds into the file; `null` at the file's
   * start. */
  start: number | null;
  /** Where it ends; `null` at the file's end. */
  end: number | null;
}

/** Which end of a track a marker is. */
export type Edge = "start" | "end";

/** The shortest a track can be made, in seconds: enough that both of its
 * markers can still be told apart, and picked up, at any zoom. */
export const MIN_TRACK_SECS = 0.5;

/** The title a track added here starts with. */
export const NEW_TRACK_TITLE = "New track";

/** A position in a file, to the millisecond: as fine as a marker is stored,
 * so what's shown is what's saved. */
export function roundPosition(seconds: number): number {
  return Math.round(seconds * 1000) / 1000;
}

/** Where `track` starts, in seconds into the file. */
export function trackStart(track: TimelineTrack): number {
  return track.start ?? 0;
}

/** Where `track` ends, in a file `duration` seconds long. */
export function trackEnd(track: TimelineTrack, duration: number): number {
  return track.end ?? duration;
}

/** The tracks in the order they come in the file. */
export function inFileOrder(tracks: readonly TimelineTrack[]): TimelineTrack[] {
  return [...tracks].sort(
    (a, b) =>
      trackStart(a) - trackStart(b) ||
      (a.end ?? Infinity) - (b.end ?? Infinity) ||
      a.id.localeCompare(b.id),
  );
}

/** How far `track`'s markers can go without running into another track: back
 * to `floor`, on to `ceiling`. A track that already overlaps another (which
 * only data from outside the app does) is given the room it has. */
export function roomFor(
  tracks: readonly TimelineTrack[],
  id: string,
  duration: number,
): { floor: number; ceiling: number } {
  const track = tracks.find((t) => t.id === id);
  if (!track) return { floor: 0, ceiling: duration };
  const start = trackStart(track);
  const end = trackEnd(track, duration);
  let floor = 0;
  let ceiling = duration;
  for (const other of tracks) {
    if (other.id === id) continue;
    const otherStart = trackStart(other);
    const otherEnd = trackEnd(other, duration);
    // Before this one if it ends by this one's middle, else after it.
    const middle = (start + end) / 2;
    if ((otherStart + otherEnd) / 2 <= middle) {
      floor = Math.max(floor, Math.min(otherEnd, start));
    } else {
      ceiling = Math.min(ceiling, Math.max(otherStart, end));
    }
  }
  return { floor, ceiling };
}

/** `seconds` as a start marker's stored value: `null` at the file's start. */
function asStart(seconds: number): number | null {
  const at = roundPosition(seconds);
  return at <= 0 ? null : at;
}

/** `seconds` as an end marker's stored value: `null` at the file's end. */
function asEnd(seconds: number, duration: number): number | null {
  const at = roundPosition(seconds);
  return at >= roundPosition(duration) ? null : at;
}

/** Where a marker of track `id` lands when it's asked to go to `seconds`: no
 * further than the neighboring track (or the end of the file), and no closer
 * to the track's other marker than {@link MIN_TRACK_SECS}. */
export function clampMarker(
  tracks: readonly TimelineTrack[],
  id: string,
  edge: Edge,
  seconds: number,
  duration: number,
): number {
  const track = tracks.find((t) => t.id === id);
  if (!track) return seconds;
  const { floor, ceiling } = roomFor(tracks, id, duration);
  if (edge === "start") {
    const latest = trackEnd(track, duration) - MIN_TRACK_SECS;
    return roundPosition(Math.max(floor, Math.min(seconds, latest)));
  }
  const earliest = trackStart(track) + MIN_TRACK_SECS;
  return roundPosition(Math.min(ceiling, Math.max(seconds, earliest)));
}

/** The tracks with track `id`'s `edge` marker moved to `seconds`, as near as
 * {@link clampMarker} lets it. */
export function moveMarker(
  tracks: readonly TimelineTrack[],
  id: string,
  edge: Edge,
  seconds: number,
  duration: number,
): TimelineTrack[] {
  const at = clampMarker(tracks, id, edge, seconds, duration);
  return tracks.map((track) =>
    track.id !== id
      ? track
      : edge === "start"
        ? { ...track, start: asStart(at) }
        : { ...track, end: asEnd(at, duration) },
  );
}

/** The tracks with track `id`'s `edge` marker cleared: back to the end of the
 * file, or as far towards it as the neighboring track allows. */
export function resetMarker(
  tracks: readonly TimelineTrack[],
  id: string,
  edge: Edge,
  duration: number,
): TimelineTrack[] {
  const { floor, ceiling } = roomFor(tracks, id, duration);
  return moveMarker(
    tracks,
    id,
    edge,
    edge === "start" ? floor : ceiling,
    duration,
  );
}

/** Whether track `id`'s `edge` marker is as far out as it can go, so there's
 * nothing for {@link resetMarker} to do. */
export function markerIsClear(
  tracks: readonly TimelineTrack[],
  id: string,
  edge: Edge,
  duration: number,
): boolean {
  const track = tracks.find((t) => t.id === id);
  if (!track) return true;
  const { floor, ceiling } = roomFor(tracks, id, duration);
  return edge === "start"
    ? trackStart(track) <= floor
    : trackEnd(track, duration) >= ceiling;
}

/** The track that covers `seconds`, if one does. */
export function trackAt(
  tracks: readonly TimelineTrack[],
  seconds: number,
  duration: number,
): TimelineTrack | undefined {
  return inFileOrder(tracks).find(
    (track) =>
      trackStart(track) <= seconds && seconds < trackEnd(track, duration),
  );
}

/** The stretch around `seconds` that no track covers: from the end of the
 * track before it to the start of the one after. */
function gapAround(
  tracks: readonly TimelineTrack[],
  seconds: number,
  duration: number,
): { start: number; end: number } {
  let start = 0;
  let end = duration;
  for (const track of tracks) {
    const trackEndsAt = trackEnd(track, duration);
    if (trackEndsAt <= seconds) start = Math.max(start, trackEndsAt);
    const trackStartsAt = trackStart(track);
    if (trackStartsAt > seconds) end = Math.min(end, trackStartsAt);
  }
  return { start, end };
}

/** What adding a track at `seconds` would do: `"split"` the track there in
 * two, `"fill"` the stretch there that no track covers from there on, or
 * nothing (`null`), because a piece would come out shorter than
 * {@link MIN_TRACK_SECS}. */
export function addKindAt(
  tracks: readonly TimelineTrack[],
  seconds: number,
  duration: number,
): "split" | "fill" | null {
  const at = roundPosition(seconds);
  const within = trackAt(tracks, at, duration);
  if (within) {
    const roomBefore = at - trackStart(within) >= MIN_TRACK_SECS;
    const roomAfter = trackEnd(within, duration) - at >= MIN_TRACK_SECS;
    return roomBefore && roomAfter ? "split" : null;
  }
  const gap = gapAround(tracks, at, duration);
  return gap.end - at >= MIN_TRACK_SECS ? "fill" : null;
}

/** A track number, or `null` for none, or `undefined` for text that isn't
 * one. */
export function parseTrackNumber(text: string): number | null | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : undefined;
}

/** A track number as its text: no more decimals than it has. */
export function trackNumberText(value: number | null): string {
  if (value === null) return "";
  return String(Math.round(value * 1000) / 1000);
}

/** The track number for a track cut out of track number `from`: the next
 * tenth that no track on the file has (12 gives 12.1, then 12.2). Nothing,
 * when `from` isn't a number. */
export function nextTrackNumber(
  from: string,
  tracks: readonly TimelineTrack[],
): string {
  const base = parseTrackNumber(from);
  if (base == null) return "";
  const taken = new Set(
    tracks.flatMap((track) => {
      const value = parseTrackNumber(track.trackNumber);
      return value == null ? [] : [Math.round(value * 10)];
    }),
  );
  let tenths = Math.round(base * 10) + 1;
  while (taken.has(tenths)) tenths++;
  return trackNumberText(tenths / 10);
}

/** The tracks with a new one, `id`, starting at `seconds`: the second half
 * of the track there, cut in two at that point, or, where no track is, the
 * stretch from there to the next track (or the end of the file). `opened` is
 * the track the timeline manager was opened on, which a track filling a gap
 * takes after. `undefined` when nothing can be added there (see
 * {@link addKindAt}). */
export function addTrackAt(
  tracks: readonly TimelineTrack[],
  seconds: number,
  duration: number,
  id: string,
  opened: string,
): TimelineTrack[] | undefined {
  const at = roundPosition(seconds);
  const kind = addKindAt(tracks, at, duration);
  if (kind === null) return undefined;
  // What a new track takes after has to be a saved one: an added track has
  // no album or credits of its own yet, only the ones it will copy.
  const savedSource = (track: TimelineTrack | undefined): string | null =>
    track === undefined ? null : track.added ? track.copyOf : track.id;
  if (kind === "split") {
    const whole = trackAt(tracks, at, duration)!;
    const second: TimelineTrack = {
      id,
      added: true,
      copyOf: savedSource(whole),
      splitFrom: whole.id,
      title: NEW_TRACK_TITLE,
      trackNumber: nextTrackNumber(whole.trackNumber, tracks),
      start: at,
      end: whole.end,
    };
    return inFileOrder([
      ...tracks.map((track) =>
        track.id === whole.id ? { ...track, end: at } : track,
      ),
      second,
    ]);
  }
  const gap = gapAround(tracks, at, duration);
  const source = tracks.find((track) => track.id === opened);
  const filler: TimelineTrack = {
    id,
    added: true,
    copyOf: savedSource(source),
    splitFrom: null,
    title: NEW_TRACK_TITLE,
    trackNumber: nextTrackNumber(source?.trackNumber ?? "", tracks),
    start: asStart(at),
    end: asEnd(gap.end, duration),
  };
  return inFileOrder([...tracks, filler]);
}

/** The tracks without added track `id`. One cut out of another gives its
 * stretch back, when the two still meet where they were cut. A saved track
 * isn't removed here: that's deleting a record, which has its own dialog. */
export function removeAddedTrack(
  tracks: readonly TimelineTrack[],
  id: string,
  duration: number,
): TimelineTrack[] {
  const removed = tracks.find((track) => track.id === id);
  if (!removed?.added) return [...tracks];
  return tracks
    .filter((track) => track.id !== id)
    .map((track) =>
      track.id === removed.splitFrom &&
      trackEnd(track, duration) === trackStart(removed)
        ? { ...track, end: removed.end }
        : track,
    );
}

/** What's wrong with a track as it stands, in the user's words. */
export interface TrackProblems {
  title?: string;
  trackNumber?: string;
  /** Another track covers some of the same audio. */
  overlap?: string;
}

/** What has to be put right before the tracks can be saved, by track id.
 * Empty when they can be. */
export function timelineProblems(
  tracks: readonly TimelineTrack[],
  duration: number,
): Map<string, TrackProblems> {
  const problems = new Map<string, TrackProblems>();
  const note = (id: string, problem: TrackProblems) =>
    problems.set(id, { ...problems.get(id), ...problem });
  for (const track of tracks) {
    if (track.title.trim() === "") note(track.id, { title: "Needs a title" });
    if (parseTrackNumber(track.trackNumber) === undefined) {
      note(track.id, { trackNumber: "Not a number" });
    }
  }
  const ordered = inFileOrder(tracks);
  ordered.forEach((track, i) => {
    const next = ordered[i + 1];
    if (next && trackEnd(track, duration) > trackStart(next)) {
      const overlap = "Overlaps another track";
      note(track.id, { overlap });
      note(next.id, { overlap });
    }
  });
  return problems;
}

/** Whether the tracks differ from the saved ones. */
export function timelineChanged(
  saved: readonly TimelineTrack[],
  tracks: readonly TimelineTrack[],
): boolean {
  if (saved.length !== tracks.length) return true;
  const before = new Map(saved.map((track) => [track.id, track]));
  return tracks.some((track) => {
    const was = before.get(track.id);
    return (
      !was ||
      was.title !== track.title ||
      parseTrackNumber(was.trackNumber) !==
        parseTrackNumber(track.trackNumber) ||
      was.start !== track.start ||
      was.end !== track.end
    );
  });
}

/** A position as the text DuckDB casts into an INTERVAL column, or `null`
 * for none. */
export function intervalText(seconds: number | null): string | null {
  return seconds === null ? null : `${roundPosition(seconds)} seconds`;
}

/** What a track added here copies from the saved track it takes after. */
export interface TrackSource {
  album: string | null;
  discNumber: number | null;
  credits: readonly {
    artist: string;
    order: number | null;
    role: string | null;
  }[];
}

/** The writes that save the tracks: an update for each saved track that
 * changed, of the columns that did, then an insert for each added track and
 * for each of the credits it takes from `sources` (by the id of the track it
 * takes after). One request, so they land together or not at all. */
export function timelineOperations(
  saved: readonly TimelineTrack[],
  tracks: readonly TimelineTrack[],
  fileId: string,
  sources: ReadonlyMap<string, TrackSource>,
): DmlOperation[] {
  const before = new Map(saved.map((track) => [track.id, track]));
  const operations: DmlOperation[] = [];
  const number = (track: TimelineTrack) =>
    parseTrackNumber(track.trackNumber) ?? null;
  for (const track of tracks) {
    if (track.added) continue;
    const was = before.get(track.id);
    if (!was) continue;
    const values: Record<string, string | number | null> = {};
    if (was.title !== track.title) values["title"] = track.title.trim();
    if (number(was) !== number(track)) values["track_number"] = number(track);
    if (was.start !== track.start) {
      values["start_position"] = intervalText(track.start);
    }
    if (was.end !== track.end) values["end_position"] = intervalText(track.end);
    if (Object.keys(values).length === 0) continue;
    operations.push({
      id: `update:${track.id}`,
      operation: "update",
      table: "track",
      where: { id: track.id },
      values,
    });
  }
  for (const track of tracks) {
    if (!track.added) continue;
    const source =
      track.copyOf === null ? undefined : sources.get(track.copyOf);
    operations.push({
      id: `insert:${track.id}`,
      operation: "insert",
      table: "track",
      values: {
        id: track.id,
        file: fileId,
        start_position: intervalText(track.start),
        end_position: intervalText(track.end),
        title: track.title.trim(),
        album: source?.album ?? null,
        disc_number: source?.discNumber ?? null,
        track_number: number(track),
      },
    });
    (source?.credits ?? []).forEach((credit, i) => {
      operations.push({
        id: `credit:${track.id}:${i}`,
        operation: "insert",
        table: "credit",
        values: {
          track: track.id,
          artist: credit.artist,
          order: credit.order,
          role: credit.role,
        },
      });
    });
  }
  return operations;
}

/** The tracks' stretches as the audio engine is told them, by track id: an
 * entry for each track that isn't its whole file, and `null` for each that
 * is. */
export function trackRegions(
  tracks: readonly TimelineTrack[],
  fileId: string,
): Map<string, TrackRegion | null> {
  return new Map(
    tracks.map((track) => [
      track.id,
      track.start === null && track.end === null
        ? null
        : { file: fileId, start: track.start ?? 0, end: track.end },
    ]),
  );
}

/** A position in a file as a clock, `m:ss` or `h:mm:ss`, with `decimals`
 * digits of a second after it: `1:02.50`. Rounded before it's split, so
 * 59.996 reads `1:00.00`, not `0:60.00`. */
export function formatPosition(seconds: number, decimals = 2): string {
  if (!Number.isFinite(seconds)) return "-:--";
  const scale = 10 ** decimals;
  const total = Math.round(Math.max(seconds, 0) * scale) / scale;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total - hours * 3600) / 60);
  const rest = total - hours * 3600 - minutes * 60;
  const secs = rest
    .toFixed(decimals)
    .padStart(decimals > 0 ? decimals + 3 : 2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${secs}`
    : `${minutes}:${secs}`;
}
