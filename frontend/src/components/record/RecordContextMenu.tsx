import type { JSX } from "react";
import { ContextMenu } from "../ui/ContextMenu";
import { MenuItem, MenuSeparator } from "../ui/Menu";
import { Icons, type IconComponent } from "../../icons";
import RecordActionItems from "../RecordActionItems";
import { listActions, type ActionGroup } from "../../record/actions";
import {
  isShared,
  selectComputedValue,
  selectFieldOf,
  selectIsBulkBlocked,
  selectSharedValue,
  type FormMenu,
  type RecordFormModel,
  type RecordSet,
  type SharedValue,
} from "../../stores/recordForm";
import {
  selectContextualQuery,
  selectTableMetadata,
  type AppActions,
  type RecordRef,
} from "../../stores/app";
import { writeClipboardText } from "../../stores/env";
import { useApp, useAppActions, useFormState } from "../../stores/react";
import { isFieldHidden } from "../../query/fieldMetadata";
import { hasQueryEditor } from "../../query/fieldQuery";
import { isColumnLocked } from "../../query/locks";
import {
  dropColumnRequest,
  removeComputedRequest,
} from "../../query/structureChange/requests";
import { fieldRef, type FormField } from "../../query/recordForm";
import { LOCAL_TIME_CODEC } from "../../query/timestamps";

// The form's context menus — one component for all of them, because only one is
// ever open and the model already knows what it was raised on.
//
// Which entries appear follows the target (spec: "Interactions"): a field offers
// what its *kind* can do, an embedded record offers what can be done to the
// record it previews. Every action here is ephemeral, like every other form
// modification — nothing reaches the database until the form is saved. The one
// exceptions are hiding a field, editing the query behind it, everything a
// computed column's field offers, and editing or deleting a column, which are
// about the form and not about any record's data: they apply at once, for every
// record of the table.
//
// An entry the form can't carry out across several records at once is shown
// grayed rather than dropped, so the menu says the same things wherever it's
// raised and the gap is visibly the feature's, not the field's.

/** One row of the menu. */
interface Entry {
  icon: IconComponent;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  run?: () => void;
}

/** The entries kept last, below "Hide field": removing a contextual query or
 * a computed column, and resetting one of the app's queries. */
const REMOVE_LABEL = "Remove";
const RESET_LABEL = "Reset to default";

/** Puts a field's current value on the clipboard. Best-effort: a browser that
 * refuses leaves the form alone. */
function copyValue(text: string): void {
  void writeClipboardText(text).catch((err) =>
    console.error("copy failed", err),
  );
}

/** The entries the open menu's target calls for — empty when the form has
 * moved on and the target is no longer there. `field`, `blocked` and `value`
 * are that target's, read by the component from the form's state. */
function menuEntries(
  model: RecordFormModel,
  open: FormMenu,
  /** The table of the record the target is in. */
  table: string | undefined,
  field: FormField | undefined,
  /** Whether this field is one the form won't modify while it's on several
   * records — every entry that would change it is grayed out. */
  blocked: boolean,
  value: SharedValue,
  /** Whether the field is a contextual query of the app's that the user has
   * renamed or rewritten. */
  customized: boolean,
  actions: Pick<AppActions, "requestStructureChange" | "resetContextualQuery">,
): Entry[] {
  if (!field) return [];
  const { recordId } = open.target;

  const clear: Entry = {
    icon: Icons.Clear,
    label: "Clear",
    disabled: blocked,
    run: () => model.clearField(recordId, field),
  };

  // The query behind the field: a contextual query's own, or the one that
  // loads a field's embedded records, whose sorting and display are the
  // user's to write.
  const editQuery: Entry = {
    icon: Icons.Querydown,
    label: "Edit query",
    disabled: !hasQueryEditor(field),
    run: () => {
      if (hasQueryEditor(field)) model.openQueryEditor(recordId, field);
    },
  };

  if (open.target.kind === "childRecords") {
    // What a contextual query found isn't the record's to delete.
    if (field.kind !== "multiRecord") return [];
    const ids = open.target.ids;
    return [
      {
        icon: Icons.Delete,
        danger: true,
        label: ids.length > 1 ? `Delete ${ids.length} records` : "Delete",
        run: () => model.removeChildren(recordId, field, ids),
      },
    ];
  }
  // The embedded record of a scalar linked record field: all that can be done
  // to it is to stop pointing at it.
  if (open.target.kind === "scalarEmbed") return [clear];

  // A contextual query's field is the query: what's offered is writing it,
  // naming it and removing it — for every record of the table, at once. One
  // of the app's isn't removed (it's hidden), but what the user changed about
  // it can be undone.
  if (field.kind === "contextQuery") {
    return [
      editQuery,
      {
        icon: Icons.Rename,
        label: "Rename",
        run: () => model.beginRename(recordId, field.key),
      },
      field.builtIn
        ? {
            icon: Icons.Revert,
            label: RESET_LABEL,
            disabled: !customized,
            run: () => actions.resetContextualQuery(field.queryId),
          }
        : {
            icon: Icons.Delete,
            danger: true,
            label: REMOVE_LABEL,
            run: () => model.requestRemove(field.queryId),
          },
    ];
  }

  // A value the records disagree on is no one value to put on the clipboard.
  // What's copied is what's shown: a stored timestamp in local time.
  const held = isShared(value) ? (value ?? "") : "";
  const copy: Entry = {
    icon: Icons.Duplicate,
    label: "Copy",
    disabled: !isShared(value),
    run: () =>
      copyValue(
        field.kind === "primitive" && field.instant
          ? LOCAL_TIME_CODEC.show(held)
          : held,
      ),
  };

  // A computed column's field is its expression: that's what there is to
  // edit, and its value is only ever read. One of the user's own columns can
  // be renamed and removed too — for every record of the table, at once.
  if (field.kind === "computed") {
    const entries: Entry[] = [
      {
        icon: Icons.Querydown,
        label: "Edit expression",
        run: () => model.openExpressionEditor(recordId, field.key),
      },
      copy,
    ];
    if (!field.builtIn && table !== undefined) {
      entries.push(
        {
          icon: Icons.Rename,
          label: "Rename",
          run: () => model.beginRename(recordId, field.key),
        },
        {
          icon: Icons.Delete,
          danger: true,
          label: REMOVE_LABEL,
          run: () => {
            const request = removeComputedRequest(table, field.name);
            void actions.requestStructureChange(
              request.change,
              request.operations,
            );
          },
        },
      );
    }
    return entries;
  }

  if (field.kind === "multiRecord") {
    return [
      {
        icon: Icons.Add,
        label: "New record",
        disabled: blocked,
        run: () => model.addChild(recordId, field),
      },
      // A table with no record identity has its records counted, not listed, so
      // there's no embedded record to customize.
      editQuery,
      {
        icon: Icons.Delete,
        danger: true,
        label: "Delete all records",
        disabled: blocked,
        run: () => model.clearField(recordId, field),
      },
    ];
  }
  if (field.kind === "scalarLink") {
    return [
      {
        icon: Icons.Query,
        label: "Pick a record",
        disabled: blocked,
        run: () => model.openPicker(recordId, field.key),
      },
      {
        icon: Icons.Add,
        label: "Enter a new record",
        disabled: blocked,
        run: () => model.addLinkedRecord(recordId, field),
      },
      editQuery,
      clear,
    ];
  }
  // An attachment field's uploads, views and downloads are buttons in its
  // value; what's left for the menu is taking it out, and its id.
  if (field.kind === "attachment") {
    return [
      {
        icon: Icons.Clear,
        label: "Remove attachment",
        disabled: blocked || value === null || value === "",
        run: () => model.clearField(recordId, field),
      },
      { ...copy, label: "Copy id" },
    ];
  }
  // A primary key is issued by the database, not the user — nothing here
  // offers to change it, only to read it.
  if (field.kind === "primitive" && field.readOnly) return [copy];
  return [
    {
      icon: Icons.Edit,
      label: "Edit",
      disabled: blocked,
      run: () => model.beginEdit(recordId, field.key),
    },
    clear,
    copy,
  ];
}

/** Some records as the rest of the app refers to them. */
function recordRefs(set: RecordSet): RecordRef[] {
  return set.keys.map((key) => ({ table: set.table, key }));
}

/** The actions groups of a menu raised on embedded records: the records "Edit"
 * puts at the top of the editor, or the ones the custom actions act on. */
function actionGroups(set: RecordSet | null | undefined): ActionGroup[] {
  return set ? [{ table: set.table, records: recordRefs(set) }] : [];
}

/** The record editor's open context menu, or nothing when none is open.
 * Rendered once, at the form's root.
 *
 * A menu raised on embedded records leads with the actions offered on the
 * records themselves (`record/actions.ts`), as anywhere records are: the
 * custom ones ("Play" a track, "Show albums" of an artist), then "Edit", which
 * puts them at the top of the editor (with a way back). Under a join table's
 * field, the custom actions are the records' it joins to — a credit's artist —
 * and "Edit" the join table's own. What the form offers for its field comes
 * after them. A menu raised on a field leads the same way with the actions
 * that name the field, on its record ("Find cover art…" on an album's
 * `cover`). */
export default function RecordContextMenu(props: {
  model: RecordFormModel;
  /** The tab whose editor the form is in. */
  tabId: string;
}): JSX.Element | null {
  const { model, tabId } = props;
  const actions = useAppActions();
  const open = useFormState(model, (s) => s.menu);
  const table = useFormState(model, (s) =>
    s.menu ? s.records[s.menu.target.recordId]?.table : undefined,
  );
  const metadata = useApp((s) => selectTableMetadata(s, table ?? ""));
  const showHidden = useApp((s) => s.showHiddenFields);
  // The target's field and what the entries depend on, each a narrow read
  // (state management rule 2) — the entries themselves are built in render.
  const field = useFormState(model, (s) =>
    s.menu
      ? selectFieldOf(s, s.menu.target.recordId, s.menu.target.fieldKey)
      : undefined,
  );
  const blocked = useFormState(
    model,
    (s) =>
      s.menu !== null &&
      selectIsBulkBlocked(s, s.menu.target.recordId, s.menu.target.fieldKey),
  );
  const value = useFormState(model, (s): SharedValue => {
    if (!s.menu) return undefined;
    const { recordId, fieldKey } = s.menu.target;
    const target = selectFieldOf(s, recordId, fieldKey);
    if (target?.kind === "computed") {
      return selectComputedValue(s, recordId, fieldKey);
    }
    return target &&
      (target.kind === "primitive" ||
        target.kind === "scalarLink" ||
        target.kind === "attachment")
      ? selectSharedValue(s, recordId, target.column)
      : undefined;
  });

  // The records of the field's own record, for the actions the field offers
  // on them (`CustomAction.fields`).
  const keys = useFormState(model, (s) =>
    s.menu?.target.kind === "field"
      ? s.records[s.menu.target.recordId]?.keys
      : undefined,
  );
  const isNew = useFormState(model, (s) =>
    s.menu ? (s.records[s.menu.target.recordId]?.isNew ?? true) : true,
  );

  const customized = useApp(
    (s) =>
      field?.kind === "contextQuery" &&
      selectContextualQuery(s, field.queryId)?.customized === true,
  );

  if (!open) return null;
  const entries = menuEntries(
    model,
    open,
    table,
    field,
    blocked,
    value,
    customized,
    actions,
  );
  if (open.target.kind === "field" && field && table !== undefined) {
    const ref = fieldRef(field);
    const hidden = isFieldHidden(metadata, ref);
    // Below what the field offers — but above removing a contextual query or
    // a computed column, or resetting one of the app's queries, which is the
    // one entry that's best kept last.
    const last = entries[entries.length - 1]?.label;
    const keptLast = last === REMOVE_LABEL || last === RESET_LABEL;
    entries.splice(
      keptLast ? entries.length - 1 : entries.length,
      0,
      hidden
        ? {
            icon: Icons.Show,
            label: "Un-hide field",
            run: () => actions.setFieldHidden(table, ref, false),
          }
        : {
            icon: Icons.Hide,
            label: "Hide field",
            run: () => {
              // The label the menu would hand focus back to is about to go.
              if (!showHidden) model.noteBlur();
              actions.setFieldHidden(table, ref, true);
            },
          },
    );
  }
  // A column's field also offers what can be done to the column itself, for
  // every record of the table at once: editing it (its name, type, default,
  // link and whether it's required) and deleting it. A column the app relies
  // on is locked: the two are there, grayed out.
  if (
    open.target.kind === "field" &&
    field &&
    table !== undefined &&
    (field.kind === "primitive" ||
      field.kind === "scalarLink" ||
      field.kind === "attachment")
  ) {
    const column = field.column;
    const locked = isColumnLocked(table, column);
    entries.push(
      {
        icon: Icons.Column,
        label: "Edit column…",
        disabled: locked,
        run: () =>
          actions.openSchemaDialog({ kind: "editColumn", table, column }),
      },
      {
        icon: Icons.Delete,
        danger: true,
        label: "Delete column…",
        disabled: locked,
        run: () => {
          const request = dropColumnRequest(table, column);
          void actions.requestStructureChange(
            request.change,
            request.operations,
          );
        },
      },
    );
  }
  // A field's menu leads with what the field offers to do to its record; a
  // menu on embedded records, with what can be done to them.
  const listing =
    open.target.kind === "field"
      ? listActions({
          tabId,
          place: "field",
          field:
            field &&
            (field.kind === "primitive" ||
              field.kind === "scalarLink" ||
              field.kind === "attachment")
              ? field.column
              : undefined,
          groups:
            table !== undefined && keys && !isNew
              ? [
                  {
                    table,
                    records: keys
                      .filter((key) => key.length > 0)
                      .map((key) => ({ table, key })),
                  },
                ]
              : [],
        })
      : listActions({
          tabId,
          place: "embedded",
          groups: actionGroups(open.records?.edit),
          customGroups: actionGroups(open.records?.navigate),
        });
  const anyActions = listing.custom.length + listing.common.length > 0;
  if (!anyActions && entries.length === 0) return null;
  return (
    <ContextMenu x={open.x} y={open.y} onClose={() => model.closeMenu()}>
      <RecordActionItems listing={listing} />
      {anyActions && entries.length > 0 && <MenuSeparator />}
      {entries.map((entry) => (
        <MenuItem
          key={entry.label}
          icon={entry.icon}
          label={entry.label}
          danger={entry.danger}
          disabled={entry.disabled}
          onClick={() => entry.run?.()}
        />
      ))}
    </ContextMenu>
  );
}
