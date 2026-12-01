import type { JSX } from "react";
import { Icons } from "../../icons";
import { isBuiltInPresetId } from "../../query/builtIns/presets";
import type { Section } from "../../query/definition";
import {
  selectPreset,
  selectPresetExpanded,
  selectPresetHasDiagnostic,
} from "../../stores/app";
import { useApp, useAppActions } from "../../stores/react";
import IconButton from "../ui/IconButton";
import PresetRow, { PresetRowView } from "./PresetRow";

/** A preset in a query's builder: what the Data structure page shows, opening
 * independently of the page's other presets, with what a query can do about
 * one of its presets — remove it (beside the name while it's closed, in the
 * heading's top right corner while it's open), and fold it into the custom
 * Querydown from within its open editor. A built-in preset adds "Edit a
 * copy", how the user customizes one. A reference to a preset that's been deleted
 * still gets a row, since removing it is how the query gets over it. */
export default function QueryPresetRow(props: {
  tabId: string;
  section: Section;
  id: string;
}): JSX.Element {
  const { tabId, section, id } = props;
  const missing = useApp((s) => selectPreset(s, id) === undefined);
  const expanded = useApp((s) => selectPresetExpanded(s, tabId, id));
  const problem = useApp((s) => selectPresetHasDiagnostic(s, tabId, id));
  const { toggleExpandPreset, inlinePreset, removePreset, editPresetCopy } =
    useAppActions();
  const builtIn = isBuiltInPresetId(id);

  const remove = (
    <IconButton
      icon={Icons.Close}
      size="sm"
      nested
      label="Remove preset"
      onClick={() => removePreset(tabId, section, id)}
    />
  );

  // A built-in can't be edited, but a copy of it can: where Shuffle offers
  // Reshuffle, a built-in offers that.
  const editCopy = builtIn && (
    <button
      type="button"
      className="text-ink border-edge hover:bg-hover mx-0.5 flex h-5 items-center gap-1 rounded border px-1.5 text-xs whitespace-nowrap"
      onClick={() => editPresetCopy(id, tabId)}
    >
      <Icons.Edit className="text-ink-weak size-3.5" />
      Edit a copy
    </button>
  );

  if (missing) {
    return (
      <PresetRowView
        name="(missing preset)"
        expanded={false}
        problem={problem}
        onToggle={() => {}}
        actions={remove}
      />
    );
  }

  return (
    <PresetRow
      id={id}
      expanded={expanded}
      problem={problem}
      onToggle={() => toggleExpandPreset(tabId, id)}
      strategyToggle
      actions={
        builtIn ? (
          <>
            {editCopy}
            {!expanded && remove}
          </>
        ) : (
          !expanded && remove
        )
      }
      openActions={remove}
      editorActions={
        <button
          type="button"
          className="control text-ink border-edge hover:bg-hover flex items-center gap-1.5 rounded-md border text-xs"
          onClick={() => inlinePreset(tabId, section, id)}
        >
          <Icons.Merge className="text-ink-weak size-4" />
          Inline into custom
        </button>
      }
    />
  );
}
