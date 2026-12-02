import { createContext, useContext, useMemo, type JSX } from "react";
import { Icons } from "../../icons";
import { actionLabel, listActions } from "../../record/actions";
import type { RecordFormModel } from "../../stores/recordForm";
import { useAppActions, useFormState } from "../../stores/react";
import IconButton from "../ui/IconButton";

/** The tab whose record editor a form is in: what a record action taken from
 * the form is taken from. Provided by `RecordForm`. */
export const FormTab = createContext("");

/** The triggers of the record actions a field offers on its record
 * (`CustomAction.fields`): "Find cover art…" on an album's `cover`. Each acts
 * on every record the field's record stands for — all of them, when the form
 * is on several — and none is offered on a record the form is still creating,
 * which has nothing yet to act on.
 *
 * Icon buttons, each named by its tooltip. Like the field's other controls,
 * they aren't focusable: the keyboard reaches the same actions through the
 * field's context menu. */
export default function FieldActions(props: {
  model: RecordFormModel;
  recordId: string;
  table: string;
  column: string;
}): JSX.Element | null {
  const { model, recordId, table, column } = props;
  const tabId = useContext(FormTab);
  const handlers = useAppActions();
  const keys = useFormState(model, (s) => s.records[recordId]?.keys);
  const isNew = useFormState(model, (s) => s.records[recordId]?.isNew ?? true);
  const offered = useMemo(() => {
    const records = isNew
      ? []
      : (keys ?? [])
          .filter((key) => key.length > 0)
          .map((key) => ({ table, key }));
    return listActions({
      tabId,
      place: "field",
      field: column,
      groups: [{ table, records }],
    }).custom;
  }, [tabId, table, column, keys, isNew]);
  if (offered.length === 0) return null;
  return (
    <>
      {offered.map(({ action, target }) => (
        <IconButton
          key={action.id}
          icon={Icons[action.icon]}
          label={actionLabel(action, target.table, false)}
          size="sm"
          tabIndex={-1}
          onClick={() => action.run(target, handlers)}
        />
      ))}
    </>
  );
}
