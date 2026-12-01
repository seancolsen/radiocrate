import type { JSX } from "react";
import { useShallow } from "zustand/shallow";
import { Icons } from "../../icons";
import {
  playlistOrderContent,
  sectionLabel,
  type Section,
} from "../../query/definition";
import {
  selectBuiltInPresetsFor,
  selectPageBase,
  selectPageSections,
  selectPresetsFor,
  selectTab,
} from "../../stores/app";
import { useApp, useAppActions } from "../../stores/react";
import {
  MenuHeading,
  MenuItem,
  MenuSeparator,
  MenuToggleItem,
} from "../ui/Menu";

/** The body of a section's ⋮ options menu — the shared flat list. The filter
 * section combines presets, so its rows are checkboxes (toggle membership);
 * sort/display pick exactly one thing, so theirs are radios (exclusive).
 * Rendered inside the `SplitButton`'s `Menu`.
 *
 * Layout: on a playlist's sort only, "Playlist order" (no sorting conditions,
 * the default) first; then the always-present "Custom …" entry, then
 * the built-in presets under a BUILT-IN heading (Shuffle first, on a track
 * sort, then the app's presets for the table and section), then the user
 * presets, with "Add new" (a preset in force in the section,
 * before it's ever saved) and "Manage presets" (the Data structure page,
 * opened at this table's presets for the section) at their end. */
export default function SectionOptionsMenu(props: {
  tabId: string;
  section: Section;
}): JSX.Element {
  const live = useApp((s) => selectPageSections(s, props.tabId));
  const base = useApp((s) => selectPageBase(s, props.tabId));
  const playlist = useApp(
    (s) => selectTab(s, props.tabId)?.kind === "playlist",
  );
  const presets = useApp(
    useShallow((s) => selectPresetsFor(s, props.tabId, props.section)),
  );
  const builtIns = useApp(
    useShallow((s) => selectBuiltInPresetsFor(s, props.tabId, props.section)),
  );
  const {
    setSectionContent,
    toggleFilterPreset,
    reshuffle,
    addNewPreset,
    openStructureTab,
  } = useAppActions();

  const kind = props.section === "filter" ? "checkbox" : "radio";
  const customLabel = `Custom ${sectionLabel(props.section).toLowerCase()}`;
  const showShuffle =
    props.section === "sort" && base.toLowerCase() === "track";

  // Filter: "Custom filter" is always checked and disabled (it can't be removed).
  // Sort/display: the custom radio is selected when the section holds custom text.
  const customChecked =
    props.section === "filter"
      ? true
      : live != null && "custom" in live[props.section];
  const builtinChecked = (preset: "shuffle" | "playlist_order") =>
    live != null &&
    "builtin" in live.sort &&
    live.sort.builtin.preset === preset;
  const shuffleChecked = builtinChecked("shuffle");
  const showPlaylistOrder = playlist && props.section === "sort";
  const playlistOrderChecked = builtinChecked("playlist_order");
  const presetChecked = (id: string): boolean => {
    if (props.section === "filter")
      return live?.filter.presets.includes(id) ?? false;
    const content = live?.[props.section];
    return content != null && "preset" in content && content.preset === id;
  };

  const chooseCustom = () => {
    if (props.section === "filter") return; // disabled — no-op
    const content = live?.[props.section];
    if (!content || "custom" in content) return; // already custom
    setSectionContent(props.tabId, props.section, { custom: "" });
  };
  const choosePreset = (id: string) => {
    if (props.section === "filter") {
      toggleFilterPreset(props.tabId, id);
    } else if (!presetChecked(id)) {
      setSectionContent(props.tabId, props.section, { preset: id });
    }
  };

  return (
    <>
      {showPlaylistOrder && (
        <MenuToggleItem
          kind="radio"
          icon={Icons.Playlist}
          label="Playlist order"
          checked={playlistOrderChecked}
          onClick={() => {
            if (!playlistOrderChecked) {
              setSectionContent(props.tabId, "sort", playlistOrderContent());
            }
          }}
        />
      )}
      <MenuToggleItem
        kind={kind}
        icon={Icons.Custom}
        label={customLabel}
        checked={customChecked}
        disabled={props.section === "filter"}
        onClick={chooseCustom}
      />
      {(showShuffle || builtIns.length > 0) && (
        <>
          <MenuSeparator />
          <MenuHeading text="BUILT IN PRESETS" />
        </>
      )}
      {showShuffle && (
        <MenuToggleItem
          kind="radio"
          icon={Icons.Shuffle}
          label="Shuffle"
          checked={shuffleChecked}
          onClick={() => {
            if (!shuffleChecked) reshuffle(props.tabId, "sort");
          }}
        />
      )}
      {builtIns.map((preset) => (
        <MenuToggleItem
          key={preset.id}
          kind={kind}
          label={preset.name}
          checked={presetChecked(preset.id)}
          onClick={() => choosePreset(preset.id)}
        />
      ))}
      <MenuSeparator />
      <MenuHeading text="USER DEFINED PRESETS" />
      {presets.map((preset) => (
        <MenuToggleItem
          key={preset.id}
          kind={kind}
          label={preset.name.trim() === "" ? "Unnamed preset" : preset.name}
          checked={presetChecked(preset.id)}
          onClick={() => choosePreset(preset.id)}
        />
      ))}
      <MenuItem
        icon={Icons.Add}
        label="Add new"
        disabled={base === ""}
        onClick={() => addNewPreset(props.tabId, props.section)}
      />
      <MenuItem
        icon={Icons.Presets}
        label="Manage presets"
        onClick={() =>
          openStructureTab(
            base === "" ? undefined : { table: base, section: props.section },
          )
        }
      />
    </>
  );
}
