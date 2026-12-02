import { useEffect, useState, type JSX } from "react";
import RecordPicker from "../RecordPicker";
import {
  fieldItemId,
  selectFieldOf,
  type RecordFormModel,
} from "../../stores/recordForm";
import {
  selectPreludeText,
  selectTableQuerydownOverride,
} from "../../stores/app";
import {
  useApp,
  useAppActions,
  useFormState,
  useStores,
} from "../../stores/react";
import { recordPickerSections } from "../../query/embeddedRecord";
import { runDisplayQuery } from "../../query/recordData";
import type { ScalarLinkField } from "../../query/recordForm";

/** The record picker for whichever field has one open, or nothing. Rendered
 * once per form, beside its context menu. Adapts the generic `RecordPicker` to
 * the record editor: resolves the field the open picker belongs to, seeds it
 * with the sorting and display in force for the table it picks from — the
 * user's, or the app's (`builtIns/tables.ts`), or with neither, what the
 * field's embedded record shows, so what's picked already reads as one — and wires its callbacks back into the
 * form model. What the user changes the sorting or display to is the table's
 * from then on, for every picker on it (`setTableQuerydown`), and "Restore
 * default" sets it aside for the app's or the field's again. */
export default function FieldRecordPicker(props: {
  model: RecordFormModel;
  schemaJson: string;
}): JSX.Element | null {
  const { model } = props;
  const open = useFormState(model, (s) => s.picker);
  /** The field the open picker belongs to — only ever a scalar linked record
   * field, which is the only kind that points at a single existing record. */
  const field = useFormState(model, (s) => {
    if (!s.picker) return undefined;
    const found = selectFieldOf(s, s.picker.recordId, s.picker.fieldKey);
    return found?.kind === "scalarLink" ? found : undefined;
  });

  if (!open || !field) return null;
  return (
    // Keyed on the target, so each opening starts from a fresh search rather
    // than from where the last one left off. (The picker is modal, so it always
    // closes — unmounting this — before it can be opened again.)
    <PickerAdapter
      key={`${open.recordId}\n${open.fieldKey}\n${open.distinct ? `=${open.distinct.value}` : ""}`}
      model={model}
      schemaJson={props.schemaJson}
      recordId={open.recordId}
      field={field}
      distinct={open.distinct}
    />
  );
}

function PickerAdapter(props: {
  model: RecordFormModel;
  schemaJson: string;
  recordId: string;
  field: ScalarLinkField;
  /** The distinct value whose records the pick re-points, when the field's
   * records disagree — absent for an ordinary pick, which re-points them all. */
  distinct?: { value: string | null };
}): JSX.Element {
  const { model, schemaJson, recordId, field, distinct } = props;
  // One instance belongs to one field for its whole life (the key above
  // rebuilds it otherwise), so its subject is read once.
  const [itemId] = useState(() => fieldItemId(recordId, field.key));
  const stores = useStores();
  const [sections] = useState(() => {
    const spec = model.fieldSpec(recordId, field);
    const defaults = recordPickerSections(field.table, {
      sort: spec.sort,
      display: spec.display.join(" "),
    });
    const state = stores.app.store.getState();
    const own = (setting: "recordPickerSorting" | "recordPickerDisplay") =>
      selectTableQuerydownOverride(state, field.table, setting);
    return {
      defaults,
      initial: {
        sort: own("recordPickerSorting") ?? defaults.sort,
        display: own("recordPickerDisplay") ?? defaults.display,
      },
    };
  });
  const prelude = useApp(selectPreludeText);
  const { setTableQuerydown, flushTableQuerydown } = useAppActions();
  // Nothing typed waits on the idle queue once the picker has gone.
  useEffect(
    () => () => {
      flushTableQuerydown(field.table, "recordPickerSorting");
      flushTableQuerydown(field.table, "recordPickerDisplay");
    },
    [field.table, flushTableQuerydown],
  );

  /** Puts the user back on the field they came from, once the modal is gone.
   * Deferred a tick, since the field's row only regains its focusable label as
   * this modal unmounts — the store write that closes the picker has already
   * queued React's re-render ahead of this. */
  const restoreFocus = () => queueMicrotask(() => model.focusItem(itemId));

  return (
    <RecordPicker
      table={field.table}
      keyColumn={field.keyColumn}
      initialSort={sections.initial.sort}
      initialDisplay={sections.initial.display}
      defaultSort={sections.defaults.sort}
      defaultDisplay={sections.defaults.display}
      onSortChange={(text) =>
        setTableQuerydown(field.table, "recordPickerSorting", text)
      }
      onDisplayChange={(text) =>
        setTableQuerydown(field.table, "recordPickerDisplay", text)
      }
      runQuery={(query) => runDisplayQuery(query, schemaJson)}
      definitions={prelude}
      onPick={(keyValue, cells, columns) => {
        if (distinct) {
          model.pickDistinctRecord(
            recordId,
            field,
            distinct.value,
            keyValue,
            cells,
            columns,
          );
        } else {
          model.pickRecord(recordId, field, keyValue, cells, columns);
        }
        restoreFocus();
      }}
      onCancel={() => {
        model.closePicker();
        restoreFocus();
      }}
      // A record created for a field points every record the form is on at
      // it (`planSave` references the insert from all of them), so it isn't
      // offered for a pick meant to re-point only some of them.
      onCreate={
        distinct
          ? undefined
          : (seed) => {
              model.closePicker();
              model.addLinkedRecord(recordId, field, seed);
            }
      }
    />
  );
}
