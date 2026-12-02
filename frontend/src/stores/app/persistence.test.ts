import { describe, expect, it } from "vitest";
import { emptyDefinition } from "../../query/definition";
import { createAppStore } from "./index";
import { LOG_TAB_ID, SHORTCUTS_TAB_ID, STRUCTURE_TAB_ID } from "./state";
import { fakeEnv } from "./testEnv";

describe("open tabs", () => {
  it("come back after a reload, unsaved edits and never-saved tabs included", () => {
    const env = fakeEnv();
    const before = createAppStore(env);
    before.actions.openTab({ id: "q1", name: "Lemonade", definition: "{}" });
    const live = emptyDefinition();
    live.filter.custom = "year:1999";
    before.actions.setTabDefinitions("q1", emptyDefinition(), live);
    before.actions.duplicateQuery("q1");
    before.actions.openShortcutsTab();
    before.actions.openStructureTab();
    before.actions.openLogTab();
    before.actions.selectTab("q1");
    before.dispose();

    // A fresh store over the same storage stands in for the reloaded page.
    const after = createAppStore(env);
    const s = after.store.getState();
    expect(s.tabs.map((t) => t.kind)).toEqual([
      "query",
      "query",
      "shortcuts",
      "structure",
      "log",
    ]);
    expect(s.activeTabId).toBe("q1");
    const [restored, duplicate, shortcuts, structure, log] = s.tabs;
    expect(restored).toMatchObject({
      id: "q1",
      name: "Lemonade",
      persisted: true,
    });
    expect(restored.kind === "query" && restored.live.filter.custom).toBe(
      "year:1999",
    );
    expect(duplicate).toMatchObject({
      kind: "query",
      name: "",
      persisted: false,
    });
    expect(shortcuts.id).toBe(SHORTCUTS_TAB_ID);
    expect(structure).toEqual({
      kind: "structure",
      id: STRUCTURE_TAB_ID,
      name: "Data structure",
    });
    expect(log).toEqual({ kind: "log", id: LOG_TAB_ID, name: "Logging" });
    after.dispose();
  });

  it("keep a new query untouched across a reload, until it's touched", () => {
    const env = fakeEnv();
    const before = createAppStore(env);
    before.actions.newQueryTab();
    const id = before.store.getState().activeTabId!;
    before.dispose();

    const after = createAppStore(env);
    expect(after.store.getState().tabs[0]).toMatchObject({
      id,
      pristine: true,
    });
    after.actions.runQuery(id);
    after.dispose();

    const again = createAppStore(env);
    expect(again.store.getState().tabs[0]).not.toHaveProperty("pristine");
    again.dispose();
  });

  it("bring a playlist tab back as one, edits included", () => {
    const env = fakeEnv();
    const before = createAppStore(env);
    before.actions.openTab({
      id: "s1",
      name: "Road trip",
      definition: "{}",
      kind: "playlist",
      playlistId: "p1",
    });
    before.actions.setFilterCustom("s1", "jazz");
    before.dispose();

    const after = createAppStore(env);
    const [restored] = after.store.getState().tabs;
    expect(restored).toMatchObject({
      kind: "playlist",
      id: "s1",
      playlistId: "p1",
      name: "Road trip",
      saveFailed: false,
    });
    expect(restored.kind === "playlist" && restored.live.filter.custom).toBe(
      "jazz",
    );
    expect(restored.kind === "playlist" && restored.saved.sort).toEqual({
      builtin: { preset: "playlist_order" },
    });
    after.dispose();
  });

  it("leave nothing behind once the last one closes", () => {
    const env = fakeEnv();
    const bundle = createAppStore(env);
    bundle.actions.openTab({ id: "q1", name: "Lemonade", definition: "{}" });
    expect(env.storage.getItem("openTabs")).not.toBeNull();
    bundle.actions.closeTab("q1");
    expect(env.storage.getItem("openTabs")).toBeNull();
    bundle.dispose();
  });

  it("restore nothing from a record that can't be trusted", () => {
    for (const raw of [
      "not json",
      JSON.stringify({ version: 99, activeTabId: null, tabs: [] }),
      JSON.stringify({
        version: 1,
        activeTabId: "q1",
        tabs: [{ kind: "query" }],
      }),
    ]) {
      const env = fakeEnv();
      env.storage.setItem("openTabs", raw);
      const bundle = createAppStore(env);
      expect(bundle.store.getState().tabs).toEqual([]);
      expect(bundle.store.getState().activeTabId).toBeNull();
      bundle.dispose();
    }
  });

  it("bring the Query presets and Querydown Prelude tabs back as Data structure", () => {
    for (const activeTabId of [
      "settings:query-presets",
      "settings:querydown-prelude",
    ]) {
      const env = fakeEnv();
      env.storage.setItem(
        "openTabs",
        JSON.stringify({
          version: 1,
          activeTabId,
          tabs: [
            { kind: "shortcuts" },
            { kind: "presets" },
            { kind: "prelude" },
          ],
        }),
      );
      const bundle = createAppStore(env);
      const s = bundle.store.getState();
      // One tab for the two, where the first of them was, and active as
      // whichever of them was.
      expect(s.tabs.map((t) => t.kind)).toEqual(["shortcuts", "structure"]);
      expect(s.activeTabId).toBe(STRUCTURE_TAB_ID);
      bundle.dispose();
    }
  });

  it("fall back to the first tab when the active one wasn't restored", () => {
    const env = fakeEnv();
    env.storage.setItem(
      "openTabs",
      JSON.stringify({
        version: 1,
        activeTabId: "gone",
        tabs: [{ kind: "shortcuts" }],
      }),
    );
    const bundle = createAppStore(env);
    expect(bundle.store.getState().activeTabId).toBe(SHORTCUTS_TAB_ID);
    bundle.dispose();
  });
});

describe("the Data structure tree", () => {
  it("opens as it does by default when what's stored can't be read", () => {
    for (const raw of ["not json", JSON.stringify({ tables: true }), "null"]) {
      const env = fakeEnv();
      env.storage.setItem("structureExpanded", raw);
      const bundle = createAppStore(env);
      expect(bundle.store.getState().structure.expanded).toEqual({
        tables: true,
      });
      bundle.dispose();
    }
  });
});

describe("audio streaming quality", () => {
  it("defaults to lower bandwidth, and remembers higher quality", () => {
    const env = fakeEnv();
    const first = createAppStore(env);
    expect(first.store.getState().audioQuality).toBe("lower");
    first.actions.setAudioQuality("higher");
    first.dispose();

    const second = createAppStore(env);
    expect(second.store.getState().audioQuality).toBe("higher");
    second.actions.setAudioQuality("lower");
    second.dispose();

    expect(createAppStore(env).store.getState().audioQuality).toBe("lower");
  });
});
