import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  presetAdd,
  presetBuiltInDefaultList,
  presetList,
  presetBuiltInDefaultSet,
  presetUpdate,
  type Preset,
} from "api-client";
import {
  createAppStore,
  selectBuiltInPresetsFor,
  selectPreset,
  selectPresetIsNew,
  selectPresetsFor,
  type AppStoreBundle,
} from "./index";
import { fakeEnv } from "./testEnv";
import { FIXTURE_SCHEMA_JSON } from "../../dev/recordFixture";
import { definitionForBase } from "../../query/definition";

// The app's built-in presets in the store (specs/2026-12-built-in-defaults
// §4.4): listed beside the user's, read-only, made the default or not by the
// user, and customized through "Edit a copy".

vi.mock("api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("api-client")>();
  return {
    ...actual,
    presetList: vi.fn(() => Promise.resolve([])),
    presetBuiltInDefaultList: vi.fn(() => Promise.resolve([])),
    presetBuiltInDefaultSet: vi.fn(() => Promise.resolve(null)),
    presetAdd: vi.fn(() => Promise.resolve(null)),
    presetUpdate: vi.fn(() => Promise.resolve(null)),
    sourceUpdateDefinition: vi.fn(() => Promise.resolve(null)),
  };
});
vi.mock("../../api/query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/query")>();
  return {
    ...actual,
    runSql: vi.fn(() => new Promise(() => {})),
    runSqlScalar: vi.fn(() => new Promise(() => {})),
  };
});

const ARTIST_YEAR = "builtin:album/sort/artist-year";
const YEAR = "builtin:album/sort/year";
const ALBUM_DISPLAY = "builtin:album/display/basic";
const ADDED = "builtin:album/filter/added-recently";
const TAB = "albums";

function own(over: Partial<Preset> & { id: string }): Preset {
  return {
    name: over.id,
    baseTable: "album",
    section: "sort",
    definition: "\\\\title",
    filterStrategy: "querydown",
    isDefault: false,
    createdAt: 0,
    modifiedAt: 0,
    ...over,
  };
}

let bundle: AppStoreBundle;
const state = () => bundle.store.getState();
const live = () => {
  const t = state().tabs.find((x) => x.id === TAB);
  if (t?.kind !== "query") throw new Error("no query tab");
  return t.live;
};

/** Loads `presets` as the user's, with `choices` about the built-ins, and
 * opens the seeded "Albums" query: the built-in sort, display and a filter. */
async function load(
  presets: Preset[] = [],
  choices: { id: string; isDefault: boolean }[] = [],
) {
  vi.mocked(presetList).mockResolvedValueOnce(presets);
  vi.mocked(presetBuiltInDefaultList).mockResolvedValueOnce(choices);
  await bundle.actions.loadPresets();
  bundle.actions.openTab({
    id: TAB,
    name: "Albums",
    definition: JSON.stringify({
      base: "album",
      filter: { custom: "", presets: [ADDED] },
      sort: { preset: ARTIST_YEAR },
      display: { preset: ALBUM_DISPLAY },
    }),
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  for (const write of [presetBuiltInDefaultSet, presetAdd, presetUpdate]) {
    vi.mocked(write).mockClear();
  }
  bundle = createAppStore(fakeEnv());
  bundle.actions.setSchemaJson(FIXTURE_SCHEMA_JSON);
});
afterEach(() => {
  bundle.dispose();
  vi.useRealTimers();
});

describe("the built-in presets", () => {
  it("are listed apart from the user's, and give a new query its defaults", async () => {
    await load([own({ id: "mine" })]);
    expect(
      selectBuiltInPresetsFor(state(), TAB, "sort").map((p) => p.id),
    ).toEqual([ARTIST_YEAR, YEAR]);
    expect(selectPresetsFor(state(), TAB, "sort").map((p) => p.id)).toEqual([
      "mine",
    ]);
    const def = definitionForBase("album", state().presets);
    expect(def.sort).toEqual({ preset: ARTIST_YEAR });
    expect(def.display).toEqual({ preset: ALBUM_DISPLAY });
  });

  it("can't be edited or deleted", async () => {
    await load();
    bundle.actions.patchPreset(ARTIST_YEAR, { definition: "x", name: "y" });
    bundle.actions.requestPresetDelete(ARTIST_YEAR);
    expect(selectPreset(state(), ARTIST_YEAR)).toMatchObject({
      name: "artist, year",
      definition: "\\\\main_artists \\\\year \\d \\\\title \\\\id",
    });
    expect(state().pendingPresetDelete).toBeNull();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(presetUpdate).not.toHaveBeenCalled();
  });

  it("lose to the user's own default", async () => {
    await load([own({ id: "mine", isDefault: true })]);
    expect(selectPreset(state(), ARTIST_YEAR)?.isDefault).toBe(false);
    expect(definitionForBase("album", state().presets).sort).toEqual({
      preset: "mine",
    });
  });
});

describe("making a built-in preset the default", () => {
  it("records the choice, and displaces the default before it", async () => {
    await load();
    bundle.actions.patchPreset(YEAR, { isDefault: true });
    expect(selectPreset(state(), YEAR)?.isDefault).toBe(true);
    expect(selectPreset(state(), ARTIST_YEAR)?.isDefault).toBe(false);
    expect(presetBuiltInDefaultSet).toHaveBeenCalledWith({
      defaults: [
        { id: YEAR, isDefault: true },
        { id: ARTIST_YEAR, isDefault: false },
      ],
    });
  });

  it("writes the user's preset it displaces", async () => {
    await load([own({ id: "mine", isDefault: true })]);
    bundle.actions.patchPreset(YEAR, { isDefault: true });
    expect(selectPreset(state(), "mine")?.isDefault).toBe(false);
    expect(selectPreset(state(), YEAR)?.isDefault).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(presetUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ id: "mine", isDefault: false }),
    );
  });

  it("is undone by the user's preset becoming the default", async () => {
    await load([own({ id: "mine" })]);
    bundle.actions.patchPreset("mine", { isDefault: true });
    expect(selectPreset(state(), ARTIST_YEAR)?.isDefault).toBe(false);
    expect(presetBuiltInDefaultSet).toHaveBeenCalledWith({
      defaults: [{ id: ARTIST_YEAR, isDefault: false }],
    });
    // And stays undone once the user's isn't the default any more.
    bundle.actions.patchPreset("mine", { isDefault: false });
    expect(selectPreset(state(), ARTIST_YEAR)?.isDefault).toBe(false);
  });
});

describe("editing a copy of a built-in preset", () => {
  it("swaps an unsaved copy into the section, open, and taking the caret", async () => {
    await load();
    bundle.actions.editPresetCopy(ARTIST_YEAR, TAB);
    const sort = live().sort;
    if (!("preset" in sort)) throw new Error("no preset");
    const copy = selectPreset(state(), sort.preset);
    expect(copy).toMatchObject({
      name: "artist, year copy",
      baseTable: "album",
      section: "sort",
      definition: "\\\\main_artists \\\\year \\d \\\\title \\\\id",
      isDefault: true,
    });
    expect(selectPresetIsNew(state(), sort.preset)).toBe(true);
    expect(state().pages[TAB]?.expandedPresets).toEqual([sort.preset]);
    expect(state().presetDefinitionFocus).toBe(sort.preset);
    // The built-in is still there to pick.
    expect(
      selectBuiltInPresetsFor(state(), TAB, "sort").map((p) => p.id),
    ).toContain(ARTIST_YEAR);
  });

  it("takes over the default once saved", async () => {
    await load();
    bundle.actions.editPresetCopy(ARTIST_YEAR, TAB);
    const sort = live().sort;
    if (!("preset" in sort)) throw new Error("no preset");
    bundle.actions.savePreset(sort.preset);
    await vi.advanceTimersByTimeAsync(0);
    expect(presetAdd).toHaveBeenCalledWith(
      expect.objectContaining({ id: sort.preset, isDefault: true }),
    );
    expect(presetBuiltInDefaultSet).toHaveBeenCalledWith({
      defaults: [{ id: ARTIST_YEAR, isDefault: false }],
    });
    expect(selectPreset(state(), ARTIST_YEAR)?.isDefault).toBe(false);
    expect(definitionForBase("album", state().presets).sort).toEqual({
      preset: sort.preset,
    });
  });

  it("of a filter swaps the copy in where the built-in was", async () => {
    await load();
    bundle.store.setState((s) => {
      const t = s.tabs.find((x) => x.id === TAB);
      if (t?.kind === "query") t.live.filter.presets = [ADDED, "other"];
    });
    bundle.actions.editPresetCopy(ADDED, TAB);
    const [copy, other] = live().filter.presets;
    expect(other).toBe("other");
    expect(selectPreset(state(), copy)).toMatchObject({
      name: "Added recently copy",
      section: "filter",
      isDefault: false,
    });
  });

  it("from the Data structure page starts it there", async () => {
    await load();
    bundle.actions.editPresetCopy(ALBUM_DISPLAY);
    const [draft] = state().structure.drafts;
    expect(selectPreset(state(), draft)).toMatchObject({
      name: "Basic copy",
      section: "display",
      isDefault: true,
    });
    expect(state().presetDefinitionFocus).toBe(draft);
    expect(live().display).toEqual({ preset: ALBUM_DISPLAY });
  });
});
