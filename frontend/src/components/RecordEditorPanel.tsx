import { useEffect, useMemo, useState, type JSX, type ReactNode } from "react";
import {
  isNewRecord,
  selectEffectiveContextualQueries,
  selectEffectiveFieldMetadata,
  selectEffectivePresets,
  selectFieldsArranged,
  selectPreludeText,
  selectRecordEditor,
  type RecordEditorTarget,
  type RecordRef,
} from "../stores/app";
import { contextKeyColumn } from "../query/contextualQuery";
import { entityNames } from "../query/entityNames";
import { listActions } from "../record/actions";
import { writeClipboardText } from "../stores/env";
import { recordIdentity, selectFormFor } from "../stores/forms";
import {
  createRecordForm,
  selectAnyExpanded,
  selectFormModified,
  selectHasHiddenFields,
  selectRootIds,
  type RecordFormModel,
} from "../stores/recordForm";
import {
  useApp,
  useAppActions,
  useFormState,
  useStores,
} from "../stores/react";
import { Icons, type IconComponent } from "../icons";
import RecordActionItems from "./RecordActionItems";
import RecordForm from "./record/RecordForm";
import { CHANGED_ELSEWHERE } from "./ui/ChangedDot";
import IconButton from "./ui/IconButton";
import { Menu, MenuItem } from "./ui/Menu";
import ScrollArea from "./ui/ScrollArea";
import SidebarResizeHandle from "./ui/SidebarResizeHandle";
import { loadAttachments } from "../api/attachment";
import { cx } from "./ui/cx";
import { usePersistentSidebar } from "./ui/usePersistentSidebar";

// The record editor: a sidebar within the query page, opened from a result row's
// "Edit {table}" context-menu entry or the "Results: Edit selected rows"
// command, and kept in sync with the result-row selection while it's open
// (`createStores()` owns that wiring). It lives *inside* the page (not the app
// frame) so opening it narrows the toolbar and the results and leaves the tab
// bar and the now-playing bar alone.
//
// The panel itself is the frame — heading, close/reset/save buttons, resize
// divider — and the dynamic-form work happens below it in `record/`. A multi-row
// selection is no exception here: the same form is built for every record the
// selection covers, and what differs about editing several at once is settled
// field by field, well below this (see `record/formValues.ts`).

/** Least width left to the results, so the pane the editor was opened *from*
 * can't be squeezed away entirely. A phone can't spare much of its width, and
 * the editor is the one that needs it there. */
const MIN_RESULTS_WIDTH = 160;
const MIN_RESULTS_WIDTH_NARROW = 48;

/** The records' identities as strings — table plus key each — for comparing two
 * selections without caring which objects carry them. The same strings key the
 * stashed form, so "the same records" means one thing throughout. */
function identities(records: readonly RecordRef[]): string[] {
  return records.map((record) => recordIdentity(record.table, record.key));
}

/** One labelled button of the panel's toolbar: the icon and the word, since
 * these two are consequential enough to be worth naming (unlike the icon-only
 * controls elsewhere). */
function ToolbarButton(props: {
  icon: IconComponent;
  label: string;
  disabled?: boolean;
  onClick: () => void;
}): JSX.Element {
  const Icon = props.icon;
  return (
    <button
      type="button"
      disabled={props.disabled}
      className={cx("control flex shrink-0 items-center gap-1 rounded", {
        "text-ink hover:bg-hover": !props.disabled,
        "text-ink-weak/40": props.disabled,
      })}
      onClick={() => props.onClick()}
    >
      <Icon className="size-4" />
      {props.label}
    </button>
  );
}

/** The form's actions menu (⋮): Collapse all, shown only while something is
 * expanded; Copy id, when the record has a UUID `id`; the way to show or hide again the fields the user has hidden, shown
 * only while the form has any; Add computed column; Add contextual query, on a
 * table whose records can have them; Refresh, which reloads the record from the
 * database; and, after a separator, the actions offered on the records the
 * form is on (`record/actions.ts`) — "Play" a track, "Delete…", and so on —
 * as a result row's menu offers them. Refresh is off while there are unsaved changes or a save is in
 * flight, since it would throw the changes away — Reset is the deliberate way to
 * do that. When something the form shows was changed on another device, both
 * Refresh and the menu's button wear a dot.
 *
 * A record the form is `creating` has no computed columns or contextual
 * queries until it exists, no id to copy, nothing to reload and nothing to act
 * on, so it gets only the first two — and no menu at all when neither applies. */
function FormActionsMenu(props: {
  tabId: string;
  model: RecordFormModel;
  table: string;
  records: readonly RecordRef[];
  creating: boolean;
}): JSX.Element | null {
  const { model, creating, tabId, table, records } = props;
  const listing = useMemo(
    () =>
      listActions({
        tabId,
        place: "editor",
        groups: creating ? [] : [{ table, records }],
      }),
    [tabId, table, records, creating],
  );
  const canQuery = useApp(
    (s) => contextKeyColumn(s.schema.tables, props.table) !== undefined,
  );
  const anyExpanded = useFormState(model, selectAnyExpanded);
  const modified = useFormState(model, selectFormModified);
  const saving = useFormState(model, (s) => s.saving);
  const changedElsewhere = useFormState(model, (s) => s.changedElsewhere);
  const metadata = useApp(selectEffectiveFieldMetadata);
  const arranged = useApp((s) => selectFieldsArranged(s, table));
  const showHidden = useApp((s) => s.showHiddenFields);
  const { setShowHiddenFields, openSchemaDialog, resetFieldArrangement } =
    useAppActions();
  const rootIds = useFormState(model, selectRootIds);
  const anyHidden = useFormState(model, (s) =>
    selectHasHiddenFields(s, metadata),
  );
  if (creating && !anyExpanded && !anyHidden && !arranged) return null;
  return (
    <Menu
      align="end"
      width="190px"
      trigger={(api) => (
        <IconButton
          icon={Icons.More}
          label="Record actions"
          description={changedElsewhere ? CHANGED_ELSEWHERE : undefined}
          badge={changedElsewhere}
          active={api.open}
          onClick={() => api.toggle()}
        />
      )}
    >
      {anyExpanded && (
        <MenuItem
          icon={Icons.ExpandClosed}
          label="Collapse all"
          onClick={() => model.collapseAll()}
        />
      )}
      {anyHidden &&
        (showHidden ? (
          <MenuItem
            icon={Icons.Hide}
            label="Hide hidden fields"
            onClick={() => setShowHiddenFields(false)}
          />
        ) : (
          <MenuItem
            icon={Icons.Show}
            label="Show hidden fields"
            onClick={() => setShowHiddenFields(true)}
          />
        ))}
      {arranged && (
        <MenuItem
          icon={Icons.Revert}
          label="Reset arrangement"
          onClick={() => resetFieldArrangement(table)}
        />
      )}
      {!creating && (
        <MenuItem
          icon={Icons.Column}
          label="Add column…"
          onClick={() =>
            openSchemaDialog({ kind: "addColumn", table: props.table })
          }
        />
      )}
      {!creating && (
        <MenuItem
          icon={Icons.FieldComputed}
          label="Add computed column"
          onClick={() => model.beginAddComputed()}
        />
      )}
      {!creating && canQuery && (
        <MenuItem
          icon={Icons.FieldQuery}
          label="Add contextual query"
          onClick={() => model.addProvisional()}
        />
      )}
      {!creating && rootIds !== undefined && (
        <MenuItem
          icon={Icons.Copy}
          label="Copy id"
          onClick={() => {
            void writeClipboardText(rootIds).catch((err) =>
              console.error("copy failed", err),
            );
          }}
        />
      )}
      {!creating && (
        <MenuItem
          icon={Icons.Refresh}
          label="Refresh"
          badge={changedElsewhere}
          disabled={modified || saving}
          onClick={() => model.reset()}
        />
      )}
      <RecordActionItems listing={listing} separated />
    </Menu>
  );
}

/** The record editor toolbar: what the form is editing, and the ways out of it.
 * `children` are the form's own buttons (Reset and Save), which only appear once
 * there's a form with something to reset or save; `menu` is its actions menu;
 * the X always closes the sidebar (the changes, if any, stay with the tab). */
function PanelHeader(props: {
  heading: string;
  onClose: () => void;
  /** Returns to the records edited before these, when there were any. */
  onBack?: () => void;
  menu?: ReactNode;
  children?: ReactNode;
}): JSX.Element {
  return (
    <header className="border-edge flex items-center gap-1 border-b px-2 py-1.5">
      {props.onBack && (
        <button
          type="button"
          className="control text-ink-weak hover:text-ink hover:bg-hover -ml-1 flex shrink-0 items-center rounded pr-1.5 text-xs"
          onClick={props.onBack}
        >
          <Icons.Back className="size-4" />
          Go back
        </button>
      )}
      <h2 className="text-ink min-w-0 flex-1 truncate text-sm font-semibold">
        {props.heading}
      </h2>
      {props.children}
      {props.menu}
      <IconButton
        icon={Icons.Close}
        label="Close record editor"
        command="results.edit_selected"
        onClick={props.onClose}
      />
    </header>
  );
}

/** Consumes a pending `record.focus` request aimed at this tab: focuses the
 * form's first item and clears the request. A form still loading has no items
 * to focus, so the request waits on the form's own changes until it has some.
 * Re-applying it is harmless (focusing the first item is idempotent), which is
 * what StrictMode's second effect pass does. */
function useRecordEditorFocus(tabId: string, model: RecordFormModel): void {
  const requested = useApp((s) => s.recordEditorFocus?.tabId === tabId);
  const { clearRecordEditorFocus } = useAppActions();
  useEffect(() => {
    if (!requested) return;
    const attempt = (): boolean => {
      if (!model.focusFirst()) return false;
      clearRecordEditorFocus();
      return true;
    };
    if (attempt()) return;
    return model.store.subscribe(() => {
      attempt();
    });
  }, [requested, model, clearRecordEditorFocus]);
}

/** The record-editor sidebar for `tabId`, when its editor is open.
 *
 * Reads what it's open on from the store rather than taking it from the
 * caller: the forms store keeps a form alive *because* it's the tab's editor
 * target, so the form on screen must be the target the store holds — never a
 * copy of it that could drift. */
export default function RecordEditorPanel(props: {
  tabId: string;
}): JSX.Element | null {
  const target = useApp((s) => selectRecordEditor(s, props.tabId));
  if (!target) return null;
  return <OpenPanel tabId={props.tabId} target={target} />;
}

/** The open sidebar, showing the record(s) the editor is on. `target.records`
 * holds more than one entry when the result-row selection it tracks widens to
 * multiple rows; the form below handles that as a matter of course. */
function OpenPanel(props: {
  tabId: string;
  target: RecordEditorTarget;
}): JSX.Element {
  const {
    setRecordSidebarWidth,
    commitRecordSidebarWidth,
    closeRecordEditor,
    popRecordEditor,
  } = useAppActions();
  const stores = useStores();
  const width = useApp((s) => s.recordSidebarWidth);
  const schemaJson = useApp((s) => s.schema.json);
  const minResultsWidth = usePersistentSidebar()
    ? MIN_RESULTS_WIDTH
    : MIN_RESULTS_WIDTH_NARROW;

  const records = props.target.records;
  const names = entityNames(props.target.table);
  const noun = names?.[0] ?? props.target.table;
  // One record with no key is one the editor is creating (`openNewRecord`).
  const creating = records.length === 1 && isNewRecord(records[0]);
  const heading = creating
    ? `New ${noun}`
    : records.length > 1
      ? `Edit ${records.length} ${names?.[1] ?? `${props.target.table} records`}`
      : `Edit ${noun}`;
  const onClose = () => closeRecordEditor(props.tabId);

  /** "Go back" to the records edited before these — reloaded, unless they hold
   * unsaved changes, since what was saved up here may well have been part of
   * what they show. */
  const back = props.target.back ?? [];
  const previous = back[back.length - 1];
  const onBack = previous
    ? () => {
        const form = selectFormFor(
          stores.forms.store.getState(),
          props.tabId,
          identities(previous.records),
        );
        if (form && !selectFormModified(form.store.getState())) form.reset();
        popRecordEditor(props.tabId);
      }
    : undefined;

  /** The records the form is for, compared by identity-in-the-database rather
   * than by object identity: the resyncing the sidebar does as the selection
   * moves only yields a new key when it has genuinely landed on different
   * records — and only then is the form (and its load) rebuilt underneath the
   * user. */
  const formKey = identities(records).join(" ");

  return (
    <aside
      className="bg-panel border-edge relative flex shrink-0 flex-col border-l shadow-[-8px_0_16px_-4px_rgba(0,0,0,0.25)]"
      style={{
        width: `${width}px`,
        maxWidth: `calc(100% - ${minResultsWidth}px)`,
      }}
      aria-label={creating ? `New ${noun}` : `Edit ${noun}`}
      data-record-editor
    >
      <SidebarResizeHandle
        edge="left"
        label="Resize record editor"
        maxWidth={(panel) => panel.parentElement!.clientWidth - minResultsWidth}
        onResize={setRecordSidebarWidth}
        onCommit={commitRecordSidebarWidth}
      />

      {/* The form needs the schema — its whole structure comes from
          introspection — which by this point has long since loaded, since
          running the query the rows came from needed it too. Until it has,
          the panel is its frame alone. */}
      {schemaJson === undefined ? (
        <>
          <PanelHeader heading={heading} onClose={onClose} onBack={onBack} />
          <div className="min-h-0 flex-1" />
        </>
      ) : (
        <PanelForm
          key={formKey}
          tabId={props.tabId}
          table={props.target.table}
          records={records}
          creating={creating}
          schemaJson={schemaJson}
          heading={heading}
          onClose={onClose}
          onBack={onBack}
        />
      )}
    </aside>
  );
}

/** The panel below its divider, for one set of records: the toolbar, a failed
 * save's message, and the form. Keyed on the records, so re-pointing the sidebar builds a fresh form rather than mutating this one.
 *
 * The form belongs to the tab rather than to this component (the forms store's
 * stash), so this takes it from there — creating it on first use — by the same
 * identities the form registers itself under, and hands it to both the toolbar
 * and `RecordForm`. Taking it here rather than inside `RecordForm` means the
 * panel never has to look it up in the stash while the form mounts. */
function PanelForm(props: {
  tabId: string;
  table: string;
  records: readonly RecordRef[];
  /** The one record is a new one, for the form to create. */
  creating: boolean;
  schemaJson: string;
  heading: string;
  onClose: () => void;
  onBack?: () => void;
}): JSX.Element {
  const stores = useStores();
  const tables = useApp((s) => s.schema.allTables);

  // This instance's subject is fixed for its life — different records mean a
  // different instance — so it's read once. `stashedForm` is idempotent (it
  // looks the stash up first), so StrictMode's second initializer call reuses
  // the model the first one stashed; the load waits for `RecordForm`'s effect.
  const [form] = useState(() => {
    const { tabId, table, records, creating, schemaJson } = props;
    const ids = identities(records);
    const model = stores.forms.actions.stashedForm(tabId, ids, () =>
      createRecordForm({
        tables,
        table,
        keys: records.map((record) => record.key),
        create: creating,
        // The editor moves on to the record once it exists, which loads it
        // afresh: as the database holds it, in a form of its own.
        onCreated: (key) => stores.app.actions.recordCreated(tabId, table, key),
        schemaJson,
        fieldMetadata: () =>
          selectEffectiveFieldMetadata(stores.app.store.getState()),
        prelude: () => selectPreludeText(stores.app.store.getState()),
        expansion: stores.recordExpansion,
        contextualQueries: {
          list: () =>
            selectEffectiveContextualQueries(stores.app.store.getState()),
          presets: () => selectEffectivePresets(stores.app.store.getState()),
        },
        openContextualQuery: (queryId, value) =>
          stores.app.actions.openContextualQueryTab(tabId, queryId, value),
        computedColumns: {
          list: () => stores.app.store.getState().computedColumns.data,
        },
        attachments: {
          load: loadAttachments,
          upload: stores.env.uploadAttachment,
        },
        // The save is a write *from* result rows, so it goes through the
        // store: what it changed is read back into the rows the editor was
        // opened on (see `query/rowDml.ts`).
        runDml: (operations) =>
          stores.app.actions.runRecordDml(tabId, records, operations),
        openRecords: (query, name) =>
          stores.app.actions.openRecordsTab(tabId, query, name),
      }),
    );
    return { identities: ids, model };
  });
  const { model } = form;
  useRecordEditorFocus(props.tabId, model);

  const modified = useFormState(model, selectFormModified);
  const saving = useFormState(model, (s) => s.saving);
  const saveError = useFormState(model, (s) => s.saveError);

  return (
    <>
      <PanelHeader
        heading={props.heading}
        onClose={props.onClose}
        onBack={props.onBack}
        menu={
          <FormActionsMenu
            tabId={props.tabId}
            model={model}
            table={props.table}
            records={props.records}
            creating={props.creating}
          />
        }
      >
        {modified && (
          <>
            <ToolbarButton
              icon={Icons.Revert}
              label="Reset"
              disabled={saving}
              onClick={() => model.reset()}
            />
            <ToolbarButton
              icon={Icons.Save}
              label={saving ? "Saving…" : "Save"}
              disabled={saving}
              onClick={() => void model.save()}
            />
          </>
        )}
      </PanelHeader>

      {/* A save that failed says why, and keeps saying so until the next one (or
          it's dismissed). The changes it couldn't write are still in the form
          below. */}
      {saveError ? (
        <div
          role="alert"
          className="text-danger border-edge bg-danger/10 flex items-center gap-1 border-b py-1.5 pr-1.5 pl-2 text-xs"
        >
          <p className="min-w-0 flex-1">{saveError}</p>
          <IconButton
            icon={Icons.Close}
            label="Dismiss error"
            size="sm"
            onClick={() => model.clearSaveError()}
          />
        </div>
      ) : null}

      <ScrollArea className="p-2">
        <RecordForm
          tabId={props.tabId}
          identities={form.identities}
          model={model}
          schemaJson={props.schemaJson}
        />
      </ScrollArea>
    </>
  );
}
