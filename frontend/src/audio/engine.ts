// The playback engine: a pair of long-lived `<audio>` elements (and, on
// Android, a third that keeps the media session alive) plus the play context
// (history / current / queue) they navigate.
//
// Everything that advances playback lives *here*, off the UI: the queue of
// upcoming track ids is snapshotted when playback starts, and the element's
// `ended` handler pulls from it directly. Those handlers fire from the browser's
// media-event dispatch, which keeps running while the PWA is backgrounded and
// the device is locked — so a track ending auto-advances to the next one with no
// help from React, the store, or a repaint. The UI is a *subscriber* to that
// (`EngineEvents`), never the driver.
//
// ## Why two elements
//
// A backgrounded page is only kept alive as a side effect of *actually
// rendering audio*: that is what holds Android's audio focus, keeps the tab out
// of Chrome's freezer, and keeps its network loads unthrottled. The moment a
// track ends, that exemption lapses. A design that then has to open a fresh
// stream — DNS, TLS, a service-worker cold start, the first media bytes — is
// asking the platform for network and CPU in the one window where it is least
// inclined to give them. On stricter Android builds the load simply stalls until
// the app is foregrounded again, which reads to the user as "playback stops
// after one track, and jumps to the next when I open the app".
//
// So the next track is loaded *while the current one is still playing*, into a
// second element held paused and buffered. The `ended` handler then only has to
// swap which element is active and call `play()` on data that is already in
// memory — no network on the critical path, and the gap in rendered audio is one
// JS task rather than a round trip. Every fetch the engine performs happens in
// the safe window: while audio is playing.
//
// Priming waits its turn, though. On a slow connection two streams at once
// starve the one being listened to, so the standby only starts fetching once the
// active element's own download has settled: it fires `suspend` with its network
// idle, meaning the file is fully fetched (or the browser has buffered as far
// ahead as it intends to). A fresh load on the active element likewise drops a
// prime still in flight. A boundary reached before the prime is ready falls back
// to a fresh load.
//
// ## A stream cut off mid-track
//
// A transcode is served with a `Content-Length` and range support, like a
// file, so Chrome seeks it by range and re-requests the rest of a dropped
// download from where it stopped. The exception is a stream without a known
// length (a transcode of a file whose length isn't recorded), which is sent
// as it's encoded: no `Content-Length`, no range support. Chrome reads a
// stream like that a megabyte or two ahead of playback, then stops reading
// and holds the connection open until it wants more. A primed track's
// connection can sit like that for the whole of the track before it, minutes
// at a time. If something along the way (the server, a tunnel, a proxy, the
// phone's network) drops a connection while it's held, Chrome can't ask for
// the rest by range. It plays what it has and fires `ended`, the same as at
// the real end. The engine checks that against the library's length, and if
// the track stopped well short, it restarts the stream where it stopped
// (`resumeCutShort`). The listener hears a short gap, not a skip to the next
// track.
//
// ## Why a keep-alive (Android)
//
// A third element loops ten seconds of silence for as long as playback is meant
// to be running. It looks like a hack; it's the page-side form of what Android
// asks native players to do, and it has to stay until Chrome does it itself.
//
// The problem: two elements keep the network off a track boundary, but not a
// moment with nothing playing. The outgoing track fires `ended`, and only then
// does the incoming one start. Since Chrome 155 on Android 17 (October 2026),
// that moment is enough to lose the right to be heard: on a locked phone the
// incoming track plays two to five seconds, then goes silent — still "playing",
// position advancing, decoder running — until the app is opened or a
// lock-screen control is pressed. A `play()` the page issues itself after a
// pause fares worse: Chrome pauses the element again ~70 ms later.
//
// Why, as best we've been able to trace it (verified on the device with the
// app's log, then explained by research into the Android docs and Chromium
// source):
//
// - Android 17's "background audio hardening" requires an app playing from the
//   background to hold a foreground service with *while-in-use* capability,
//   which a service started from the background doesn't get — only one started
//   while the app was visible, or from a notification tap or media key.
//   Violations fail silently: playback is muted, and audio focus requests fail.
//   It binds apps that target API 37.
//   https://developer.android.com/about/versions/17/changes/bg-audio
// - Chrome 155 is the first Chrome to target API 37
//   (https://chromium-review.googlesource.com/c/chromium/src/+/8353288), which
//   is why this began with a Chrome update rather than the OS one.
// - Chrome holds its media-playback foreground service only while its media
//   session has a player playing, and drops it at once when the session goes
//   idle on a locked device — which a track's `ended` does. The next `play()`
//   restarts it from the background, without while-in-use, so it's muted.
//   Android's guidance is the opposite — keep the service through gaps under
//   ten minutes — and the lock-screen tap works because it's an exempt start.
// - When Chrome's audio focus request is refused, it pauses the player: that's
//   the stray pause after a page-initiated `play()`.
//
// So the fix is never to let Chrome's session go idle while the user means to
// be listening. The keep-alive starts with the first track, inside the user's
// gesture, while the page is visible — so the service it holds up was started
// legitimately — and keeps it up across every boundary. It stops only when the
// user pauses, playback stops, or a track fails; resuming is then the user's
// own action again, which Android allows.
//
// What it relies on — Chrome internals, not web-platform guarantees:
//
// - Longer than five seconds: Chrome treats shorter media as a one-shot sound,
//   which doesn't hold the session up (`KEEP_ALIVE_SECS`).
// - Unmuted, volume above zero: Chrome counts a never-unmuted player as having
//   no audio, and pauses zero-volume audio in the background.
// - A real `<audio>` element: Web Audio is an "ambient" player Chrome ignores
//   for audio focus, and would be muted itself.
// - Never paused and replayed by the page while hidden: that `play()` can't
//   reclaim the service (see above), and gets paused.
//
// Silence is below Chrome's audibility threshold; that's fine today (it still
// counts as a playing player), but a future rule against inaudible background
// media could break this. Others hit the same wall the same week and landed on
// the same fix (https://github.com/radio4000/r4-svelte/pull/223).
//
// ## A track that is part of a file
//
// A track needn't be a whole audio file: `track.start_position` and
// `end_position` mark out the stretch of the file that it is (an intro cropped
// off, or one of several songs in one file). The engine is told each track's
// stretch (`regionOf`) and plays only that: it starts the stream at the
// stretch's start, counts `position` and `duration` from there, and treats
// reaching its end as the track's end. A browser only fires `ended` at the end
// of a file, so the end of a stretch is watched for (see `watchBoundary`).
//
// When the next track is the stretch of the same file that follows this one
// (two songs cut from one file, in order), nothing is loaded at all: the
// stream plays on, and only what it counts as changes. So songs that run into
// each other in the file still do.
//
// The timeline manager needs the opposite: the whole file, whatever the track
// is, so the user can listen either side of where they're putting a marker.
// {@link AudioEngine.inspect} turns the stretch off: positions are the file's,
// and the file's end is just a stop (nothing moves on, no play is counted).
// So is the end marker of the track being edited, for playback that sets off
// from before it (see {@link AudioEngine.setStopMarker}).
//
// Alternatives considered: starting the next track before the current one
// ends is fragile (it must be audible and already playing at `ended`); a
// single element fed by Media Source Extensions would never end between tracks
// and is the principled replacement — gapless, too — but Chrome's MSE takes
// neither raw FLAC nor Ogg, so the server would have to remux into fMP4/WebM.
//
// It can go once Chrome keeps its media service through short gaps — not
// merely once a Chrome stops targeting API 37. The target change was reverted
// on Chromium's main branch (M158) two weeks after landing, for an unrelated
// reason, and is bound to come back. To test the real thing: drop the
// keep-alive, turn logging on (Settings → About RadioCrate → Logging), play from a locked phone
// across a boundary, and read the log — or `adb logcat | grep
// AudioHardening`, which logs "background playback muted" when it bites.

import { trackStreamUrl } from "api-client";
import {
  describeError,
  formatBytes,
  formatSeconds,
  type Logger,
} from "../log/log";

/** The audio-streaming quality preference: "higher" streams the source file
 * as-is; "lower" asks the backend to transcode lossless sources down to Opus
 * (lossy sources stream unchanged either way). Persisted by the app store,
 * defaulting to "lower". Defined here, beside its one consumer, so the engine
 * imports nothing from either frontend's store. */
export type AudioQualityPref = "higher" | "lower";

/** Maps the persisted quality preference to the backend's `quality` query
 * param: "higher" streams the source as-is (the param is omitted, matching
 * the server's default); "lower" requests the Opus transcode. */
function streamQualityParam(pref: AudioQualityPref): string | undefined {
  return pref === "lower" ? "opus128" : undefined;
}

/** The stretch of its audio file that a track is, in seconds into the file. */
export interface TrackRegion {
  /** The file, by its record's id: two tracks with the same one play from
   * the same audio. */
  file: string;
  /** Where the track starts; zero when it starts with the file. */
  start: number;
  /** Where it ends, or `null` when it runs to the end of the file. */
  end: number | null;
}

/** A track that is its whole file, for want of anything saying otherwise. */
const WHOLE_FILE = { file: null, start: 0, end: null } as const;

/** How close two positions in a file have to be to count as the same one:
 * well under what can be heard, and over what a browser's clock is out by. */
const SAME_POSITION_SECS = 0.05;

/** How far ahead of a boundary the engine stops trusting `timeupdate` (which
 * comes about four times a second) and sets a timer for the moment itself. */
const BOUNDARY_TIMER_SECS = 2;

/** Which way the engine moved from one track to another. */
export type TrackStep = "next" | "previous";

/** What the engine reports back to its owner. Every callback can fire while the
 * app is backgrounded (the browser keeps dispatching media events), so the store
 * must treat them as arriving at any time — not just in response to a click. */
export interface EngineEvents {
  /** The loaded track changed on the engine's own initiative: an auto-advance
   * when a track ended, or a lock-screen / headset next-previous. `step` says
   * which way it went: forward to the front of the queue (`"next"`), or back
   * to the last track of the history (`"previous"`). */
  onTrackChange: (id: string, step: TrackStep) => void;
  /** A track counts as a completed play: it reached its end, or it was skipped
   * away from after passing its halfway mark. The owner logs each. */
  onPlayCompleted: (id: string) => void;
  /** The last track ended with an empty queue — nothing left to play. */
  onQueueDry: () => void;
  /** Transport state moved (play / pause / position / duration). The owner
   * re-reads the getters below; deliberately coarse, since the bar only shows a
   * play-pause glyph and a progress bar. */
  onTransport: () => void;
  /** An element has just started fetching a stream from the backend — a
   * request the owner may want to stay out of the way of (see
   * `api/idleQueue.ts`). */
  onStreamRequest: () => void;
}

/** The element events logged, beyond the ones the engine acts on, and what
 * each says about the player it fired on. `progress` and `timeupdate` are left
 * out: they fire several times a second, and the status entries already sample
 * what they'd show. */
const LOGGED_EVENTS = {
  loadstart: "started loading",
  loadedmetadata: "knows the track's format and length",
  loadeddata: "has audio for the current moment",
  canplay: "can start playing",
  canplaythrough: "expects to play to the end without stopping",
  play: "was told to play",
  playing: "is playing",
  pause: "paused",
  waiting: "is waiting for more audio to arrive",
  stalled: "isn't receiving any data",
  suspend:
    "stopped downloading (the file is complete, or enough is buffered for now)",
  emptied: "was emptied",
  abort: "abandoned its download",
  ended: "reached the end of its track",
  error: "failed",
  seeking: "is seeking",
  seeked: "finished seeking",
  volumechange: "changed volume or mute",
  ratechange: "changed playback speed",
} as const;

/** What the engine was calling `play()` for, by the reason it passes. */
const PLAY_REASONS: Record<string, string> = {
  load: "to start a newly loaded track",
  resume: "to resume",
  handoff: "to take over with the preloaded next track",
  unlock: "for the muted permission check",
  "keep-alive": "to keep the audio session open",
  restart: "after restarting the stream",
  "visible-retry": "to retry now the app is back on screen",
};

/** The lock-screen, notification and headset controls, as their buttons
 * read. */
const MEDIA_ACTION_NAMES: Partial<Record<MediaSessionAction, string>> = {
  play: "Play",
  pause: "Pause",
  nexttrack: "Next track",
  previoustrack: "Previous track",
  seekbackward: "Skip back",
  seekforward: "Skip forward",
  seekto: "Seek",
};

/** Page events that get a status entry of their own, so the players' state
 * at the moment the page goes away (or comes back) is on record. The page
 * events themselves are logged app-wide (`createStores`). */
const STATUS_PAGE_EVENTS = ["visibilitychange", "freeze", "resume"] as const;

/** How often the status is logged while the page is hidden — where the
 * trouble is — and while it's visible. */
const HIDDEN_STATUS_MS = 3000;
const VISIBLE_STATUS_MS = 15000;

/** `HTMLMediaElement.readyState`, in words: how much audio a player has. */
const READY_STATES = [
  "no audio yet",
  "length known, no audio yet",
  "audio for the current moment only",
  "a little audio ahead",
  "enough audio ahead",
];

/** `HTMLMediaElement.networkState`, in words. */
const NETWORK_STATES = [
  "no source",
  "download idle",
  "downloading",
  "no usable source",
];

/** `MediaError.code`, in words. */
const MEDIA_ERRORS = [
  "",
  "download aborted",
  "network error",
  "couldn't decode the audio",
  "format not supported",
];

/** Chrome's count of audio bytes an element has decoded: it climbs while the
 * media pipeline is running, whatever comes out of the speaker. */
interface DecodedByteCount {
  webkitAudioDecodedByteCount?: number;
}

/** Whether two lists of track ids are the same, in the same order. */
function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/** A track, for the log: the first eight characters of its id, which is
 * enough to tell tracks apart ("Now playing" entries say which is which). */
function trackName(id: string | undefined): string {
  return id === undefined ? "no track" : `track ${id.slice(0, 8)}`;
}

/** A stretch of wall-clock time, for the log: "320 ms", "6.2 s", "6 min 11 s". */
function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "?";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} min ${Math.round(seconds - minutes * 60)} s`;
}

/** A player's length, as the log says it: what the browser reports as its
 * duration, which a stream without a known length reports as infinite. */
function describeLength(el: HTMLAudioElement): string {
  const d = el.duration;
  if (Number.isFinite(d)) return `length ${formatSeconds(d)}`;
  if (d === Number.POSITIVE_INFINITY) return "no length (live stream)";
  return "no length yet";
}

/** The fields of a `resource` Resource Timing entry the log reads. Declared
 * here rather than taken from `lib.dom`, whose `PerformanceResourceTiming`
 * lacks `responseStatus` in older lib versions. */
interface StreamTimingEntry {
  name: string;
  startTime: number;
  responseEnd: number;
  encodedBodySize?: number;
  responseStatus?: number;
}

/** What an element's `src` holds, for the log: which track, in which form. */
function describeSrc(src: string | null): string {
  if (!src) return "no track";
  if (src.startsWith("data:") || src.startsWith("blob:")) return "silence";
  const m = /\/api\/tracks\/([^/?]+)\/stream(?:\?(.*))?$/.exec(src);
  if (!m) return src;
  const params = new URLSearchParams(m[2] ?? "");
  const quality = params.get("quality");
  const start = Number(params.get("start") ?? 0);
  const form = quality
    ? `${quality === "opus128" ? "Opus 128 kbps" : quality} transcode`
    : "original file";
  const from = start > 0 ? `, starting at ${formatSeconds(start)}` : "";
  return `${trackName(decodeURIComponent(m[1]!))} (${form}${from})`;
}

/** Artwork for the lock screen and notification shade. The collection has no
 * cover art, so this is the app icon — which still beats the generic globe the
 * OS falls back to for a web page. */
const ARTWORK: MediaImage[] = [
  { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
  { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
];

/** `navigator.audioSession` (Safari 17+ / iOS 16.4+): declaring the session type
 * `playback` is what tells iOS this is a music app rather than incidental page
 * audio — without it a home-screen PWA's audio stops when the screen locks, and
 * the ringer switch mutes it. Not in lib.dom yet. */
interface AudioSessionNavigator {
  audioSession?: {
    type: string;
    /** Read only by the log: whether the platform has the session active,
     * inactive or interrupted. */
    state?: string;
    addEventListener?: (type: string, listener: () => void) => void;
  };
}

/** `HTMLMediaElement.HAVE_METADATA`, spelled out so the engine loads outside a
 * browser (its tests run in plain Node). */
const HAVE_METADATA = 1;

/** `HTMLMediaElement.HAVE_FUTURE_DATA`: enough is buffered to play on from
 * the current position. Below it, a playing element is waiting for data. */
const HAVE_FUTURE_DATA = 3;

/** `HTMLMediaElement.NETWORK_IDLE`: the element has a resource but isn't
 * fetching any of it right now. */
const NETWORK_IDLE = 1;

/** `HTMLMediaElement.NETWORK_LOADING`: the element is fetching its resource. */
const NETWORK_LOADING = 2;

/** How long a player can sit downloading with nothing arriving before the
 * log says so. Chrome's own `stalled` event can't be relied on: it didn't
 * fire for a connection that died while a primed track was held. */
const STALL_SECS = 10;

/** How far short of the library's length a stream can end and still count as
 * having reached its end. A whole transcode ends within a fraction of a
 * second of that length, so stopping any earlier than this means the stream
 * was cut off. */
const CUT_SHORT_SECS = 2;

/** A stretch of the current track that has been downloaded, as `[start, end]`
 * in seconds into the track. */
export type LoadedRange = readonly [number, number];

/** What a failed load says once the server has been asked for the stream
 * itself and handed it over (see {@link AudioEngine.diagnose}): the trouble was
 * in the browser's hands, and the element's error code is all there is to go
 * on. Codes from `MediaError`. */
export function mediaErrorMessage(code: number | undefined): string {
  switch (code) {
    case 2: // MEDIA_ERR_NETWORK
      return "The connection dropped while loading";
    case 3: // MEDIA_ERR_DECODE
      return "The file couldn't be decoded";
    case 4: // MEDIA_ERR_SRC_NOT_SUPPORTED
      return "This browser can't play the file's format";
    default:
      return "The track couldn't be loaded";
  }
}

/** What a failed load says when the server refused the stream with `status`.
 * The stream endpoint's own refusals are short plain-text reasons; anything
 * else (a proxy's HTML login page, say) is described by its status alone. */
export function streamRefusalMessage(
  status: number,
  contentType: string | null,
  body: string,
): string {
  const reason = contentType?.startsWith("text/plain") ? body.trim() : "";
  if (status === 404) {
    return reason === "track not found"
      ? "Track not found in the library"
      : "File not found on disk";
  }
  if (reason !== "" && reason.length <= 120) {
    return `The server couldn't stream the track: ${reason}`;
  }
  return `The server couldn't stream the track (HTTP ${status})`;
}

/** Ten milliseconds of silent WAV, for {@link AudioEngine.unlock} to play on a
 * standby element with nothing loaded yet. Inline, so it costs no fetch. */
const SILENCE =
  "data:audio/wav;base64,UklGRnQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YVAAAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==";

/** How long the keep-alive's loop of silence is. Chrome classes media of five
 * seconds or less as a transient one-shot sound, which doesn't hold its media
 * session (or the foreground service behind it) up; this is comfortably past
 * that. See "Why a keep-alive" above. */
const KEEP_ALIVE_SECS = 10;

/** `seconds` of silent WAV — 8 kHz, 8-bit mono, so 8 KB a second — for the
 * keep-alive. Built here rather than fetched, so it costs no request. */
export function silentWav(seconds: number): Blob {
  const rate = 8000;
  const samples = rate * seconds;
  const bytes = new Uint8Array(44 + samples);
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      bytes[offset + i] = text.charCodeAt(i);
    }
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + samples, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true); // sample rate
  view.setUint32(28, rate, true); // byte rate
  view.setUint16(32, 1, true); // block align
  view.setUint16(34, 8, true); // bits per sample
  ascii(36, "data");
  view.setUint32(40, samples, true);
  bytes.fill(0x80, 44); // 8-bit PCM is unsigned: 0x80 is the zero line
  return new Blob([bytes], { type: "audio/wav" });
}

/** Whether `t` falls inside one of `ranges`. */
function inRanges(ranges: TimeRanges, t: number): boolean {
  for (let i = 0; i < ranges.length; i++) {
    if (ranges.start(i) <= t && t <= ranges.end(i)) return true;
  }
  return false;
}

/** What the app drives playback through: the engine itself, or a stand-in
 * that plays nothing in the store's tests (see `AppEnv.createPlayer`). */
export type Player = Pick<
  AudioEngine,
  | "setQueue"
  | "updateQueue"
  | "play"
  | "pause"
  | "skipNext"
  | "skipPrevious"
  | "seek"
  | "stop"
  | "inspect"
  | "setStopMarker"
  | "regionsChanged"
  | "setMetadata"
  | "logSettings"
  | "isPlaying"
  | "loading"
  | "buffered"
  | "error"
  | "position"
  | "duration"
  | "hasNext"
  | "pastHalfway"
>;

export class AudioEngine {
  /** The two interchangeable players: one active, one holding the next track
   * pre-buffered. Roles swap on every auto-advance — see {@link handoff}. */
  private readonly elements: readonly [HTMLAudioElement, HTMLAudioElement];
  /** Which of {@link elements} is the active player. */
  private activeIndex: 0 | 1 = 0;
  /** On Android, the element looping silence so playback never stops between
   * tracks (see "Why a keep-alive" above); `undefined` elsewhere. */
  private readonly keepAlive: HTMLAudioElement | undefined;
  private readonly events: EngineEvents;
  /** `navigator.mediaSession`, absent on browsers that don't support it. */
  private readonly media: MediaSession | undefined;

  /** The currently loaded track id. */
  private current: string | undefined;
  /** Tracks played before the current one, nearest last — the "previous" stack. */
  private history: string[] = [];
  /** Tracks queued after the current one, next up at the front. */
  private queue: string[] = [];
  /** The track id the standby element is buffering, if any. */
  private primed: string | undefined;
  /** Set once a browser has refused to play the standby element (see
   * {@link unlock}). From then on the engine advances by reloading the single
   * element it knows it is allowed to use — the pre-two-element behavior. */
  private handoffBlocked = false;
  /** Whether the Media Session transport actions (play/pause/next/…) are
   * currently wired to this engine. {@link stop} unwires them so a hardware or
   * Bluetooth control can't resume a track that's been closed; {@link load}
   * wires them back for whatever plays next. */
  private mediaHandlersInstalled = false;
  /** Whether the engine believes it should be producing sound. Distinguishes "the
   * user paused" from "the platform stalled us", which is what makes the
   * resume-on-foreground check safe. */
  private wantPlaying = false;
  /** Reads the live streaming-quality preference, consulted on every `load`. */
  private readonly getQuality: () => AudioQualityPref;
  /** The `quality` param the active element's stream was requested with, so a
   * restart (see {@link seek}) asks for the same stream even if the preference
   * has changed since. */
  private activeQuality: string | undefined;
  /** The same, for the stream the standby element is buffering. */
  private primedQuality: string | undefined;
  /** Where the active element's timeline starts within the track, in seconds.
   * Zero unless a seek restarted a transcode part-way in: the element then
   * counts from zero again, so everything it reports is shifted by this much. */
  private offset = 0;
  /** The current track's length according to the library, from
   * {@link setMetadata}. A stream without a known length (a transcode of a
   * file whose length isn't recorded) is sent as it's encoded — no
   * `Content-Length`, no range support — so its element reports an infinite
   * duration, and this is the only length it has. */
  private knownDuration: number | null = null;
  /** The elements whose current stream has no known length (a transcode of a
   * file whose length isn't recorded). Noted when the metadata loads, because
   * once such a stream has ended, the element may report the length it played
   * as its duration. */
  private readonly unbounded = new WeakSet<HTMLAudioElement>();
  /** Where the current track was last restarted after its stream was cut off
   * (see {@link resumeCutShort}), so a restart that gets no further isn't
   * tried again. `null` until one has been. */
  private resumedFrom: number | null = null;
  /** Why the current track failed to load, as the bar says it; `null` while
   * it hasn't. Set once {@link diagnose} has found out. */
  private failure: string | null = null;
  /** The request {@link diagnose} has out to find out why the current track
   * failed, so a move to another track can abort it. */
  private diagnosis: AbortController | undefined;
  /** A track whose prime failed (its file is missing, say), so it isn't
   * re-fetched on every `suspend` only to fail again. */
  private primeFailed: string | undefined;
  /** Where to log what happens, if anywhere. */
  private readonly logger: Logger | undefined;
  /** The last status entry's wall-clock time and track position, so the next
   * can say how far each moved in between. */
  private lastStatus: { wall: number; position: number } | undefined;
  /** When each player last received data, in `performance.now()` time: the time
   * of its last `progress` event, or of its load if none has fired since.
   * Only kept for the log. */
  private readonly lastData = new Map<HTMLAudioElement, number>();
  /** The players whose current stall (downloading, nothing arriving for
   * {@link STALL_SECS}) has been logged, so each stall gets one entry, and
   * one more when data arrives again. */
  private readonly stalled = new Set<HTMLAudioElement>();
  /** Says which stretch of its file a track is; `undefined` for a track
   * that's the whole of it. Asked every time, so an answer that changes is
   * followed (see {@link regionsChanged}). */
  private readonly regionOf:
    ((id: string) => TrackRegion | undefined) | undefined;
  /** Where in its file each player's stream is meant to start playing, for a
   * track that doesn't start with its file. Kept because a browser may drop a
   * position set before the stream's metadata has loaded: it's set again
   * then. */
  private readonly startAt = new WeakMap<HTMLAudioElement, number>();
  /** Whether the whole file is being played, whatever stretch of it the
   * current track is (see {@link inspect}). */
  private inspecting = false;
  /** The end marker of the track the timeline manager is setting markers
   * for, in seconds into the file, while {@link inspecting} (see
   * {@link setStopMarker}); `null` for none. */
  private stopMarker: number | null = null;
  /** Where in the file playback is to stop, while {@link inspecting}: the
   * {@link stopMarker}, when playback set off from before it; `null` to play
   * on. */
  private stopAt: number | null = null;
  /** The timer set for the moment playback reaches a boundary that's close
   * (see {@link watchBoundary}). */
  private boundaryTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    events: EngineEvents,
    getQuality: () => AudioQualityPref,
    logger?: Logger,
    regionOf?: (id: string) => TrackRegion | undefined,
  ) {
    this.events = events;
    this.getQuality = getQuality;
    this.logger = logger;
    this.regionOf = regionOf;

    // Both elements are created up front and kept in the document (hidden) for
    // the app's lifetime. iOS ties the permission earned by the first
    // user-gesture `play()` to *the element it was called on*, so an element
    // conjured later — at a track boundary, with no gesture in sight — would
    // never be allowed to start. Creating both now lets {@link unlock} claim
    // that permission for the pair while a real gesture is still on the stack.
    this.elements = [this.createElement(), this.createElement()];
    // Android only: that's where Chrome's media service and Android's
    // background-audio rules make it necessary (see "Why a keep-alive"), and
    // elsewhere a silent player is a risk for nothing — iOS, say, could pick
    // it for its lock-screen "now playing".
    if (/Android/i.test(navigator.userAgent)) {
      const keepAlive = this.createElement();
      keepAlive.loop = true;
      keepAlive.src = URL.createObjectURL(silentWav(KEEP_ALIVE_SECS));
      this.keepAlive = keepAlive;
    }

    this.media =
      "mediaSession" in navigator ? navigator.mediaSession : undefined;

    const nav = navigator as Navigator & AudioSessionNavigator;
    if (nav.audioSession) nav.audioSession.type = "playback";

    this.installHandlers();
    if (logger) this.installDiagnostics();
  }

  /** The element currently playing. */
  private get audio(): HTMLAudioElement {
    return this.elements[this.activeIndex];
  }

  /** The element holding the next track, pre-buffered and paused. */
  private get standby(): HTMLAudioElement {
    return this.elements[this.activeIndex === 0 ? 1 : 0];
  }

  // ── Transport state (read by the now-playing bar) ──────────────────────────

  get isPlaying(): boolean {
    return !this.audio.paused && !this.audio.ended;
  }

  /** Whether the current track is meant to be sounding but is waiting on data:
   * a fresh load before its first note, a seek past what's buffered, a stall
   * mid-track — or a failure still being looked into (see {@link diagnose}). */
  get loading(): boolean {
    if (this.current === undefined) return false;
    if (this.diagnosis !== undefined) return true;
    if (this.failure !== null) return false;
    const el = this.audio;
    return (
      !el.paused &&
      !el.ended &&
      (el.readyState < HAVE_FUTURE_DATA || el.seeking)
    );
  }

  /** The stretches of the current track downloaded so far, in seconds into
   * the track. */
  get buffered(): LoadedRange[] {
    if (this.current === undefined) return [];
    const ranges = this.audio.buffered;
    const from = this.offset - this.region().start;
    const out: LoadedRange[] = [];
    for (let i = 0; i < ranges.length; i++) {
      const end = from + ranges.end(i);
      if (end > 0) out.push([Math.max(from + ranges.start(i), 0), end]);
    }
    return out;
  }

  /** Why the current track couldn't be played, or `null`. */
  get error(): string | null {
    return this.failure;
  }

  /** How far into the current track playback is, in seconds: into the file
   * instead, while {@link inspecting}. */
  get position(): number {
    return Math.max(this.filePosition - this.region().start, 0);
  }

  /** The current track's duration, or `null` while it isn't known: the length
   * of its stretch of the file, or of the whole file while
   * {@link inspecting}. */
  get duration(): number | null {
    const { start } = this.region();
    const end = this.regionEnd();
    return end === null ? null : Math.max(end - start, 0);
  }

  /** How far into the file the active player is, in seconds. */
  private get filePosition(): number {
    const t = this.audio.currentTime;
    return this.offset + (Number.isFinite(t) ? t : 0);
  }

  /** The length of the current track's file, or `null` while neither the
   * library nor a finished download has supplied one.
   *
   * The library's length wins. The element's own is trusted only once its
   * download has settled: while a stream is still arriving, a browser may
   * report the length of what it has so far, which grows as bytes land. */
  private get fileDuration(): number | null {
    if (this.knownDuration !== null) return this.knownDuration;
    const el = this.audio;
    const d = el.duration;
    const fetched =
      el.readyState >= HAVE_METADATA && el.networkState === NETWORK_IDLE;
    return fetched && Number.isFinite(d) && d > 0 ? this.offset + d : null;
  }

  /** The stretch of its file that track `id` is, as the engine plays it: with
   * a start that's a position in a file, and an end that comes after it. */
  private regionFor(id: string | undefined): {
    file: string | null;
    start: number;
    end: number | null;
  } {
    const region = id === undefined ? undefined : this.regionOf?.(id);
    if (!region) return WHOLE_FILE;
    const start =
      Number.isFinite(region.start) && region.start > 0 ? region.start : 0;
    const end =
      region.end !== null && Number.isFinite(region.end) && region.end > start
        ? region.end
        : null;
    return { file: region.file, start, end };
  }

  /** The stretch of the file being played: the current track's, or all of it
   * while {@link inspecting}. */
  private region(): { file: string | null; start: number; end: number | null } {
    return this.inspecting ? WHOLE_FILE : this.regionFor(this.current);
  }

  /** Where in the file the stretch being played ends: at its end marker, or
   * with the file. `null` while neither is known. */
  private regionEnd(): number | null {
    const { end } = this.region();
    const length = this.fileDuration;
    if (end === null) return length;
    return length === null ? end : Math.min(end, length);
  }

  /** Whether tracks `a` and `b` are stretches of the same audio file. Only
   * tracks with a stretch marked out can be known to be. */
  private sameFile(a: string | undefined, b: string | undefined): boolean {
    const file = this.regionFor(a).file;
    return file !== null && file === this.regionFor(b).file;
  }

  /** Whether a track is queued after the current one. */
  get hasNext(): boolean {
    return this.queue.length > 0;
  }

  // ── Commands ───────────────────────────────────────────────────────────────

  /** Loads and plays `current`, establishing the play context around it:
   * `preceding` are the tracks before it (nearest last) that "previous" walks
   * back through, `upcoming` the ones after it that auto-advance and "next" walk
   * forward through. */
  setQueue(preceding: string[], current: string, upcoming: string[]): void {
    this.log(
      `Asked to play ${trackName(current)}, with ${upcoming.length} ${upcoming.length === 1 ? "track" : "tracks"} after it`,
    );
    // Starting a fresh track abandons whatever was playing. If that track was
    // already past its halfway mark it counts as a completed play — note it
    // before `load` swaps in the new track's position. Not one whose file was
    // being inspected: how far through the file that got says nothing of the
    // track.
    if (this.inspecting) this.endInspection();
    else this.notePlayCompleted(false);
    this.history = preceding;
    this.queue = upcoming;
    this.load(current);
    // Called from a click or a keyboard command, so a user gesture is on the
    // stack right now — the only moment the standby element can be unlocked.
    this.unlock();
  }

  /** Replaces the play context around the current track — `preceding` and
   * `upcoming` computed fresh, e.g. after the query it came from re-ran and the
   * surrounding rows shifted, or a track was queued — without touching what's
   * actually playing. `preceding: null` keeps the history as it is. Drops a
   * standby prime that no longer matches the new `upcoming[0]` and re-primes if
   * one is now due; an `upcoming` the same as the queue already held leaves
   * the standby element alone, since a prime still downloading would
   * otherwise be thrown away only to be fetched again. */
  updateQueue(preceding: string[] | null, upcoming: string[]): void {
    if (this.current === undefined) return;
    if (preceding !== null) this.history = preceding;
    if (sameIds(this.queue, upcoming)) return;
    this.log(
      upcoming.length > 0
        ? `Up next is now ${trackName(upcoming[0])}`
        : "Nothing is queued after this track any more",
    );
    this.queue = upcoming;
    this.yieldStandby();
    this.primeNext();
    this.events.onTransport(); // hasNext may have changed
  }

  play(): void {
    this.log("Asked to resume");
    // A track that failed to load has nothing to resume: load it again.
    const id = this.current;
    if (id !== undefined && (this.failure !== null || this.audio.error)) {
      this.load(id);
      this.events.onTransport();
      return;
    }
    this.armStop();
    this.wantPlaying = true;
    void this.startPlaying(this.audio, "resume").catch(() => {});
    this.holdSession();
    this.setPlaybackState("playing");
  }

  pause(): void {
    this.log("Asked to pause");
    this.stopAt = null;
    this.haltPlayback();
  }

  /** Stops the sound where it is, the track still loaded. */
  private haltPlayback(): void {
    this.clearBoundaryTimer();
    this.wantPlaying = false;
    this.audio.pause();
    this.releaseSession();
    this.setPlaybackState("paused");
  }

  /** Plays the whole of the current track's file, whatever stretch of it the
   * track is, or (`false`) goes back to playing the track.
   *
   * For the timeline manager, where the user listens either side of the
   * markers they're placing. While it's on, `position`, `duration` and
   * {@link seek} are the file's; reaching the file's end, or the
   * {@link setStopMarker} from before it, stops playback there rather than
   * moving on, and counts as no play; and next and previous do nothing. Turning it on or off doesn't interrupt the sound. Turning it off
   * with the playhead outside the track puts it at the track's start. */
  inspect(on: boolean): void {
    if (this.inspecting === on || this.current === undefined) return;
    this.log(
      on
        ? "Playing the whole file: its timeline is being managed"
        : "Back to playing the track's own stretch of the file",
    );
    if (on) {
      this.inspecting = true;
    } else {
      this.endInspection();
      // Left somewhere that isn't part of the track (before it, after it, or
      // at the end of the file, stopped), the playhead goes to its start.
      const end = this.regionEnd();
      const past = end !== null && this.filePosition > end - SAME_POSITION_SECS;
      if (past || this.audio.ended) this.seekFile(this.region().start);
    }
    this.fitRegion();
    this.updatePositionState();
    this.events.onTransport();
  }

  private endInspection(): void {
    this.inspecting = false;
    this.stopMarker = null;
    this.stopAt = null;
    this.clearBoundaryTimer();
  }

  /** Where the track whose markers the timeline manager is setting ends, in
   * seconds into the file (`null` when it runs to the file's end, or there's
   * no such track). Playback that sets off from before it (a play, or a seek
   * while playing) stops when it gets there; from on or past it, playback
   * plays on, so the user can still listen beyond the track. Only while
   * {@link inspect}ing. */
  setStopMarker(at: number | null): void {
    if (!this.inspecting || at === this.stopMarker) return;
    this.stopMarker = at;
    this.armStop();
    this.watchBoundary();
  }

  /** Sets where playback is to stop from here: at the {@link stopMarker},
   * when the playhead is short of it. */
  private armStop(): void {
    const at = this.stopMarker;
    this.stopAt =
      this.inspecting &&
      at !== null &&
      this.filePosition < at - SAME_POSITION_SECS
        ? at
        : null;
  }

  /** The stretch a track is has changed, perhaps the current one's: the
   * playhead is kept inside it, and the end it's played to is the new one. */
  regionsChanged(): void {
    if (this.current === undefined) return;
    this.fitRegion();
    // The next track may now be one that needs no preloading, or one that
    // does.
    this.yieldStandby();
    this.primeNext();
    this.updatePositionState();
    this.events.onTransport();
  }

  /** Brings the playhead up to the start of the stretch being played, if
   * it's before it, and watches for the stretch's end from where it is: a
   * playhead already past the end is at the end of its track, which the watch
   * acts on. */
  private fitRegion(): void {
    const { start } = this.region();
    if (this.filePosition < start - SAME_POSITION_SECS) this.seekFile(start);
    this.watchBoundary();
  }

  /** Skips to the next queued track; a no-op with an empty queue. */
  skipNext(): void {
    if (!this.inspecting) this.goNext(false);
  }

  /** Steps back to the previous track; a no-op with none before it. */
  skipPrevious(): void {
    if (!this.inspecting) this.goPrev();
  }

  /** Stops playback and tears down the play context and OS media session. */
  stop(): void {
    this.log("Asked to stop");
    this.wantPlaying = false;
    this.endInspection();
    for (const el of this.elements) {
      el.pause();
      el.removeAttribute("src");
      // Without this, a download in flight runs on to the end of the file.
      el.load();
      this.lastData.delete(el);
      this.stalled.delete(el);
    }
    this.releaseSession();
    this.clearFailure();
    this.current = undefined;
    this.primed = undefined;
    this.primeFailed = undefined;
    this.offset = 0;
    this.knownDuration = null;
    this.history = [];
    this.queue = [];
    if (this.media) {
      this.media.metadata = null;
      this.media.playbackState = "none";
    }
    // Clearing metadata alone leaves the transport actions wired: a hardware
    // or Bluetooth "play" press would still reach `this.play()` and call
    // `.play()` on an element with no `src`, which silently no-ops but still
    // flips `playbackState` back to "playing". Unwiring the actions means a
    // closed track genuinely can't be resumed from outside the app.
    this.teardownMediaActionHandlers();
    this.events.onTransport();
  }

  /** Takes the current track's library metadata: its title and artist for the
   * OS / lock-screen "now playing" display, and its length for the transport
   * (see {@link knownDuration}). */
  setMetadata(
    title: string | null,
    artist: string | null,
    duration: number | null,
  ): void {
    this.log(
      `Now playing ${trackName(this.current)}: ${title ? `“${title}”` : "untitled"}${artist ? ` by ${artist}` : ""}, ${duration !== null ? formatSeconds(duration) : "length unknown"}`,
    );
    this.knownDuration = duration !== null && duration > 0 ? duration : null;
    this.updatePositionState();
    this.events.onTransport();
    if (!this.media) return;
    this.media.metadata = new MediaMetadata({
      title: title ?? "",
      artist: artist ?? "",
      artwork: ARTWORK,
    });
  }

  /** Logs the settings playback runs under — the streaming quality, the
   * players in use, the iOS audio session — so a log, or a stretch of one,
   * says what it was recorded under. */
  logSettings(): void {
    const session = (navigator as Navigator & AudioSessionNavigator)
      .audioSession;
    this.log("Playback settings", () => [
      this.getQuality() === "lower"
        ? "Streaming quality: lower bandwidth (lossless files are transcoded to Opus 128 kbps)"
        : "Streaming quality: higher (files are streamed as they are)",
      this.keepAlive
        ? "Players: A and B, which take turns, and a keep-alive player (this is Android)"
        : "Players: A and B, which take turns (no keep-alive player: this isn't Android)",
      session
        ? `iOS audio session: type ${session.type}, ${session.state ?? "state unknown"}`
        : "No iOS audio session (this isn't iOS or Safari)",
    ]);
  }

  /** Whether playback of the current track has reached its halfway point —
   * the threshold at which an abandoned track still counts as a play. `false`
   * when the duration isn't known yet. */
  get pastHalfway(): boolean {
    if (this.inspecting) return false;
    const d = this.duration;
    return d !== null && this.position >= d * 0.5;
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  private createElement(): HTMLAudioElement {
    const audio = new Audio();
    // "auto" is what lets the standby element pull the next track down ahead of
    // time; without it the browser fetches metadata only and the boundary is
    // back to needing the network.
    audio.preload = "auto";
    audio.style.display = "none";
    document.body.appendChild(audio);
    return audio;
  }

  /** Starts `id` on the active element, from scratch. The slow path: used for
   * the first track, for "previous", and whenever the standby element isn't
   * already holding the track we want. */
  private load(id: string): void {
    // A retry of the same track (see `handoffFailed`) keeps the length its
    // metadata fetch already supplied.
    if (id !== this.current) this.knownDuration = null;
    this.offset = 0;
    this.resumedFrom = null;
    this.clearFailure();
    // A prime that failed under the last track gets another chance under this
    // one: it may have been a dropped connection rather than a missing file.
    this.primeFailed = undefined;
    this.log(`Loading ${trackName(id)} on ${this.name(this.audio)}`);
    this.activeQuality = streamQualityParam(this.getQuality());
    this.fetchStream(this.audio, trackStreamUrl(id, this.activeQuality));
    // The whole file is what's being listened to while its timeline is
    // managed, so a track loaded again then starts with the file.
    this.startFrom(this.audio, this.inspecting ? 0 : this.regionFor(id).start);
    this.wantPlaying = true;
    void this.startPlaying(this.audio, "load").catch(() => {});
    this.holdSession();
    this.current = id;
    this.setPlaybackState("playing");
    // A previous `stop()` may have unwired the transport actions; this track
    // is resumable again, so wire them back.
    if (!this.mediaHandlersInstalled) this.installMediaActionHandlers();
    // The next track is primed once this one has downloaded (see `suspend`).
    this.yieldStandby();
  }

  /** Points `el` at the stream `url` and starts fetching it. */
  private fetchStream(el: HTMLAudioElement, url: string): void {
    this.unbounded.delete(el); // until the new stream's metadata says
    // A fresh download: nothing has arrived yet, and any stall is over.
    this.lastData.set(el, performance.now());
    this.stalled.delete(el);
    el.src = url;
    el.load();
    this.events.onStreamRequest();
  }

  /** Has `el`'s freshly requested stream start playing `start` seconds into
   * its file. Set before the stream's metadata has loaded, a position is
   * where a browser starts once it has; it's noted too, for a browser that
   * drops it (see the `loadedmetadata` handler). */
  private startFrom(el: HTMLAudioElement, start: number): void {
    this.startAt.set(el, start);
    if (start > 0) el.currentTime = start;
  }

  /** Makes way for a fresh fetch on the active element. A prime still
   * downloading would share the connection with it, so it's dropped;
   * {@link primeNext} starts it again once the active track has downloaded. A
   * prime of the right track that's already fully fetched costs nothing, so it
   * stays. */
  private yieldStandby(): void {
    if (this.primed === undefined) return;
    const fetched = this.standby.networkState === NETWORK_IDLE;
    if (this.primed === this.queue[0] && fetched) return;
    this.releaseStandby();
  }

  /** Empties the standby element. `load()` with no `src` is what aborts a fetch
   * in flight; removing the attribute alone lets it run on. */
  private releaseStandby(): void {
    const el = this.standby;
    this.log(`Emptying ${this.name(el)}`, () => [this.describe(el)]);
    el.pause();
    el.removeAttribute("src");
    el.load();
    this.lastData.delete(el);
    this.stalled.delete(el);
    this.primed = undefined;
  }

  /** Points the standby element at whatever is next in the queue, so the next
   * boundary can be crossed without touching the network. It only starts a
   * fetch once the active element has finished its own, so the two never share
   * a slow connection. Cheap and idempotent: re-priming the track already
   * primed does nothing, and an empty queue releases the buffer. */
  private primeNext(): void {
    if (this.handoffBlocked) return;
    const next = this.queue[0];
    const el = this.standby;
    if (next === undefined) {
      if (this.primed !== undefined) this.releaseStandby();
      return;
    }
    // A next track that's another stretch of the file already playing needs
    // no stream of its own (see `continueInFile`).
    if (this.sameFile(this.current, next)) {
      if (this.primed !== undefined) this.releaseStandby();
      return;
    }
    if (this.primed === next && el.getAttribute("src")) return;
    if (this.primeFailed === next) return;
    if (this.audio.networkState !== NETWORK_IDLE) return;
    el.pause();
    this.log(
      `Preloading the next track, ${trackName(next)}, on ${this.name(el)}`,
    );
    this.primedQuality = streamQualityParam(this.getQuality());
    this.fetchStream(el, trackStreamUrl(next, this.primedQuality));
    this.startFrom(el, this.regionFor(next).start);
    this.primed = next;
  }

  /** Crosses a track boundary using the pre-buffered standby element: swap roles
   * and play. Deliberately synchronous and network-free — this runs from the
   * `ended` handler of a page that has, for the moment, stopped rendering audio
   * and is therefore at its most freezable. */
  private handoff(id: string): void {
    this.log(
      `Switching to ${this.name(this.standby)}, which has ${trackName(id)} preloaded`,
      () => [this.describe(this.standby)],
    );
    this.activeIndex = this.activeIndex === 0 ? 1 : 0;
    this.activeQuality = this.primedQuality;
    this.offset = 0;
    this.resumedFrom = null;
    this.knownDuration = null;
    this.clearFailure();
    this.primeFailed = undefined;
    this.current = id;
    // The preloaded stream was pointed at the track's start as it was known
    // then; it may have been marked somewhere else since.
    const start = this.regionFor(id).start;
    if (Math.abs(this.audio.currentTime - start) > SAME_POSITION_SECS) {
      this.audio.currentTime = start;
    }
    this.wantPlaying = true;
    void this.startPlaying(this.audio, "handoff").catch(() =>
      this.handoffFailed(id),
    );
    // The outgoing element is the standby now. `ended` already stopped it; a
    // *skip* did not, and a skipped track may still be downloading.
    this.releaseStandby();
    this.setPlaybackState("playing");
    // Primes straight away if the incoming track finished downloading while it
    // waited; otherwise its `suspend` will.
    this.primeNext();
  }

  /** The standby element was refused playback — Safari grants that permission
   * per element, and only against a user gesture, so a browser that ignores
   * {@link unlock} can only ever play the one element. Fall back to the element
   * that does have permission and never hand off again. */
  private handoffFailed(id: string): void {
    if (this.current !== id) return; // superseded by a later navigation
    this.log(
      `The browser wouldn't let ${this.name(this.audio)} play, so ${trackName(id)} is being loaded again on the other player. From now on only one player is used, and nothing is preloaded`,
    );
    this.handoffBlocked = true;
    const stranded = this.audio;
    stranded.pause();
    stranded.removeAttribute("src");
    stranded.load(); // abort its fetch, which would compete with the reload
    this.activeIndex = this.activeIndex === 0 ? 1 : 0;
    this.load(id);
  }

  /** Claims playback permission for the standby element while a user gesture is
   * still on the stack. Muted so the listener hears nothing of the next track;
   * the element is returned to the start and unmuted before it is ever needed.
   * With nothing primed yet (the usual case, since priming waits on the active
   * download) it borrows {@link SILENCE} to play, and gives it back after. */
  private unlock(): void {
    if (this.handoffBlocked) return;
    const el = this.standby;
    const borrowed = !el.getAttribute("src");
    if (borrowed) el.src = SILENCE;
    el.muted = true;
    this.log(
      `Asking permission for ${this.name(el)} to play later, with a muted play while the user's tap is still in progress`,
      () => [this.describe(el)],
    );
    void this.startPlaying(el, "unlock")
      .then(() => {
        el.pause();
        if (!borrowed) {
          el.currentTime = this.startAt.get(el) ?? 0;
        } else if (el.getAttribute("src") === SILENCE) {
          // Not already replaced by a prime.
          el.removeAttribute("src");
          el.load();
        }
        el.muted = false;
      })
      .catch(() => {
        el.muted = false;
      });
  }

  /** Advances to the next queued track, pushing the current one onto the history
   * stack. Returns `false` (leaving playback untouched) when the queue is empty.
   * `ended` is `true` when the current track reached its end (auto-advance)
   * rather than being skipped, which decides whether it's logged as a completed
   * play. */
  private goNext(ended: boolean): boolean {
    const next = this.queue.shift();
    if (next === undefined) {
      // Nothing to advance to. A track that ended still counts as a completed
      // play; a skip with an empty queue leaves the current track playing, so it
      // doesn't.
      if (ended) this.notePlayCompleted(true);
      return false;
    }
    // Decided before the move (it reads the outgoing element's position) but
    // reported after it: `onPlayCompleted` and `onTrackChange` both put requests
    // on the wire, and nothing may share the boundary with getting audio going
    // again.
    this.log(
      `${ended ? "The track ended" : "Skipping ahead"}: moving on to ${trackName(next)}, which ${this.primed === next ? "is preloaded" : "isn't preloaded, so it loads now"}`,
    );
    const completed = this.completedPlay(ended);
    const previous = this.current;
    if (this.sameFile(previous, next)) this.continueInFile(next);
    else if (this.primed === next) this.handoff(next);
    else this.load(next);
    if (previous !== undefined) this.history.push(previous);
    if (completed !== undefined) this.events.onPlayCompleted(completed);
    this.events.onTrackChange(next, "next");
    return true;
  }

  /** Steps back to the previous track, returning the current one to the front of
   * the queue. Skipping back logs the abandoned track as a play if it played
   * past its halfway mark. */
  private goPrev(): boolean {
    const prev = this.history.pop();
    if (prev === undefined) return false;
    this.log(`Going back to ${trackName(prev)}`);
    const completed = this.completedPlay(false);
    const from = this.current;
    if (from !== undefined) this.queue.unshift(from);
    if (this.sameFile(from, prev)) this.continueInFile(prev);
    else this.load(prev);
    if (completed !== undefined) this.events.onPlayCompleted(completed);
    this.events.onTrackChange(prev, "previous");
    return true;
  }

  /** Moves on to track `id`, another stretch of the file already playing,
   * without loading anything: the stream is the same audio, so it plays on
   * (or seeks, when `id` doesn't start where the playhead is) and only the
   * track it counts as changes. Two songs cut from one file, played in order,
   * run into each other as they do in the file. */
  private continueInFile(id: string): void {
    const start = this.regionFor(id).start;
    const at = this.filePosition;
    this.log(
      `${trackName(id)} is part of the file already playing, so nothing is loaded`,
    );
    this.current = id;
    this.resumedFrom = null;
    this.clearFailure();
    this.primeFailed = undefined;
    if (Math.abs(at - start) > SAME_POSITION_SECS || this.audio.ended) {
      this.seekFile(start);
    }
    this.wantPlaying = true;
    if (this.audio.paused) {
      void this.startPlaying(this.audio, "resume").catch(() => {});
    }
    this.holdSession();
    this.setPlaybackState("playing");
    this.yieldStandby();
    this.primeNext();
    this.watchBoundary();
  }

  /** What the end of the audio being played means: the next track, or the
   * end of the queue. While the whole file is being inspected it's only a
   * stop: nothing moves on, and no play is counted. */
  private finishTrack(): void {
    if (this.inspecting) {
      this.stopAt = null;
      this.haltPlayback();
      this.events.onTransport();
      return;
    }
    if (!this.goNext(true)) this.events.onQueueDry();
  }

  /** Where in the file playback is to stop of the engine's own accord, short
   * of the file's end: the end of the current track's stretch, or, while
   * {@link inspecting}, the end marker playback set off from before. `null`
   * when only the file's end stops it, which the browser reports itself. */
  private boundary(): number | null {
    if (this.inspecting) return this.stopAt;
    const { end } = this.region();
    if (end === null) return null;
    const length = this.fileDuration;
    return length !== null && end > length - SAME_POSITION_SECS ? null : end;
  }

  private clearBoundaryTimer(): void {
    if (this.boundaryTimer !== undefined) clearTimeout(this.boundaryTimer);
    this.boundaryTimer = undefined;
  }

  /** Acts on playback having reached {@link boundary}, or, when it's close,
   * sets a timer for the moment it will. Run on every `timeupdate`, which
   * keeps coming while the page is hidden; the timer is what makes the stop
   * land on the mark rather than up to a quarter of a second past it. */
  private watchBoundary(): void {
    this.clearBoundaryTimer();
    const at = this.boundary();
    if (at === null || this.current === undefined) return;
    const el = this.audio;
    if (el.paused || el.ended) return;
    const left = at - this.filePosition;
    if (left <= 0.01) {
      this.reachBoundary(at);
    } else if (left < BOUNDARY_TIMER_SECS) {
      this.boundaryTimer = setTimeout(() => this.watchBoundary(), left * 1000);
    }
  }

  private reachBoundary(at: number): void {
    if (this.inspecting) {
      this.log(`Stopping at the end marker, ${formatSeconds(at, true)}`);
      this.stopAt = null;
      this.haltPlayback();
      // On the mark exactly, wherever the timer let it get to.
      this.seekFile(at);
      this.events.onTransport();
      return;
    }
    this.log(
      `${trackName(this.current)} reached the end of its stretch of the file, at ${formatSeconds(at, true)}`,
    );
    this.finishTrack();
  }

  /** The track to report as a completed play when leaving the current one, or
   * `undefined` for none — either unconditionally (`force`, when it reached its
   * end) or when it played at least halfway. Must be called before the outgoing
   * element stops being the active one. */
  private completedPlay(force: boolean): string | undefined {
    const id = this.current;
    if (id === undefined) return undefined;
    return force || this.pastHalfway ? id : undefined;
  }

  /** Reports the current track as a completed play, on the same terms as
   * {@link completedPlay}, when there is no move to sequence it against. */
  private notePlayCompleted(force: boolean): void {
    const id = this.completedPlay(force);
    if (id !== undefined) this.events.onPlayCompleted(id);
  }

  /** Starts the keep-alive, if there is one and it isn't going already.
   * Called wherever playback starts. It only gets anywhere from a user's
   * action, or while the page is visible: once Chrome's media service has
   * lapsed, a `play()` from a hidden page is refused (see "Why a keep-alive").
   * That's why {@link releaseSession} is never called on the engine's own
   * initiative. */
  private holdSession(): void {
    const keepAlive = this.keepAlive;
    if (keepAlive?.paused) {
      void this.startPlaying(keepAlive, "keep-alive").catch(() => {});
    }
  }

  /** Stops the keep-alive: playback is meant to stop too. Only for a stop the
   * user asked for (pause, stop) or can't be helped (a failed track) — never
   * between tracks, which is the gap the keep-alive exists to cover. */
  private releaseSession(): void {
    this.keepAlive?.pause();
  }

  private setPlaybackState(state: MediaSessionPlaybackState): void {
    if (this.media) this.media.playbackState = state;
  }

  /** Reports position and duration to the OS so the lock-screen scrubber stays
   * in sync. Silently skipped until the duration is known. */
  private updatePositionState(): void {
    const duration = this.duration;
    if (!this.media?.setPositionState || duration === null) return;
    this.media.setPositionState({
      duration,
      playbackRate: 1,
      position: Math.min(Math.max(this.position, 0), duration),
    });
  }

  /** Moves the playhead to `seconds`, clamped to the track.
   *
   * A stream with a known length (a file served whole, or a transcode of a
   * file whose length is recorded) seeks in place: the browser range-requests
   * whatever it needs. A stream without one can't — no length, no range
   * support — so it seeks in place only within what it has already buffered.
   * Anywhere else the stream is restarted from the target (see
   * {@link restartAt}). */
  seek(seconds: number): void {
    this.log(`Asked to seek to ${formatSeconds(seconds, true)}`);
    this.resumedFrom = null;
    const duration = this.duration;
    let target = Math.max(seconds, 0);
    if (duration !== null) target = Math.min(target, duration);
    this.seekFile(this.region().start + target);
    // Set off from before the end marker, or from past it.
    this.armStop();
    this.watchBoundary();
  }

  /** Moves the playhead to `target` seconds into the file. */
  private seekFile(target: number): void {
    const el = this.audio;
    // Wherever the stream was meant to start, this is where it is now.
    this.startAt.delete(el);
    const local = target - this.offset;
    const inPlace =
      local >= 0 &&
      // Before its metadata loads, the element keeps the position as where to
      // start once it does — nor could it tell a transcode from a file yet.
      (el.readyState < HAVE_METADATA ||
        Number.isFinite(el.duration) ||
        inRanges(el.buffered, local));
    if (inPlace) el.currentTime = local;
    else
      this.restartAt(
        target,
        "a transcode can only seek within what it has buffered",
      );
  }

  /** Re-requests the current track's transcode starting at `target` seconds,
   * via the backend's `start` param. The new stream's timeline begins at zero,
   * which {@link offset} accounts for. `why` says why, for the log. */
  private restartAt(target: number, why: string): void {
    const id = this.current;
    if (id === undefined) return;
    const duration = this.fileDuration;
    if (duration !== null && target >= duration) {
      // Nothing left to stream: finish the track, as `ended` would.
      this.finishTrack();
      return;
    }
    const start = Math.round(target * 1000) / 1000;
    const el = this.audio;
    this.log(
      `Restarting the stream of ${trackName(id)} at ${formatSeconds(start, true)}: ${why}`,
    );
    this.offset = start;
    this.clearFailure();
    this.fetchStream(el, trackStreamUrl(id, this.activeQuality, start));
    this.startAt.delete(el); // the stream itself starts there
    this.yieldStandby();
    if (this.wantPlaying) void this.startPlaying(el, "restart").catch(() => {});
    this.updatePositionState();
    this.events.onTransport();
  }

  /** Restarts the current track where it stopped if its stream ended early.
   * Returns whether it did, in which case the `ended` being handled isn't the
   * track's end and nothing moves on.
   *
   * Only a stream without a known length (a transcode of a file whose length
   * isn't recorded) can end early without anyone noticing (see "A stream cut
   * off mid-track" above). A stream with a length is treated like a file:
   * Chrome asks for any missing part by range. A stream that's restarted and
   * then ends again without getting any further is let go: the library's
   * length is probably wrong, or the file can't be decoded past that point. */
  private resumeCutShort(): boolean {
    const length = this.knownDuration;
    if (this.current === undefined || length === null) return false;
    if (!this.unbounded.has(this.audio)) return false;
    const reached = this.filePosition;
    const short = length - reached;
    if (short <= CUT_SHORT_SECS) return false;
    const stuck =
      this.resumedFrom !== null && reached <= this.resumedFrom + CUT_SHORT_SECS;
    if (stuck) {
      this.log(
        `${trackName(this.current)} ended ${formatSeconds(short)} before its end again, without getting any further than the restart. Moving on`,
      );
      return false;
    }
    this.resumedFrom = reached;
    this.restartAt(
      reached,
      `it ended ${formatSeconds(short)} before the track's end (${formatSeconds(length)}), so its download was cut off`,
    );
    return true;
  }

  /** Finds out why `id`'s stream from `src` failed, and reports it as the
   * track's {@link error}. A media element only says *that* a load failed, not
   * what the server answered, so this asks the server again — for a single byte
   * — and reads its refusal. A server that hands the stream over leaves the
   * element's own error code to explain it. */
  private async diagnose(
    id: string,
    src: string,
    code: number | undefined,
  ): Promise<void> {
    this.diagnosis?.abort();
    const controller = new AbortController();
    this.diagnosis = controller;
    let message: string;
    try {
      const response = await fetch(src, {
        headers: { Range: "bytes=0-0" },
        signal: controller.signal,
      });
      message = response.ok
        ? mediaErrorMessage(code)
        : streamRefusalMessage(
            response.status,
            response.headers.get("content-type"),
            await response.text(),
          );
    } catch {
      if (controller.signal.aborted) return; // moved on to another track
      message = "Couldn't reach the server";
    } finally {
      // Drops whatever a stream that was handed over still had to send.
      controller.abort();
    }
    if (this.diagnosis !== controller || this.current !== id) return;
    this.diagnosis = undefined;
    this.log(`${trackName(id)} failed to load: ${message}`);
    this.failure = message;
    this.events.onTransport();
  }

  /** Logs a track ending more than {@link CUT_SHORT_SECS} before the
   * library's length, on `ended`, before anything is done about it. For every
   * kind of stream: for a transcode it records the cut whether or not
   * {@link resumeCutShort} recovers; for a file served whole it reveals a
   * wrong library length. */
  private noteEarlyEnd(el: HTMLAudioElement): void {
    const id = this.current;
    const length = this.knownDuration;
    if (id === undefined || length === null) return;
    const short = length - this.filePosition;
    if (short <= CUT_SHORT_SECS) return;
    this.log(
      `${this.title(el)} stopped ${formatSeconds(short)} before the end of ${trackName(id)} (${formatSeconds(length)})`,
    );
  }

  /** Once `el`'s stream has its metadata, makes sure it's where it was meant
   * to start (see {@link startFrom}). A stream that can seek is put there. One
   * that can't (a transcode with no known length) is asked for again from
   * there, when it's the one playing; a preloaded one is left for the
   * boundary, which loads it afresh. */
  private applyStart(el: HTMLAudioElement): void {
    const start = this.startAt.get(el);
    if (start === undefined || start <= 0) return;
    const active = el === this.audio;
    // The whole file is in play: its start is as good a place as any.
    if (active && this.inspecting) return;
    const at = (active ? this.offset : 0) + el.currentTime;
    if (at >= start - SAME_POSITION_SECS) return;
    if (Number.isFinite(el.duration)) {
      el.currentTime = start - (active ? this.offset : 0);
    } else if (active) {
      this.restartAt(start, "the track starts part-way into its file");
    } else {
      this.primeFailed = this.primed;
      this.releaseStandby();
    }
  }

  /** Forgets the current track's failure, and stops looking into it. */
  private clearFailure(): void {
    this.diagnosis?.abort();
    this.diagnosis = undefined;
    this.failure = null;
  }

  private seekBy(offset: number): void {
    this.seek(this.position + offset);
  }

  /** Registers the browser callbacks that drive playback off the UI: the audio
   * elements' own events, and (where supported) the Media Session transport
   * actions — lock-screen, notification-shade, Bluetooth and headset controls,
   * which are what make the PWA behave like a native player. */
  private installHandlers(): void {
    const transport = () => this.events.onTransport();
    for (const el of this.elements) {
      // The standby element loads and buffers while the active one plays; only
      // the active one's events describe the transport the user can see.
      const active = () => el === this.audio;

      // Registered first, so each event's entry comes before anything the
      // handlers below go on to do about it.
      if (this.logger) {
        this.logEvents(el, LOGGED_EVENTS);
        // Which player received data when. Kept whether or not logging is
        // on (it's one assignment), so a stall is measured from the right
        // moment the instant logging is turned on.
        el.addEventListener("progress", () => this.noteData(el));
        el.addEventListener("durationchange", () => {
          this.log(`${this.title(el)} now has ${describeLength(el)}`);
        });
      }

      el.addEventListener("play", () => {
        if (active()) transport();
      });
      el.addEventListener("pause", () => {
        if (active()) transport();
      });
      // Whether the new stream is a transcode, for `resumeCutShort`. Recorded
      // now, while the duration still says so.
      el.addEventListener("loadedmetadata", () => {
        if (Number.isFinite(el.duration)) this.unbounded.delete(el);
        else this.unbounded.add(el);
        this.applyStart(el);
      });
      el.addEventListener("durationchange", () => {
        if (!active()) return;
        this.updatePositionState();
        transport();
      });
      el.addEventListener("timeupdate", () => {
        if (!active()) return;
        this.watchBoundary();
        this.updatePositionState();
        transport();
      });
      // What moves `loading` and `buffered`, for the bar's spinner and the
      // timeline's loaded stretch.
      for (const type of [
        "waiting",
        "playing",
        "canplay",
        "seeking",
        "seeked",
        "progress",
      ]) {
        el.addEventListener(type, () => {
          if (!active()) return;
          // Playback starting, or landing somewhere new, may be next to a
          // boundary.
          if (type === "playing" || type === "seeked") this.watchBoundary();
          transport();
        });
      }

      // The active track's download has settled, so the connection is free to
      // prime the next one. `primeNext` checks the network really went idle.
      // A settled download is also what makes the element's duration
      // trustworthy (see `duration`), so the bar re-reads it.
      el.addEventListener("suspend", () => {
        if (!active()) return;
        this.primeNext();
        this.updatePositionState();
        transport();
      });

      // Auto-advance when the current track finishes. This fires from the
      // browser's media-event dispatch, so it keeps working while the app is
      // backgrounded or the screen is locked. `goNext(true)` logs the finished
      // track as a completed play whether or not there's a next one. A
      // stream without a known length can fire `ended` mid-track when its
      // download is cut off. That one is picked back up instead.
      el.addEventListener("ended", () => {
        if (!active()) return;
        this.noteEarlyEnd(el);
        if (this.resumeCutShort()) return;
        this.finishTrack();
      });

      // A stream that fails to load (network drop, deleted file) leaves the
      // track in the bar, paused, saying why, for the user to retry or skip
      // past — deliberately *not* auto-advancing, which would silently race
      // through an entire queue on a dropped connection, or a collection whose
      // drive is unplugged. The same failure on the *standby* element is not
      // user-visible at all: drop the prime and let the boundary fall back to a
      // fresh load, which will show the failure if it happens again.
      el.addEventListener("error", () => {
        if (!active()) {
          this.primeFailed = this.primed;
          this.primed = undefined;
          return;
        }
        const id = this.current;
        if (id === undefined) return; // teardown, not a real failure
        const src = el.getAttribute("src");
        if (!src) return;
        console.error("audio stream failed", el.error?.message ?? "");
        this.wantPlaying = false;
        this.releaseSession();
        this.setPlaybackState("paused");
        void this.diagnose(id, src, el.error?.code);
        transport();
      });
    }

    // Last-resort recovery. If the platform stalled a boundary anyway — the
    // element is loaded and we believe we should be playing, but it is sitting
    // paused — getting the app back on screen lifts every restriction that could
    // have caused it, so try again there.
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") return;
      if (!this.wantPlaying || this.current === undefined) return;
      if (!this.audio.paused || this.audio.ended) return;
      this.log(
        "The app is back on screen, but the track that should be playing is paused: trying to play it again",
      );
      void this.startPlaying(this.audio, "visible-retry").catch(() => {});
      this.holdSession();
    });

    // The keep-alive's own transport, which nothing else reports: if Chrome
    // pauses it, that's the moment the page stands to lose its audio.
    if (this.keepAlive && this.logger) {
      const { play, playing, pause, error } = LOGGED_EVENTS;
      this.logEvents(this.keepAlive, { play, playing, pause, error });
    }

    this.installMediaActionHandlers();
  }

  /** Registers (or re-registers) the Media Session transport actions —
   * lock-screen, notification-shade, Bluetooth and headset controls. Paired
   * with {@link teardownMediaActionHandlers}, which {@link stop} uses to make
   * sure a closed track can't be resumed from outside the app. */
  private installMediaActionHandlers(): void {
    const media = this.media;
    if (!media) return;
    this.setMediaActionHandler("play", () => this.play());
    this.setMediaActionHandler("pause", () => this.pause());
    this.setMediaActionHandler("nexttrack", () => this.skipNext());
    this.setMediaActionHandler("previoustrack", () => this.skipPrevious());
    this.setMediaActionHandler("seekbackward", (d) =>
      this.seekBy(-(d.seekOffset ?? 10)),
    );
    this.setMediaActionHandler("seekforward", (d) =>
      this.seekBy(d.seekOffset ?? 10),
    );
    this.setMediaActionHandler("seekto", (d) => {
      if (d.seekTime != null) this.seek(d.seekTime);
    });
    this.mediaHandlersInstalled = true;
  }

  /** Unregisters every Media Session transport action, so a hardware or
   * Bluetooth control has nothing left to call. */
  private teardownMediaActionHandlers(): void {
    if (!this.mediaHandlersInstalled) return;
    this.setMediaActionHandler("play", null);
    this.setMediaActionHandler("pause", null);
    this.setMediaActionHandler("nexttrack", null);
    this.setMediaActionHandler("previoustrack", null);
    this.setMediaActionHandler("seekbackward", null);
    this.setMediaActionHandler("seekforward", null);
    this.setMediaActionHandler("seekto", null);
    this.mediaHandlersInstalled = false;
  }

  private setMediaActionHandler(
    action: MediaSessionAction,
    handler: MediaSessionActionHandler | null,
  ): void {
    const logged: MediaSessionActionHandler | null =
      handler && this.logger
        ? (details) => {
            const name = MEDIA_ACTION_NAMES[action] ?? action;
            const to =
              details.seekTime != null
                ? `, to ${formatSeconds(details.seekTime, true)}`
                : "";
            this.log(
              `Media control pressed (lock screen, notification or headset): ${name}${to}`,
            );
            handler(details);
          }
        : handler;
    try {
      this.media?.setActionHandler(action, logged);
    } catch {
      // An action this browser doesn't know about — nothing to degrade.
    }
  }

  // ── Diagnostics ────────────────────────────────────────────────────────────

  /** Logs `message`, with the `details` the thunk builds, while logging is
   * on. The thunk is only called then, so describing the players costs
   * nothing while it's off. */
  private log(message: string, details?: () => string[]): void {
    const logger = this.logger;
    if (logger?.enabled) logger.add("playback", message, details?.());
  }

  /** Logs each of `events` on `el`, saying what it means for the player. */
  private logEvents(
    el: HTMLAudioElement,
    events: Partial<Record<keyof typeof LOGGED_EVENTS, string>>,
  ): void {
    for (const [type, meaning] of Object.entries(events)) {
      el.addEventListener(type, () => {
        if (!this.logger?.enabled) return;
        this.log(`${this.title(el)} ${meaning}`, () => [this.describe(el)]);
      });
    }
  }

  /** Notes that `el` has just received data, and, if it had been logged as
   * stalled, that it's receiving data again. */
  private noteData(el: HTMLAudioElement): void {
    const now = performance.now();
    const since = this.lastData.get(el);
    this.lastData.set(el, now);
    if (!this.stalled.delete(el) || since === undefined) return;
    this.log(
      `${this.title(el)} is receiving data again, after ${Math.round((now - since) / 1000)} s without any`,
    );
  }

  /** Logs any player that has been downloading for {@link STALL_SECS} with
   * nothing arriving, once per stall. Run on the status timer. */
  private checkStalls(): void {
    if (!this.logger?.enabled) return;
    const now = performance.now();
    for (const el of this.elements) {
      if (el.networkState !== NETWORK_LOADING || this.stalled.has(el)) continue;
      const since = this.lastData.get(el);
      if (since === undefined || now - since < STALL_SECS * 1000) continue;
      this.stalled.add(el);
      this.log(
        `${this.title(el)} has been downloading for ${Math.round((now - since) / 1000)} s without receiving any data`,
      );
    }
  }

  /** Logs a finished request one of the players made for a stream, from its
   * Resource Timing entry: the only view the page gets of the browser's own
   * range requests and retries. Anything else (the app's own fetches) is
   * passed over. */
  private logDownload(entry: StreamTimingEntry): void {
    if (!this.logger?.enabled) return;
    if (!/\/api\/tracks\/[^/?]+\/stream(?:\?|$)/.test(entry.name)) return;
    const status =
      entry.responseStatus !== undefined && entry.responseStatus > 0
        ? `response ${entry.responseStatus}`
        : "response status unknown";
    const size =
      entry.encodedBodySize !== undefined
        ? formatBytes(entry.encodedBodySize)
        : "an unknown amount";
    const took = formatElapsed(entry.responseEnd - entry.startTime);
    this.log(
      `A download for ${describeSrc(entry.name)} finished: ${status}, ${size} in ${took}`,
    );
  }

  /** Calls `play()` on `el`, logging how the browser answers it. */
  private startPlaying(el: HTMLAudioElement, why: string): Promise<void> {
    const playing = el.play();
    if (this.logger) {
      const reason = PLAY_REASONS[why] ?? why;
      playing.then(
        () => this.log(`The browser let ${this.name(el)} play (${reason})`),
        (err: unknown) =>
          this.log(
            `The browser refused to let ${this.name(el)} play (${reason})`,
            () => [describeError(err)],
          ),
      );
    }
    return playing;
  }

  /** A player's name and its part: "player A (current)" is the one playing,
   * "player B (standby)" the one holding the next track. */
  private name(el: HTMLAudioElement): string {
    if (el === this.keepAlive) return "the keep-alive player";
    const letter = el === this.elements[0] ? "A" : "B";
    return `player ${letter} (${el === this.audio ? "current" : "standby"})`;
  }

  /** {@link name}, capitalized to start a sentence. */
  private title(el: HTMLAudioElement): string {
    const name = this.name(el);
    return `${name[0]!.toUpperCase()}${name.slice(1)}`;
  }

  /** One player's state, on one line. */
  private describe(el: HTMLAudioElement): string {
    const at = formatSeconds(el.currentTime, true);
    const parts = [
      el.ended
        ? `ended at ${at}`
        : el.paused
          ? `paused at ${at}`
          : `playing at ${at}`,
    ];
    if (el.muted) parts.push("muted");
    if (el.volume !== 1) parts.push(`volume ${Math.round(el.volume * 100)}%`);
    const ranges: string[] = [];
    for (let i = 0; i < el.buffered.length; i++) {
      ranges.push(
        `${formatSeconds(el.buffered.start(i))}–${formatSeconds(el.buffered.end(i))}`,
      );
    }
    parts.push(
      ranges.length > 0 ? `buffered ${ranges.join(", ")}` : "nothing buffered",
    );
    parts.push(describeLength(el));
    parts.push(READY_STATES[el.readyState] ?? `ready state ${el.readyState}`);
    parts.push(
      NETWORK_STATES[el.networkState] ?? `network state ${el.networkState}`,
    );
    const lastData = this.lastData.get(el);
    if (el.networkState === NETWORK_LOADING && lastData !== undefined) {
      parts.push(
        `last data ${Math.round((performance.now() - lastData) / 1000)} s ago`,
      );
    }
    const decoded = (el as HTMLAudioElement & DecodedByteCount)
      .webkitAudioDecodedByteCount;
    if (decoded !== undefined) parts.push(`${formatBytes(decoded)} decoded`);
    if (el.error) {
      const kind = MEDIA_ERRORS[el.error.code] ?? `code ${el.error.code}`;
      parts.push(
        `error: ${kind}${el.error.message ? ` (${el.error.message})` : ""}`,
      );
    }
    parts.push(describeSrc(el.getAttribute("src")));
    return parts.join(" · ");
  }

  /** Logs the players' state on the page events that may be the last chance
   * to (hidden, frozen) or the first since (shown, resumed), and the iOS audio
   * session's changes, and starts the periodic status. Only an engine with a
   * logger does any of this, but it does it whether or not logging is on: it
   * can be turned on at any time. */
  private installDiagnostics(): void {
    const session = (navigator as Navigator & AudioSessionNavigator)
      .audioSession;
    if (this.logger?.enabled) this.logSettings();
    session?.addEventListener?.("statechange", () =>
      this.log(
        `The iOS audio session is now ${session.state ?? "in an unknown state"}`,
      ),
    );
    for (const type of STATUS_PAGE_EVENTS) {
      document.addEventListener(type, () => this.logStatus(true));
    }
    // The engine lives as long as the app, so the interval is never cleared.
    setInterval(() => {
      this.checkStalls();
      this.logStatus(false);
    }, HIDDEN_STATUS_MS);
    // The players' own requests aren't visible to page code, but Resource
    // Timing reports each once it finishes. An observer, rather than
    // `getEntriesByType`, so the browser's entry buffer limit doesn't apply.
    if (typeof PerformanceObserver !== "undefined") {
      try {
        const observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            this.logDownload(entry as unknown as StreamTimingEntry);
          }
        });
        observer.observe({ type: "resource", buffered: false });
      } catch {
        // A browser without resource entries: the log goes without them.
      }
    }
  }

  /** Logs both players' state while a track is loaded — often while the page
   * is hidden, rarely while it's on screen, and at once when `now`. Each entry
   * says how far the wall clock and the track's position moved since the
   * last: a track whose position keeps pace with the clock is playing,
   * whatever the speaker says, and a long gap between entries means the page
   * wasn't running at all. */
  private logStatus(now: boolean): void {
    if (this.current === undefined || !this.logger?.enabled) {
      this.lastStatus = undefined;
      return;
    }
    const wall = Date.now();
    const last = this.lastStatus;
    const hidden = document.visibilityState === "hidden";
    if (!now && !hidden && last && wall - last.wall < VISIBLE_STATUS_MS) {
      return;
    }
    const position = this.filePosition;
    this.lastStatus = { wall, position };
    const length = this.knownDuration;
    const of = length !== null ? ` of ${formatSeconds(length)}` : "";
    this.log(
      `Status: ${trackName(this.current)} at ${formatSeconds(position, true)}${of}`,
      () => {
        const lines: string[] = [];
        if (last) {
          const elapsed = (wall - last.wall) / 1000;
          const moved = position - last.position;
          const pace =
            Math.abs(moved) < 0.05
              ? "the track didn't move"
              : Math.abs(moved - elapsed) < 0.5
                ? "the track kept pace"
                : `the track moved ${moved.toFixed(1)} s`;
          lines.push(`${elapsed.toFixed(1)} s since the last status; ${pace}`);
        }
        const session = (navigator as Navigator & AudioSessionNavigator)
          .audioSession;
        const facts = [
          `Page ${document.visibilityState}`,
          `lock-screen controls show ${this.media?.playbackState ?? "nothing (no media session)"}`,
        ];
        if (session)
          facts.push(`iOS audio session ${session.state ?? "unknown"}`);
        lines.push(facts.join(" · "));
        for (const el of [this.audio, this.standby]) {
          lines.push(`${this.title(el)}: ${this.describe(el)}`);
        }
        const keepAlive = this.keepAlive;
        if (keepAlive) {
          lines.push(
            `Keep-alive player: ${keepAlive.paused ? "paused" : "playing"} at ${formatSeconds(keepAlive.currentTime, true)}`,
          );
        }
        return lines;
      },
    );
  }
}
