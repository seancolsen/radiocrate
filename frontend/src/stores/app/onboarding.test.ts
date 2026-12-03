import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppCollection, ScanProgress } from "api-client";

// The onboarding page's store side: whether the app or the page shows, and
// the first scan, started and followed to its end. The server is a stand-in.

vi.mock("api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("api-client")>();
  return {
    ...actual,
    appCollection: vi.fn(),
    collectionScan: vi.fn(() => Promise.resolve(null)),
    collectionScanProgress: vi.fn(),
    settingSet: vi.fn(() => Promise.resolve(null)),
    settingDelete: vi.fn(() => Promise.resolve(null)),
  };
});

import {
  appCollection,
  collectionScan,
  collectionScanProgress,
  settingDelete,
  settingSet,
} from "api-client";
import { createAppStore, type AppStoreBundle } from "./index";
import { fakeEnv } from "./testEnv";
import { SCAN_POLL_MS } from "./onboarding";

const NEW: AppCollection = {
  path: "/music",
  dbDir: "/music/.radiocrate",
  scanned: false,
};

const progress = (over: Partial<ScanProgress>): ScanProgress => ({
  state: "running",
  phase: "reading",
  done: 1,
  total: 2,
  covers: true,
  elapsedMs: 100,
  phaseElapsedMs: 50,
  files: 2,
  newTracks: null,
  newAlbums: null,
  error: null,
  ...over,
});

const IDLE = progress({ state: "idle", phase: null });
const DONE = progress({
  state: "done",
  phase: "saving",
  newTracks: 2,
  newAlbums: 1,
});

describe("onboarding", () => {
  let bundle: AppStoreBundle;
  const state = () => bundle.store.getState();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(appCollection).mockReset();
    vi.mocked(collectionScanProgress).mockReset();
    vi.mocked(settingSet).mockClear();
    vi.mocked(settingDelete).mockClear();
    vi.mocked(collectionScan).mockClear();
    bundle = createAppStore(fakeEnv());
  });

  afterEach(() => {
    bundle.dispose();
    vi.useRealTimers();
  });

  it("shows the app for a scanned collection, or one it can't ask about", async () => {
    vi.mocked(appCollection).mockResolvedValueOnce({ ...NEW, scanned: true });
    await bundle.actions.loadCollection();
    expect(state().onboarding).toBe("none");

    vi.mocked(appCollection).mockRejectedValueOnce(new Error("offline"));
    await bundle.actions.loadCollection();
    expect(state().onboarding).toBe("none");
  });

  it("forgets what the browser remembers for a new collection only", async () => {
    const env = fakeEnv();
    bundle.dispose();
    bundle = createAppStore(env);
    vi.mocked(appCollection).mockResolvedValueOnce({ ...NEW, scanned: true });
    await bundle.actions.loadCollection();
    expect(env.startFresh).not.toHaveBeenCalled();

    vi.mocked(appCollection).mockResolvedValueOnce(NEW);
    vi.mocked(collectionScanProgress).mockResolvedValueOnce(IDLE);
    await bundle.actions.loadCollection();
    expect(env.startFresh).toHaveBeenCalledOnce();
    expect(state().onboarding).toBe("onboarding");
  });

  it("shows nothing while the page reloads to start fresh", async () => {
    bundle.dispose();
    bundle = createAppStore(fakeEnv({ startFresh: vi.fn(() => true) }));
    vi.mocked(appCollection).mockResolvedValueOnce(NEW);
    await bundle.actions.loadCollection();
    expect(state().onboarding).toBe("unknown");
    expect(collectionScanProgress).not.toHaveBeenCalled();
  });

  it("shows the onboarding page for a new collection", async () => {
    vi.mocked(appCollection).mockResolvedValueOnce(NEW);
    vi.mocked(collectionScanProgress).mockResolvedValueOnce(IDLE);
    await bundle.actions.loadCollection();
    expect(state().onboarding).toBe("onboarding");
    expect(state().collection).toEqual(NEW);
    expect(state().firstScan.progress).toBeNull();
  });

  it("stores the covers opt-out, then follows the scan to its end", async () => {
    vi.mocked(appCollection).mockResolvedValueOnce(NEW);
    vi.mocked(collectionScanProgress)
      .mockResolvedValueOnce(IDLE)
      .mockResolvedValueOnce(progress({ done: 1 }))
      .mockResolvedValueOnce(DONE);
    await bundle.actions.loadCollection();

    const scanning = bundle.actions.startFirstScan(false);
    expect(state().firstScan.starting).toBe(true);
    await vi.waitFor(() =>
      expect(state().firstScan.progress?.state).toBe("running"),
    );
    expect(settingSet).toHaveBeenCalledWith({
      key: "scan_album_covers",
      value: "skip",
    });
    expect(state().settingOverrides.scan_album_covers).toBe("skip");
    // The setting is written before the scan, which reads it.
    expect(vi.mocked(settingSet).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(collectionScan).mock.invocationCallOrder[0],
    );

    await vi.advanceTimersByTimeAsync(SCAN_POLL_MS);
    await scanning;
    expect(state().firstScan.progress).toEqual(DONE);
    expect(state().collection?.scanned).toBe(true);
    expect(state().onboarding).toBe("onboarding");

    bundle.actions.finishOnboarding();
    expect(state().onboarding).toBe("none");
  });

  it("finds covers by default, clearing an earlier opt-out", async () => {
    vi.mocked(collectionScanProgress).mockResolvedValueOnce(DONE);
    await bundle.actions.startFirstScan(true);
    expect(settingDelete).toHaveBeenCalledWith({ key: "scan_album_covers" });
    expect(settingSet).not.toHaveBeenCalled();
  });

  it("follows a scan already under way when the page opens", async () => {
    vi.mocked(appCollection).mockResolvedValueOnce(NEW);
    vi.mocked(collectionScanProgress)
      .mockResolvedValueOnce(progress({ done: 1 }))
      .mockResolvedValueOnce(progress({ done: 1 }))
      .mockResolvedValueOnce(DONE);
    await bundle.actions.loadCollection();
    expect(state().firstScan.progress?.state).toBe("running");
    await vi.advanceTimersByTimeAsync(SCAN_POLL_MS);
    expect(state().firstScan.progress).toEqual(DONE);
    expect(collectionScan).not.toHaveBeenCalled();
  });

  it("says why a scan failed, and can start another", async () => {
    vi.mocked(collectionScanProgress).mockResolvedValueOnce(
      progress({ state: "failed", error: "disk full" }),
    );
    await bundle.actions.startFirstScan(true);
    expect(state().firstScan.error).toBe("disk full");

    vi.mocked(collectionScanProgress).mockResolvedValueOnce(DONE);
    await bundle.actions.startFirstScan(true);
    expect(state().firstScan.error).toBeNull();
    expect(state().firstScan.progress).toEqual(DONE);
  });

  it("says when the scan couldn't start", async () => {
    vi.mocked(collectionScan).mockRejectedValueOnce(new Error("refused"));
    await bundle.actions.startFirstScan(true);
    expect(state().firstScan.starting).toBe(false);
    expect(state().firstScan.error).toBe("The scan couldn't start: refused");
  });

  it("says when it loses touch with the scan, and takes it up again", async () => {
    vi.mocked(collectionScanProgress)
      .mockResolvedValueOnce(progress({ done: 1 }))
      .mockRejectedValueOnce(new Error("offline"));
    const scanning = bundle.actions.startFirstScan(true);
    await vi.waitFor(() =>
      expect(state().firstScan.progress?.state).toBe("running"),
    );
    await vi.advanceTimersByTimeAsync(SCAN_POLL_MS);
    await scanning;
    expect(state().firstScan.progress).toBeNull();
    expect(state().firstScan.error).toBe("Lost touch with the server: offline");

    vi.mocked(collectionScanProgress).mockResolvedValueOnce(DONE);
    await bundle.actions.startFirstScan(true);
    expect(collectionScan).toHaveBeenCalledTimes(2);
    expect(state().firstScan.progress).toEqual(DONE);
  });
});
