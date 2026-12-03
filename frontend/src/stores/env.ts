import {
  AudioEngine,
  type AudioQualityPref,
  type EngineEvents,
  type Player,
  type TrackRegion,
} from "../audio/engine";
import type { AttachmentRow } from "api-client";
import { openChangeStream, type OpenChangeStream } from "../api/events";
import { uploadAttachment } from "../api/attachment";
import type { Logger } from "../log/log";

/** The bits of the browser environment stores read or write directly, injected
 * so store unit tests can pass fakes instead of relying on a DOM (the vitest
 * config runs stores in the `node` environment — see `state management` rule 7
 * in the plan). Everything here is a straight narrowing of a real browser API;
 * `browserEnv()` is what production and the dev harness use. */
export interface AppEnv {
  /** `localStorage`, narrowed to what the persisted-preference helpers need. */
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  /** `window.matchMedia`, for the "system" theme's dark/light query. */
  matchMedia: (query: string) => MediaQueryList;
  /** Writes the theme onto the document: `attr` mirrors index.html's pre-paint
   * bootstrap script (`null` clears `data-theme`, otherwise it's set to it), and
   * `themeColor` repoints the single `theme-color` meta so Android tints the
   * status bar behind the clock correctly (see `stores/app/theme.ts`). */
  setDocumentTheme: (attr: "light" | "dark" | null, themeColor: string) => void;
  /** `navigator.clipboard.writeText`. Called synchronously from the click
   * that asks for it: Safari only lets a gesture's own call stack write. */
  writeClipboardText: (text: string) => Promise<void>;
  /** Offers `text` to the user as a file named `name`, to be saved where they
   * choose. Resolves `false` when they decline (cancel the save dialog). Called
   * synchronously from the click that asks for it, like
   * {@link AppEnv.writeClipboardText}: the save dialog needs the gesture too. */
  saveTextFile: (name: string, text: string, type: string) => Promise<boolean>;
  /** Builds what plays the tracks: the audio engine, with its two hidden
   * `<audio>` elements and the OS media session. Called on the first play.
   * `regionOf` says which stretch of its file a track is, for the tracks that
   * aren't their whole file. */
  createPlayer: (
    events: EngineEvents,
    getQuality: () => AudioQualityPref,
    logger: Logger,
    regionOf: (id: string) => TrackRegion | undefined,
  ) => Player;
  /** What the log says about where the app is running (its build, the
   * browser, whether it's installed, visible and online), one fact a line —
   * written when logging starts, and when a page loads with it on. */
  describeEnvironment: () => string[];
  /** Opens the server's change stream (`api/events.ts`), which live updates
   * follow. Absent, there are no live updates: the boot loads go out at once,
   * and data changes only when it's refreshed. Store tests leave it out, or
   * hand in a fake to drive. */
  openChangeStream?: OpenChangeStream;
  /** Forgets everything the browser remembers for the app, for a collection
   * that has never been scanned: it empties `localStorage`, and reloads the
   * page so that the stores, which read it as they were built, start from
   * nothing too. `true` when the page is reloading. Each load of the
   * onboarding page calls it, and the load the reload brings about only
   * empties the storage again (of what the old page wrote as it unloaded),
   * so it reloads once, not over and over. */
  startFresh: () => boolean;
  /** Uploads content into the attachment store (`api/attachment.ts`),
   * reporting how much has gone as it goes, and answers the attachment's
   * record. Rejects with an `AbortError` when `signal` aborts it, and with the
   * words the field shows when the server refuses it. */
  uploadAttachment: (
    content: Blob,
    onProgress: (sent: number, total: number) => void,
    signal: AbortSignal,
  ) => Promise<AttachmentRow>;
}

/** The File System Access API's save dialog, which TypeScript's DOM library
 * doesn't declare yet — and which only Chromium has. */
interface SaveFilePickerWindow {
  showSaveFilePicker?: (options: {
    suggestedName: string;
    types: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<FileSystemFileHandle>;
}

/** Saves `text` as `name` through the browser's save dialog where there is one
 * to call (Chromium), so the user picks where it goes. Elsewhere it's a plain
 * download, which asks or doesn't as the browser's own settings say. */
async function saveTextFile(
  name: string,
  text: string,
  type: string,
): Promise<boolean> {
  const blob = new Blob([text], { type });
  const picker = (window as SaveFilePickerWindow).showSaveFilePicker;
  if (picker) {
    const extension = name.slice(name.lastIndexOf("."));
    let handle: FileSystemFileHandle;
    try {
      handle = await picker({
        suggestedName: name,
        types: [{ description: "CSV file", accept: { [type]: [extension] } }],
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return false;
      }
      throw err;
    }
    const writable = await handle.createWritable();
    await writable.write(blob);
    await writable.close();
    return true;
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // Revoked on a later task, once the click has started the download.
  setTimeout(() => URL.revokeObjectURL(url), 0);
  return true;
}

/** Puts `text` on the clipboard. `navigator.clipboard` exists only in a secure
 * context, so a page served over plain HTTP from a LAN address falls back to
 * copying a selected, offscreen `<textarea>`, which works anywhere as long as
 * it runs in the click's own call stack. */
export function writeClipboardText(text: string): Promise<void> {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  const focused = document.activeElement;
  document.body.append(area);
  area.select();
  const copied = document.execCommand("copy");
  area.remove();
  if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  return copied
    ? Promise.resolve()
    : Promise.reject(new Error("the browser refused to copy"));
}

/** The real browser environment — what `main.tsx` and the dev harness use. */
export function browserEnv(): AppEnv {
  return {
    storage: window.localStorage,
    matchMedia: (query) => window.matchMedia(query),
    setDocumentTheme: (attr, themeColor) => {
      if (attr === null) document.documentElement.removeAttribute("data-theme");
      else document.documentElement.setAttribute("data-theme", attr);
      const meta = document.head.querySelector<HTMLMetaElement>(
        'meta[name="theme-color"]',
      );
      if (meta) meta.content = themeColor;
    },
    writeClipboardText,
    saveTextFile,
    createPlayer: (events, getQuality, logger, regionOf) =>
      new AudioEngine(events, getQuality, logger, regionOf),
    describeEnvironment,
    openChangeStream: (handlers) => openChangeStream(handlers),
    uploadAttachment,
    startFresh,
  };
}

/** Marks the load that {@link startFresh}'s reload brings about, in
 * `sessionStorage`, which outlives the reload but not the tab. */
const FRESH_KEY = "radiocrate.startedFresh";

/** See {@link AppEnv.startFresh}. */
function startFresh(): boolean {
  try {
    const reloaded = sessionStorage.getItem(FRESH_KEY) !== null;
    sessionStorage.removeItem(FRESH_KEY);
    const empty = localStorage.length === 0;
    localStorage.clear();
    if (reloaded || empty) return false;
    sessionStorage.setItem(FRESH_KEY, "1");
    location.reload();
    return true;
  } catch {
    // Private-mode storage denial: nothing remembered to forget.
    return false;
  }
}

/** See {@link AppEnv.describeEnvironment}. */
function describeEnvironment(): string[] {
  const installed =
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return [
    `App build ${__BUILD_ID__}`,
    `Browser: ${navigator.userAgent}`,
    installed ? "Running as an installed app" : "Running in a browser tab",
    `Page ${document.visibilityState}`,
    navigator.onLine ? "Online" : "Offline",
  ];
}
