import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type JSX,
  type ReactNode,
} from "react";
import { Icons } from "../../icons";
import { checkFragment } from "../../query/compile";
import { isBuiltInPresetId } from "../../query/builtIns/presets";
import { asSection, presetQuerydown } from "../../query/definition";
import { filterPlaceholder } from "../../query/filterStrategy";
import { sectionGrammar } from "../../editor/querydownEditor";
import {
  selectPreset,
  selectPresetIsNew,
  selectPresetUnsaved,
  selectPrelude,
} from "../../stores/app";
import { useApp, useAppActions } from "../../stores/react";
import IconButton from "../ui/IconButton";
import { Checkbox } from "../ui/Checkbox";
import QuerydownEditor from "./QuerydownEditor";
import InputActionsMenu from "./InputActionsMenu";
import FilterStrategyToggle from "./FilterStrategyToggle";
import DiagnosticMessage, { diagnosticPlace } from "./DiagnosticMessage";
import { useCheckContext, useSettledDiagnostic } from "./useDiagnostics";

/** Inline detail editor for an open preset — in a query's builder, or on the
 * Data structure page: its editable name and definition, and the "Apply by
 * default" checkbox with the caller's `actions` beside it. When the panel is too narrow
 * to hold them all in a row, the checkbox and actions wrap together under the
 * name.
 *
 * Every change is in force at once and saved by itself (see `patchPreset`),
 * and leaving the editor sends what's waiting without waiting for the app to go
 * quiet. A hidden tab's effects are cleaned up too, so that counts as leaving.
 * Save and Revert only show when that isn't working out: for a preset that's
 * never been saved (revert discards it), or after a failed write or with a
 * blank name.
 *
 * The definition is checked as it's typed, compiled as the preset's section of a
 * query on its table, and a problem with it shows under it. A filter preset's
 * definition may be basic text, which is checked as the Querydown it stands
 * for; `strategyToggle` (a query's builder, not the Data structure page) puts
 * the switch between the two beside it. A new preset focuses its name on
 * mount, or its definition when it's a copy just made of a built-in.
 *
 * A built-in preset can't be edited: its editor has no name to change and
 * shows its definition read-only, and only "Apply by default" is the user's. */
export default function PresetEditor(props: {
  presetId: string;
  actions?: ReactNode;
  strategyToggle?: boolean;
}): JSX.Element {
  const { presetId } = props;
  const preset = useApp((s) => selectPreset(s, presetId));
  const isNew = useApp((s) => selectPresetIsNew(s, presetId));
  const unsaved = useApp((s) => selectPresetUnsaved(s, presetId));
  const builtIn = isBuiltInPresetId(presetId);
  const focusDefinition = useApp((s) => s.presetDefinitionFocus === presetId);
  const {
    patchPreset,
    setPresetFilterStrategy,
    savePreset,
    revertPreset,
    flushPresetSave,
    clearPresetDefinitionFocus,
  } = useAppActions();

  useEffect(() => () => flushPresetSave(presetId), [presetId, flushPresetSave]);

  const definitionRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!focusDefinition) return;
    definitionRef.current?.focus();
    clearPresetDefinitionFocus();
  }, [focusDefinition, clearPresetDefinitionFocus]);

  const baseTable = preset?.baseTable ?? "";
  const section = asSection(preset?.section ?? "filter");
  const definition = preset?.definition;
  const name = preset?.name ?? "";
  const strategy =
    section === "filter" ? (preset?.filterStrategy ?? "querydown") : null;
  // Basic text isn't Querydown: no ⋮ linking to its docs.
  const plain = strategy === "basic_text";
  // What the compiler is given: a basic-text definition as its Querydown.
  const querydown = preset && presetQuerydown(preset);

  const check = useCheckContext();
  const schemaJson = check?.schemaJson;
  const prelude = useApp(selectPrelude);
  const latest = useMemo(
    () =>
      schemaJson === undefined || querydown === undefined || baseTable === ""
        ? null
        : checkFragment(schemaJson, prelude, baseTable, section, querydown, {
            kind: "preset",
            id: presetId,
            section,
          }),
    [schemaJson, prelude, baseTable, section, querydown, presetId],
  );
  const problem = useSettledDiagnostic(latest);

  const applyByDefault = (
    <Checkbox
      small
      label="Apply by default"
      checked={preset?.isDefault ?? false}
      onChange={(checked) => patchPreset(presetId, { isDefault: checked })}
    />
  );

  return (
    <div className="flex flex-col gap-1.5 px-1.5 pt-0.5 pb-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        {!builtIn && (
          <div className="flex items-center gap-2">
            <input
              type="text"
              autoFocus={isNew && !focusDefinition}
              aria-label="Preset name"
              placeholder="Preset name"
              className="control bg-panel border-edge text-ink placeholder:text-ink-weak focus:border-accent w-[180px] rounded-md outline-none"
              value={name}
              onChange={(e) =>
                patchPreset(presetId, { name: e.currentTarget.value })
              }
            />
            {unsaved && (
              <>
                <IconButton
                  icon={Icons.Revert}
                  label={isNew ? "Discard new preset" : "Revert preset changes"}
                  onClick={() => revertPreset(presetId)}
                />
                <IconButton
                  icon={Icons.Save}
                  label={isNew ? "Create preset" : "Save preset"}
                  disabled={name.trim() === ""}
                  onClick={() => savePreset(presetId)}
                />
              </>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          {applyByDefault}
          {props.actions}
        </div>
      </div>
      <div className="flex items-start gap-1">
        {props.strategyToggle && strategy !== null && !builtIn && (
          <FilterStrategyToggle
            nested
            strategy={strategy}
            onChange={(next) => setPresetFilterStrategy(presetId, next)}
          />
        )}
        <div className="relative min-w-0 flex-1">
          <QuerydownEditor
            ref={definitionRef}
            readOnly={builtIn}
            label="Preset definition"
            placeholder={
              props.strategyToggle && strategy !== null
                ? filterPlaceholder(strategy)
                : undefined
            }
            value={definition ?? ""}
            context={{
              grammar: sectionGrammar(section),
              baseTable,
              definitions: prelude.text,
            }}
            plain={plain}
            onChange={(text) => patchPreset(presetId, { definition: text })}
            diagnostic={problem?.origin?.kind === "preset" ? problem : null}
            trailingSpace={!plain}
          />
          {!plain && <InputActionsMenu />}
        </div>
      </div>
      {problem && (
        <DiagnosticMessage
          diagnostic={problem}
          place={diagnosticPlace(problem, name.trim())}
        />
      )}
    </div>
  );
}
