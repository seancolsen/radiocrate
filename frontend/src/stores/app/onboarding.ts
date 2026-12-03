// The onboarding page's actions: whether the app shows itself or the page, and
// the collection's first scan, which the page starts and follows.
//
// The server doesn't scan as it starts. It reads whether the collection has
// ever been scanned (`app.collection`), and a client that hears it hasn't shows
// the onboarding page instead of the app. The scan runs in the background on
// the server (`collection.scan`), and the page polls its progress
// (`collection.scan_progress`) until it's over.
//
// The app's boot loads wait until the app shows (`createStores()`): the scan
// holds the database's lock, so they'd wait on it, and while they wait they
// fill the browser's connections to the server, leaving the page's polls
// queued behind them until the scan is over.
//
// Split out of `actions.ts` like `./timeline.ts`: `createOnboardingActions` is
// called once, from `createAppActions`, and what it returns is spread into the
// app's actions.

import {
  appCollection,
  collectionScan,
  collectionScanProgress,
  settingDelete,
  settingSet,
  type ScanProgress,
} from "api-client";
import {
  SCAN_ALBUM_COVERS_FIND,
  SCAN_ALBUM_COVERS_SKIP,
  withSetting,
} from "../../state/settings";
import type { AppVanillaStore } from "./vanillaStore";

/** How often the page asks how the scan is going. */
export const SCAN_POLL_MS = 500;

export interface OnboardingActions {
  /** Asks the server about its collection, and whether it's ever been
   * scanned: a boot load, which decides between the app and the onboarding
   * page. When it can't tell (a server that's unreachable, an older one), the
   * app shows: a collection is new only when the server says so. A new one
   * starts with nothing the browser remembered from before (`startFresh`),
   * which may reload the page first. Its scan may already be under way,
   * started from another device or before a reload; then the page follows
   * it. */
  loadCollection: () => Promise<void>;
  /** Starts the collection's first scan, which looks for new albums' covers or
   * doesn't (`findCovers`): unchecked, the choice is stored as a setting every
   * later scan keeps to. Follows the scan's progress until it's over. A second
   * call while one is starting or running does nothing. */
  startFirstScan: (findCovers: boolean) => Promise<void>;
  /** Leaves the onboarding page for the app, once the first scan is done.
   * The app's boot loads go out then. */
  finishOnboarding: () => void;
}

export function createOnboardingActions(deps: {
  store: AppVanillaStore;
  /** Forgets what the browser remembers, for a new collection: `true` when
   * the page is reloading to do it (`AppEnv.startFresh`). */
  startFresh: () => boolean;
}): { actions: OnboardingActions; dispose: () => void } {
  const { store, startFresh } = deps;
  const { getState: get, setState: set } = store;

  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  /** Bumped by each new follow, so an older one's answers are dropped. */
  let followToken = 0;

  const scanning = (): boolean => {
    const scan = get().firstScan;
    return scan.starting || scan.progress?.state === "running";
  };

  const showProgress = (progress: ScanProgress) => {
    set((s) => {
      s.firstScan.progress = progress;
      s.firstScan.starting = false;
      if (progress.state === "failed") {
        s.firstScan.error = progress.error ?? "The scan failed.";
      }
      if (progress.state === "done" && s.collection) {
        s.collection.scanned = true;
      }
    });
  };

  /** Polls the scan's progress until it's over. */
  const follow = async (): Promise<void> => {
    const token = ++followToken;
    clearTimeout(pollTimer);
    for (;;) {
      let progress: ScanProgress;
      try {
        progress = await collectionScanProgress();
      } catch (err) {
        if (token !== followToken) return;
        // What the scan was doing is no longer known. Trying again asks for a
        // scan, which a server still running this one answers by carrying on,
        // and follows it from there.
        set((s) => {
          s.firstScan.starting = false;
          s.firstScan.progress = null;
          s.firstScan.error = `Lost touch with the server: ${message(err)}`;
        });
        return;
      }
      if (token !== followToken) return;
      showProgress(progress);
      if (progress.state !== "running") return;
      await new Promise<void>((resolve) => {
        pollTimer = setTimeout(resolve, SCAN_POLL_MS);
      });
      if (token !== followToken) return;
    }
  };

  const actions: OnboardingActions = {
    loadCollection: async () => {
      let collection;
      try {
        collection = await appCollection();
      } catch {
        set((s) => {
          s.onboarding = "none";
        });
        return;
      }
      // Only a server that says so has a new collection.
      const onboarding = collection?.scanned === false;
      // Nothing shows while the page reloads.
      if (onboarding && startFresh()) return;
      set((s) => {
        s.collection = collection ?? null;
        s.onboarding = onboarding ? "onboarding" : "none";
      });
      if (!onboarding) return;
      try {
        const progress = await collectionScanProgress();
        if (progress.state === "running") {
          showProgress(progress);
          void follow();
        }
      } catch {
        // Nothing under way that we know of: the page offers a scan.
      }
    },

    startFirstScan: async (findCovers) => {
      if (scanning()) return;
      set((s) => {
        s.firstScan = { starting: true, progress: null, error: null };
      });
      const key = "scan_album_covers";
      const value = findCovers
        ? SCAN_ALBUM_COVERS_FIND
        : SCAN_ALBUM_COVERS_SKIP;
      try {
        // Written before the scan starts, which reads it.
        if (findCovers) await settingDelete({ key });
        else await settingSet({ key, value });
        const overrides = withSetting(get().settingOverrides, key, value);
        set((s) => {
          s.settingOverrides = overrides;
        });
        await collectionScan();
      } catch (err) {
        set((s) => {
          s.firstScan.starting = false;
          s.firstScan.error = `The scan couldn't start: ${message(err)}`;
        });
        return;
      }
      await follow();
    },

    finishOnboarding: () => {
      if (get().onboarding !== "onboarding") return;
      if (get().firstScan.progress?.state !== "done") return;
      set((s) => {
        s.onboarding = "none";
      });
    },
  };

  const dispose = () => {
    followToken++;
    clearTimeout(pollTimer);
  };

  return { actions, dispose };
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
