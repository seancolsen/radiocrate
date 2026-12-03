import { CLIENT_ID, onRequest, onRpcFailure } from "api-client";
import { shallow } from "zustand/vanilla/shallow";
import { browserEnv, type AppEnv } from "./env";
import {
  createAppStore,
  selectEffectiveContextualQueries,
  selectEffectiveFieldMetadata,
  type AppState,
  type AppStoreBundle,
  type RecordRef,
} from "./app";
import { createCommandsStore, type CommandsStoreBundle } from "./commands";
import {
  createFormsStore,
  recordIdentity,
  type FormRetention,
  type FormsStoreBundle,
} from "./forms";
import { createMenusStore, type MenusStoreBundle } from "./menus";
import { createExpansionMemory, type ExpansionMemory } from "./recordForm";
import { createUpdateStore, type UpdateStoreBundle } from "./update";
import {
  createLiveUpdates,
  WriteTracker,
  type LiveUpdates,
} from "./liveUpdates";
import { embedChanges } from "../query/fieldMetadata";
import { describeError, stackLines } from "../log/log";

export interface Stores {
  app: AppStoreBundle;
  forms: FormsStoreBundle;
  /** What the user has left expanded in the record editor, for every form. */
  recordExpansion: ExpansionMemory;
  menus: MenusStoreBundle;
  commands: CommandsStoreBundle;
  update: UpdateStoreBundle;
  /** The browser environment the stores were built over, for what a component
   * hands on to a model of its own (a record form's uploads). */
  env: AppEnv;
  /** Tears down everything `createStores()` installed: the cross-store
   * subscriptions below, the global keydown, visibility and logging
   * listeners, and the app store's own `dispose` (the "system" theme
   * listener, pending debounce and log-save timers, saves waiting for the app
   * to go quiet). */
  dispose: () => void;
}

/**
 * Builds the whole store bundle **once, outside React** (state management:
 * "store topology") — the app, forms, menus, commands and update stores, in
 * that dependency order (the app store imports no other store; forms may
 * call app actions; commands and update read all the others). Runs the boot
 * loads and wires the two cross-store rules: rules that span stores, and so
 * belong to neither side of them.
 *
 * Building outside React keeps `StrictMode`'s double render and double
 * effects away from the boot fetches and the `matchMedia` listener. It does
 * *not* call `update.actions.initUpdates()`: registering the service worker is
 * `main.tsx`'s job, so neither the visual harness nor a store test registers
 * one.
 */
/** Every open tab and the identities of the records its editor is open on —
 * what the forms store is told to keep (`FormsActions.retain`). */
function selectFormRetention(s: AppState): FormRetention[] {
  return s.tabs.map((t) => {
    const target = s.pages[t.id]?.recordEditor;
    const identities = (records: readonly RecordRef[]) =>
      records.map((r) => recordIdentity(r.table, r.key));
    return {
      tabId: t.id,
      target: target ? identities(target.records) : null,
      behind: (target?.back ?? []).map((entry) => identities(entry.records)),
    };
  });
}

/** Retention compared by value: the resync re-points an editor at the same
 * records as new objects on every selection write, which isn't news. */
function sameRetention(
  a: readonly FormRetention[],
  b: readonly FormRetention[],
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (x, i) =>
        x.tabId === b[i].tabId &&
        (x.target === null || b[i].target === null
          ? x.target === b[i].target
          : shallow(x.target, b[i].target)) &&
        (x.behind ?? []).length === (b[i].behind ?? []).length &&
        (x.behind ?? []).every((held, j) => shallow(held, b[i].behind?.[j])),
    )
  );
}

export function createStores(env: AppEnv = browserEnv()): Stores {
  const app = createAppStore(env);
  const forms = createFormsStore();
  const recordExpansion = createExpansionMemory(env);
  const menus = createMenusStore();
  const commands = createCommandsStore(app, forms, menus);
  const update = createUpdateStore(app, forms);

  // Live updates (`specs/2026-11-live-updates`): another device's change to
  // a live topic is refetched and merged in, in whichever store holds it. The
  // stream opens before the boot loads go out, and they wait for its first
  // word, so no change can land between a list being read and the stream
  // starting. Without a stream (a test, the harness), they go at once.
  const writes = new WriteTracker();
  const live: LiveUpdates | null = env.openChangeStream
    ? createLiveUpdates({
        openStream: env.openChangeStream,
        clientId: CLIENT_ID,
        writes,
        refetch: (topic, superseded) =>
          topic === "keybindings"
            ? commands.actions.refreshKeymap(superseded)
            : app.actions.refreshLive(topic, superseded),
        log: (text) => app.actions.log("network", text),
      })
    : null;
  if (live && document.visibilityState === "visible") live.show();

  // Whether to show the app or the onboarding page: at once, without waiting
  // for the change stream, since nothing shows until it's answered.
  void app.actions.loadCollection();

  const boot = () => {
    void app.actions.loadSources();
    void app.actions.loadPresets();
    void app.actions.loadSchema();
    void app.actions.loadSettings();
    void app.actions.loadFieldMetadata();
    void app.actions.loadTableSettings();
    void app.actions.loadComputedColumns();
    void app.actions.loadCustomComparisons();
    void app.actions.loadContextualQueries();
    void app.actions.loadTrackRegions();
    void commands.actions.loadKeymap();
  };
  // Boot loads, once the app shows: not under the onboarding page, where they
  // would wait out the first scan, which holds the database's lock, and keep
  // the page's progress polls waiting behind them in the browser's queue of
  // requests to the server (`stores/app/onboarding.ts`).
  let streamReady = !live;
  let booted = false;
  const bootWhenShown = () => {
    if (booted || !streamReady || app.store.getState().onboarding !== "none")
      return;
    booted = true;
    boot();
  };
  const unsubscribeBoot = app.store.subscribe(
    (s) => s.onboarding,
    bootWhenShown,
  );
  if (live)
    void live.ready.then(() => {
      streamReady = true;
      bootWhenShown();
    });

  // Cross-store wiring (state→state rules): it enforces state consistency and
  // has nothing to do with rendering, so no component owns it.

  // A record-editor form lives as long as its tab's editor is open on it, and
  // unsaved changes as long as the tab they were made in — never as long as
  // any one component showing them happens to be mounted.
  const unsubscribeRetain = app.store.subscribe(
    selectFormRetention,
    (tabs) => {
      forms.actions.retain(tabs);
    },
    { equalityFn: sameRetention, fireImmediately: true },
  );

  // What a field's embedded records show is customized once, for every form on
  // the table, so each form is told when it changes, whichever one was edited.
  //
  // A change from another device reshapes the forms the same way, but leaves
  // what's in them (the records, the rows) for the user to refresh: each form
  // only marks what it would have re-read (`isApplyingRemote`).
  const unsubscribeEmbeds = app.store.subscribe(
    selectEffectiveFieldMetadata,
    (next, previous) => {
      const changes = embedChanges(previous, next);
      if (changes.length === 0) return;
      const remote = app.isApplyingRemote();
      for (const entry of forms.store.getState().entries) {
        entry.model.refreshEmbeds(changes, { remote });
      }
    },
  );

  // A contextual query shows on every record of its table, so every form is told
  // when one is added, renamed, edited or removed.
  const unsubscribeContextualQueries = app.store.subscribe(
    selectEffectiveContextualQueries,
    () => {
      const remote = app.isApplyingRemote();
      for (const entry of forms.store.getState().entries) {
        entry.model.syncContextualQueries({ remote });
      }
    },
  );

  // A computed column shows on every record of its table too, and what it
  // computes can change under any of them.
  const unsubscribeComputedColumns = app.store.subscribe(
    (s) => s.computedColumns.data,
    () => {
      const remote = app.isApplyingRemote();
      for (const entry of forms.store.getState().entries) {
        entry.model.syncComputedColumns({ remote });
      }
    },
  );

  // A form's fields are its table's columns, and what links to it: when the
  // database's structure changes (`runDdl`, or another device's), every form
  // is told, and starts over on the new one unless it holds unsaved work.
  const unsubscribeSchema = app.store.subscribe(
    (s) => s.schema.json,
    (json) => {
      if (json === undefined) return;
      const remote = app.isApplyingRemote();
      const { allTables } = app.store.getState().schema;
      for (const entry of forms.store.getState().entries) {
        entry.model.syncSchema(allTables, json, { remote });
      }
    },
  );

  // A "Find cover art" search that gave albums covers wrote them from outside
  // every form, so the forms showing albums read them again — each that holds
  // no unsaved changes.
  const unsubscribeCoverWrites = app.store.subscribe(
    (s) => s.coverWrites,
    () => {
      const tables = new Set(["album"]);
      for (const entry of forms.store.getState().entries) {
        entry.model.refreshTables(tables);
      }
    },
  );

  // "Dynamic updates": keep every open record editor pointed at its tab's
  // current selection. `resyncRecordEditors` reads the editor targets
  // through `get()` rather than taking them as a subscription input, so the
  // writes it makes here can't feed back into this same subscription. The
  // input is every page's selection and lineage side by side, not `pages`
  // itself: the editor target lives in the same page object, so watching the
  // object would re-fire on the resync's own write.
  const unsubscribeResync = app.store.subscribe(
    (s) =>
      Object.values(s.pages).flatMap((p) => [p.selection?.rows, p.lineage]),
    () => {
      app.actions.resyncRecordEditors();
    },
    { equalityFn: shallow },
  );

  // Every failed RPC call, whichever action made it, lands in the error bar.
  const unsubscribeRpcFailures = onRpcFailure(({ method, error }) => {
    app.actions.reportRpcFailure(method, error);
  });

  // A saved query's edits are written once the app has gone quiet — and every
  // request the app sends, whichever action sent it, is the app not being
  // quiet.
  // And every write this device sends holds back the live updates of what it
  // writes to until it has landed (`WriteTracker`).
  const unsubscribeRequests = onRequest(({ endpoint, settled }) => {
    app.actions.noteRequest(settled);
    writes.track(endpoint, settled);
  });

  // A page being hidden may never be shown again (a closed browser tab, a
  // mobile OS reclaiming a backgrounded PWA), so whatever saves are waiting go
  // out now rather than when the app would have gone quiet.
  //
  // The change stream is held only while the page is on screen: a phone
  // playing music in the background holds no connection, and catches up on
  // what it missed when it comes back.
  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      app.actions.flushSaves();
      live?.hide();
    } else {
      live?.show();
    }
  };
  const onOnlineAgain = () => live?.reconnect();
  window.addEventListener("online", onOnlineAgain);
  document.addEventListener("visibilitychange", onVisibilityChange);

  // What the page and the network did, for the log: the background is where
  // the trouble the log is for happens, and a page that's hidden, frozen or
  // unloading may not run again for a while — so the log is saved then too.
  const log = app.actions.log;
  const onPageVisibility = () => {
    if (document.visibilityState === "hidden") {
      log("page", "The app went into the background, or the screen turned off");
      app.actions.flushLog();
    } else {
      log("page", "The app is on screen again");
    }
  };
  const onFreeze = () => {
    log("page", "The browser froze the app: nothing runs until it resumes");
    app.actions.flushLog();
  };
  const onResume = () => log("page", "The browser resumed the app");
  const onPageHide = (e: PageTransitionEvent) => {
    log(
      "page",
      e.persisted
        ? "The page is being put aside, to be restored if the user comes back"
        : "The page is unloading",
    );
    app.actions.flushLog();
  };
  const onPageShow = (e: PageTransitionEvent) => {
    if (e.persisted) log("page", "The page was restored as it was left");
  };
  const onOnline = () => log("network", "The device is back online");
  const onOffline = () => log("network", "The device went offline");
  const onError = (e: ErrorEvent) => {
    log("app", `Error: ${e.message}`, [
      ...(e.filename ? [`In ${e.filename}:${e.lineno}:${e.colno}`] : []),
      ...stackLines(e.error),
    ]);
  };
  const onRejection = (e: PromiseRejectionEvent) => {
    log("app", `Error left unhandled: ${describeError(e.reason)}`, [
      ...stackLines(e.reason),
    ]);
  };
  document.addEventListener("visibilitychange", onPageVisibility);
  document.addEventListener("freeze", onFreeze);
  document.addEventListener("resume", onResume);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onPageShow);
  window.addEventListener("online", onOnline);
  window.addEventListener("offline", onOffline);
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);

  // The global shortcut pass. Capture phase, so a chord is claimed before a
  // focused widget acts on it.
  const onKeyDown = (e: KeyboardEvent) => commands.actions.handleKeyDown(e);
  document.addEventListener("keydown", onKeyDown, true);
  const onKeyUp = (e: KeyboardEvent) => commands.actions.handleKeyUp(e);
  document.addEventListener("keyup", onKeyUp, true);
  // Leaving the window mid-switch (Alt+Tab away) never sees the key come up.
  const onWindowBlur = () => app.actions.cancelTabSwitcher();
  window.addEventListener("blur", onWindowBlur);

  function dispose() {
    unsubscribeBoot();
    unsubscribeRetain();
    unsubscribeEmbeds();
    unsubscribeContextualQueries();
    unsubscribeComputedColumns();
    unsubscribeCoverWrites();
    unsubscribeSchema();
    unsubscribeResync();
    unsubscribeRpcFailures();
    unsubscribeRequests();
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("online", onOnlineAgain);
    live?.dispose();
    document.removeEventListener("visibilitychange", onPageVisibility);
    document.removeEventListener("freeze", onFreeze);
    document.removeEventListener("resume", onResume);
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("pageshow", onPageShow);
    window.removeEventListener("online", onOnline);
    window.removeEventListener("offline", onOffline);
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("blur", onWindowBlur);
    app.dispose();
  }

  return {
    app,
    forms,
    recordExpansion,
    menus,
    commands,
    update,
    env,
    dispose,
  };
}
