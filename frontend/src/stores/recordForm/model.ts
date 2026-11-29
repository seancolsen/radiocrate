// The record editor form's model: one vanilla Zustand+Immer store per edited
// record set (`state.ts` holds its shape, `selectors.ts` its reads), and the
// actions that load into it, edit it and save it.
//
// A node stands for however many records the form is on: one, ordinarily, and
// as many as the result-row selection holds when the user has widened it. That
// number is *not* a branch in the shape of anything here — a node keeps one
// value per field per record and one load covers them all — it only surfaces
// where a field's records turn out to disagree (`formValues.ts`), which is the
// one thing the form won't edit across several records at once
// (`selectBeyondBulk`).
//
// A multi-record field is no exception, and that is what makes it work: the
// records under it are loaded for every base record in one query and collapsed
// into the rows that say the same thing about each of them
// (`record/childGroups.ts`). A row is then simply another node standing for
// several records — editable, deletable and savable by everything above it,
// with no bulk path of its own.
//
// Loading is lazy and idempotent: expanding an item fetches its data the first
// time only, and collapsing keeps it. Each fetch is guarded by a token so a
// superseded load (expand, collapse, expand again) can't overwrite a newer one.
//
// **Construction has no side effects.** The model lives in the forms store's
// stash, and `RecordForm` obtains it from a `useState` initializer that
// StrictMode may run twice — so building one only computes its initial state.
// The root's load starts from `start()`, which a mounted form calls from an
// effect and which runs at most once per model.
//
// Two things about the form are *not* stored here, because the DOM already holds
// them better: which element has focus (see `formNav.ts` — document order is the
// order the user moves through), and how an item expands or deletes itself
// (`registerItem` — each rendered row hands the model a handle). What the model
// keeps is the id of the focused item, which is what decides where a keyboard
// command lands.
//
// Saving reverses the whole arrangement: `formSave.ts` reads this tree and
// writes the DML request that puts it in the database, and what comes back
// becomes the new baseline (`applySave`).

import { castDraft, type Draft } from "immer";
import { createStore } from "zustand/vanilla";
import { subscribeWithSelector } from "zustand/middleware";
import { immer } from "zustand/middleware/immer";
import {
  dml,
  type AttachmentRow,
  type ComputedColumnRow,
  type DmlOperation,
  type DmlResult,
  type Preset,
} from "api-client";
import {
  identifyingColumns,
  isCurrentSchemaTable,
  primaryKey,
  rowTable,
  type SchemaTable,
} from "../../query/schema";
import {
  buildFormFields,
  fieldRef,
  type AttachmentField,
  isDataField,
  keySignature,
  keyConditions,
  recordDataQuery,
  underDefinitions,
  type ComputedField,
  type ContextQueryField,
  type FormField,
  type MultiRecordField,
  type PrimitiveField,
  type RecordKey,
  type RecordQuery,
  type ScalarLinkField,
} from "../../query/recordForm";
import {
  parseSuggestions,
  suggestionsQuery,
  type ValueSuggestion,
} from "../../query/valueSuggestions";
import { isShared, VARIED, type ColumnValues } from "../../record/formValues";
import {
  childRecordsQuery,
  childRecordsTabQuery,
  customizedSpec,
  embeddedRecordQuery,
  embedSpec,
  type EmbedSpec,
} from "../../query/embeddedRecord";
import {
  arrangeFields,
  fieldRefKey,
  NO_TABLE_METADATA,
  type EmbedChange,
  type MetadataByTable,
} from "../../query/fieldMetadata";
import {
  defaultColumnMetadata,
  type ColumnMetadata,
} from "../../query/columns";
import { displayText } from "../../query/format";
import {
  computedDisplay,
  computedFieldKey,
  computedFields,
  findComputedRow,
  hasExpression,
  tableComputedColumns,
} from "../../query/computedColumns";
import {
  contextDefinitions,
  contextFields,
  contextKeyColumn,
  contextRowsQuery,
  DEFAULT_CONTEXTUAL_QUERY_NAME,
  isRunnable,
  type ContextualQuery,
} from "../../query/contextualQuery";
import type { QueryDefinition, Section } from "../../query/definition";
import {
  queryEditorSections,
  type QueryEditorField,
} from "../../query/fieldQuery";
import { embedPreview } from "../../query/embedPreview";
import { nowUtcText } from "../../query/timestamps";
import {
  isCompileError,
  isDisplayCompileError,
  compileErrorReason,
  runDisplayQuery,
  runRecordQuery,
  type RecordResult,
  type RecordRows,
} from "../../query/recordData";
import { childRecordsTabName, recordDescriptor } from "../../query/tabNames";
import {
  groupChildRows,
  previewWidthOf,
  type ChildGroup,
} from "../../record/childGroups";
import {
  focusAdjacentItem,
  focusFirstItem,
  focusItem,
  itemElement,
} from "../../record/formNav";
import {
  childId,
  deletedChildId,
  distinctItemId,
  fieldItemId,
  isDurableItemId,
  listId,
  newChildId,
  ROOT_ID,
  scalarChildId,
  variedChildId,
  variedChildIds,
} from "../../record/formIds";
import {
  movedTo,
  nextOrder,
  ORDER_COLUMN,
  reorderedValues,
  sortByOrder,
} from "../../record/childOrder";
import { planSave, type SavePlan } from "../../record/formSave";
import { hasMatch, replaceMatches } from "../../record/findReplace";
import type { RecordFormSummary } from "../forms";
import type { ExpansionMemory } from "./expansionMemory";
import {
  distinctValues,
  selectBeyondBulk,
  selectCountMax,
  selectFieldExpandable,
  selectCanAutocomplete,
  selectFieldOf,
  selectFormModified,
  selectFormSummary,
  selectRunsContextQuery,
  selectSharedValue,
} from "./selectors";
import {
  initialFormState,
  type EmbedNode,
  type FormMenu,
  type FormState,
  type ComputedValues,
  type ItemHandle,
  type ListNode,
  type LoadStatus,
  type MenuRecords,
  type MenuTarget,
  type RecordNode,
  type RecordSet,
} from "./state";

function createFormVanillaStore(initial: FormState) {
  return createStore<FormState>()(subscribeWithSelector(immer(() => initial)));
}

/** One form's own store: Immer writes, `subscribeWithSelector` subscriptions. */
export type FormStore = ReturnType<typeof createFormVanillaStore>;

export interface RecordFormOptions {
  /** Every schema's tables (`AppState.schema.allTables`): a record's links,
   * and the records that link to it, can be in any of them. */
  tables: readonly SchemaTable[];
  table: string;
  /** The records being edited — one, ordinarily; as many as the result-row
   * selection holds when the user has widened it. Unread with `create`. */
  keys: readonly RecordKey[];
  /** The form is for a record of `table` that doesn't exist yet: it starts
   * blank, with nothing to load, and its save inserts it. Once that has landed
   * the form is on the record it created, and `onCreated` says which. */
  create?: boolean;
  /** Told the key the database issued a record the form created (`create`),
   * once its save has landed. */
  onCreated?: (key: RecordKey) => void;
  schemaJson: string;
  /** How the save reaches the database. The plain DML call by default; the query
   * page passes one that carries the result row the record is being edited from,
   * so the row is re-read once the save lands (see `query/rowDml.ts`). Either way
   * what comes back is the API's own answer, which is all this model reads. */
  runDml?: (operations: DmlOperation[]) => Promise<DmlResult>;
  /** Shows the records `query` finds somewhere other than the form — the query
   * page opens them in a new query tab. Without it, a multi-record field has
   * nowhere to open its records. */
  openRecords?: (query: RecordQuery, name: string) => void;
  /** What the user has customized about each table's fields, as it stands now —
   * read whenever embedded records are fetched, and absent to go by what the form
   * generates. A change reaches the form through `refreshEmbeds`. */
  fieldMetadata?: () => MetadataByTable;
  /** The Querydown prelude in force, as it stands now: the definitions every
   * query carrying the user's Querydown compiles under — a contextual query, a
   * computed column, a field's customized sorting and display — so that what
   * they write can use the computed columns, comparisons and text searches it
   * defines. The form's own queries, which read real columns only, compile
   * without it. Absent, there's none. */
  prelude?: () => string;
  /** What the user has left expanded in earlier forms: this form opens with the
   * same items open, and records what the user opens and closes in it. Absent,
   * everything starts closed and stays forgotten. */
  expansion?: ExpansionMemory;
  /** The contextual queries written for each table, and what running one takes —
   * read whenever a record's fields are built and whenever one runs. A change
   * reaches the form through `syncContextualQueries`. Absent, records have none. */
  contextualQueries?: ContextualQuerySource;
  /** Shows the records contextual query `queryId` finds for the record whose key
   * is `value` somewhere other than the form — the query page opens them in a new
   * query tab. */
  openContextualQuery?: (queryId: string, value: string) => void;
  /** The computed columns defined for each table — read whenever a record's
   * fields are built and whenever their values are (under `prelude`, which
   * defines them). A change reaches the form through `syncComputedColumns`. Absent,
   * records have none. */
  computedColumns?: ComputedColumnSource;
  /** How the form reads the records of the attachments its fields hold, and
   * uploads into them. Absent, attachment fields show the ids they hold and
   * take no uploads. */
  attachments?: AttachmentSource;
}

/** Where attachments come from and go to (see `RecordFormOptions.attachments`):
 * their records, read by id (`api/attachment.ts`), and the upload
 * (`AppEnv.uploadAttachment`). */
export interface AttachmentSource {
  load: (ids: readonly string[]) => Promise<Map<string, AttachmentRow>>;
  upload: (
    content: Blob,
    onProgress: (sent: number, total: number) => void,
    signal: AbortSignal,
  ) => Promise<AttachmentRow>;
}

/** Whether a change reaching the form came from another device (live
 * updates). Such a change reshapes the form as any other does, but what the
 * form would have read again it only marks as changed (`changedElsewhere`),
 * leaving the reading to the user's Refresh. */
export interface RemoteChange {
  remote?: boolean;
}

/** Where the form reads computed columns from (see
 * `RecordFormOptions.computedColumns`): the user's rows, which the app's own
 * columns are worked out beside. */
export interface ComputedColumnSource {
  list: () => readonly ComputedColumnRow[];
}

/** Where the form reads contextual queries from (see
 * `RecordFormOptions.contextualQueries`): the queries, and the presets they're
 * compiled with (under `RecordFormOptions.prelude`). */
export interface ContextualQuerySource {
  list: () => readonly ContextualQuery[];
  presets: () => readonly Preset[];
}

/** Everything the form can be told to do. Stable for the model's life, so a
 * component can call them from any handler or effect without re-subscribing.
 * Reads are selectors (`selectors.ts`). */
export interface RecordFormActions {
  /** Dismiss the save-error message, leaving the unsaved changes it was about
   * in place. */
  clearSaveError: () => void;

  /** What a field's embedded records show and how they're sorted, its
   * customization included — what the record picker's display and sort builders
   * open pre-filled with. */
  fieldSpec: (
    recordId: string,
    field: ScalarLinkField | MultiRecordField,
  ) => EmbedSpec;
  /** Re-fetches the embedded records of these fields wherever the form shows them,
   * once they've stopped changing. What's on screen stays until the answer lands,
   * and the form's edits, expansion and selection are left as they are. */
  refreshEmbeds: (changes: readonly EmbedChange[], opts?: RemoteChange) => void;
  /** Brings every record's contextual query fields into line with the queries as
   * they stand now: new ones appear, removed ones go, renamed ones relabel. A
   * query whose Querydown has changed runs again where it's expanded, once it has
   * stopped changing, and is left to run afresh next time where it isn't. */
  syncContextualQueries: (opts?: RemoteChange) => void;
  /** Brings every record's computed column fields into line with the columns as
   * they stand now: new ones appear, removed ones go, and a renamed one keeps
   * what it had open. Their values are read again once the columns have
   * stopped changing. */
  syncComputedColumns: (opts?: RemoteChange) => void;
  /** Tells the form the database's structure has changed — a column added,
   * renamed or dropped, a link declared — so the fields it shows are no longer
   * the ones its records have. A form with nothing unsaved in it starts over,
   * reading its records again under the new structure. One with unsaved
   * changes keeps them, and what it shows, and marks itself changed
   * (`changedElsewhere`): its Refresh, or its next save, brings it up to date.
   * So does a change from another device, whatever the form holds. */
  syncSchema: (
    tables: readonly SchemaTable[],
    schemaJson: string,
    opts?: RemoteChange,
  ) => void;
  /** Expands a computed column's field onto the editor of its expression, with
   * the caret in it. (Collapsing the field, as any other, closes it.) */
  openExpressionEditor: (recordId: string, fieldKey: string) => void;
  /** Starts adding a computed column to the root record's table: a field at the
   * bottom of its fields with its name being typed, which becomes a computed
   * column once the user settles on the name (`finishAddComputed`). */
  beginAddComputed: () => void;
  cancelAddComputed: () => void;
  /** The field being added became computed column `name`: it gives way to that
   * column's field, whose editor opens — the expression being the one thing
   * the user has yet to write. */
  finishAddComputed: (name: string) => void;
  /** Asks the user to confirm removing a computed column, and drops the
   * question (whether or not they did). */
  requestRemoveComputed: (table: string, name: string) => void;
  cancelRemoveComputed: () => void;
  /** Opens the query editor under a field, on `section` (the first the field
   * offers, unless said otherwise — a contextual query's filter), with the caret
   * in it: a contextual query's, or the one for the Querydown behind a field's
   * embedded records. The field opens too, where it can, so the records are
   * there to watch change. */
  openQueryEditor: (
    recordId: string,
    field: QueryEditorField,
    section?: Section,
  ) => void;
  closeQueryEditor: (recordId: string, fieldKey: string) => void;
  /** The editor that was asked for has the caret now. */
  noteQueryEditorFocused: () => void;
  /** Hands a contextual query's records, for the record its field is on, to
   * `openContextualQuery`. */
  openContextRecords: (recordId: string, field: ContextQueryField) => void;
  /** Puts a field's label into rename mode — a contextual query's, or a computed
   * column's of the user's own, the kinds of field the user names — or takes
   * it out of it. */
  beginRename: (recordId: string, fieldKey: string) => void;
  endRename: () => void;
  /** Starts adding a contextual query to the root record's table: a field at the
   * bottom of its fields, named {@link DEFAULT_CONTEXTUAL_QUERY_NAME} and with its
   * name being typed, which becomes a contextual query once the user chooses the
   * table it lists (`finishProvisional`). */
  addProvisional: () => void;
  setProvisionalName: (name: string) => void;
  /** Puts the provisional field's name into rename mode, or takes it out. */
  setProvisionalNaming: (naming: boolean) => void;
  discardProvisional: () => void;
  /** The provisional field became contextual query `queryId`: it gives way to
   * that query's field, whose editor opens on the filter — the one thing the user
   * has to write before it runs. */
  finishProvisional: (queryId: string) => void;
  /** Asks the user to confirm removing contextual query `queryId`, and drops the
   * question (whether or not they did). */
  requestRemove: (queryId: string) => void;
  cancelRemove: () => void;

  /** The form's root element, set once it's rendered — how the model reaches the
   * DOM to move focus. */
  setRoot: (el: HTMLElement | undefined) => void;

  /** Expand/collapse a field, loading its data the first time it opens. */
  toggleField: (recordId: string, field: FormField, open?: boolean) => void;
  /** Expand/collapse a child record within a multi-record field, loading its
   * data the first time it opens. */
  toggleChild: (id: string, open?: boolean) => void;
  /** Opens a text field the user left expanded, if they did and nothing has
   * closed it in this form since. Called by its row, the only thing that knows
   * the value is cut off and so has something to expand into. */
  restoreTextField: (recordId: string, fieldKey: string) => void;
  /** Expand/collapse every item alongside this one — Ctrl+Click on a toggle. */
  toggleSiblings: (itemId: string, open: boolean) => void;

  /** Put a field into edit mode (its value becomes an input). `selectAll` marks
   * that value to be selected whole once the input mounts, rather than have the
   * caret placed at its end — set when Tabbing in from another field's editor. */
  beginEdit: (
    recordId: string,
    fieldKey: string,
    opts?: { selectAll?: boolean },
  ) => void;
  /** Puts whichever item currently holds focus into edit mode, when it's a
   * field with one to enter — the rest of the Tab-out-of-an-editor flow, once
   * {@link RecordFormActions.focusAdjacent} has moved focus to it. A no-op for
   * any other kind of item (nothing to do), or when nothing is focused. */
  beginEditAtFocused: (selectAll: boolean) => void;
  /** Take what's in the activated input as the field's value, without leaving
   * edit mode — called on every keystroke, so the form (and its modification
   * stars) track what the user is typing as they type it. */
  editValue: (recordId: string, column: string, value: string) => void;
  /** Leave edit mode, keeping `value` as the field's current (in-memory) value —
   * which stays in memory until {@link RecordFormActions.save}. An empty string
   * is stored as NULL, unless the column is non-nullable text — the one kind of
   * field an empty string is itself a legitimate value for. */
  commitEdit: (recordId: string, column: string, value: string) => void;

  /** Turn autocomplete mode on or off for the value in edit mode, when it can
   * have it (`selectCanAutocomplete`). Leaving edit mode turns it off as well. */
  toggleAutocomplete: () => void;
  /** Turn autocomplete mode off, staying in edit mode. */
  closeAutocomplete: () => void;
  /** The values `field`'s column holds across every record of its table that
   * match what's typed, as autocomplete offers them. */
  searchValues: (
    recordId: string,
    field: PrimitiveField,
    search: string,
  ) => Promise<readonly ValueSuggestion[]>;

  /** Write everything the user has changed to the database, in one DML request:
   * every edited value, every record created, every record removed. On success
   * the form stays open on what it just saved; on failure it keeps the changes
   * and reports why (see `FormState.saveError`). */
  save: () => Promise<void>;

  /** Discard every unsaved change — every edited value, every record created
   * or removed — and reload the record as it stands in the database. The
   * toolbar's "Reset" button, live only while `selectFormModified` is true. */
  reset: () => void;

  /** Register a rendered row's capabilities (call `unregisterItem` on cleanup). */
  registerItem: (itemId: string, handle: ItemHandle) => void;
  unregisterItem: (itemId: string) => void;

  /** Record that an item took focus (called from its `focus` event). */
  noteFocus: (itemId: string) => void;
  /** Record that focus left the form entirely. */
  noteBlur: () => void;
  /** Move focus to one item, or one item along. */
  focusItem: (itemId: string) => void;
  focusAdjacent: (forward: boolean) => boolean;
  /** Move focus to the first item (the `record.focus` command), whatever has
   * focus now. False when the form has no items on screen yet. */
  focusFirst: () => boolean;

  /** Click an embedded record, with the modifiers that make it a range or a
   * toggle — the result-row selection gestures, within one list. */
  clickEmbedded: (
    itemId: string,
    mods: { shift: boolean; ctrl: boolean },
  ) => void;
  clearSelection: () => void;

  /** "Selection: Expand/Collapse nested items" over the selection, or over the
   * focused item when nothing is selected. */
  expandSelection: (open: boolean) => void;
  /** "Selection: Delete", likewise. */
  deleteSelection: () => void;
  /** Collapse every expanded field and record in the form, at every depth.
   * Nothing is unloaded: opening one again shows what it held. */
  collapseAll: () => void;

  /** Clear a field — in the form only, until it's saved. A primitive or scalar
   * link goes to NULL (a scalar link dropping the record it pointed at with it);
   * a multi-record field drops every record under it. */
  clearField: (recordId: string, field: FormField) => void;
  /** Upload `content` into attachment field `fieldKey`, starting now: the field
   * shows the upload's progress, and once it lands, holds the new attachment's
   * id as an unsaved edit, on every record the node stands for. Discarding the
   * form leaves the attachment for collection (spec §9). A refused upload leaves
   * the value as it was and says why under the field. Replaces an upload
   * already under way there. */
  uploadAttachment: (recordId: string, fieldKey: string, content: Blob) => void;
  /** Stop an upload into attachment field `fieldKey`, leaving its value. */
  cancelUpload: (recordId: string, fieldKey: string) => void;
  /** Dismiss why an upload into attachment field `fieldKey` was refused. */
  dismissUploadError: (recordId: string, fieldKey: string) => void;
  /** Drop one record from a multi-record field, likewise ephemerally. */
  removeChild: (
    recordId: string,
    field: MultiRecordField,
    childRecordId: string,
  ) => void;
  /** Drop several at once — what a context menu raised on a selection does. */
  removeChildren: (
    recordId: string,
    field: MultiRecordField,
    childRecordIds: readonly string[],
  ) => void;

  /** Scaffold a new record within a multi-record field: it goes in at the top of
   * the list (at the bottom of one kept in order), expanded, with its first
   * editable field activated so the user can type straight into it — or, when
   * its first field is a required link, the record picker open on that. A record can only be filed under one parent, so on
   * several base records this scaffolds one apiece — a single row saying the
   * same thing about each of them. */
  addChild: (recordId: string, field: MultiRecordField) => void;
  /** Moves records of a multi-record field kept in order (`ordered`) to gap
   * `gap` of its list (0 before the first record, the list's length after the
   * last), in the order they were in — renumbering their `order`, in the form
   * only until it's saved. Returns whether anything moved. */
  reorderChildren: (
    recordId: string,
    field: MultiRecordField,
    ids: readonly string[],
    gap: number,
  ) => boolean;
  /** Hand the records under a multi-record field to `openRecords`, as a query
   * with the same filter, sort and preview columns the field lists them with —
   * the records of every base record the form is on, as the rows they are
   * rather than the rows the form collapses them into. The records as the
   * database holds them, not as the form has them: a query can't see unsaved
   * changes. A no-op for records with no id of their own yet. The tab is named
   * for the field's table and, on a single record, a text that describes it
   * (`childRecordsTabName`). */
  openChildRecords: (recordId: string, field: MultiRecordField) => void;
  /** Scaffold a new record for a scalar linked record field to point at, in
   * place of whatever it pointed at before. `seed` fills in its first text
   * field — the record picker hands over what the user had searched for, on the
   * grounds that a record they looked for and didn't find is a fair first draft
   * of the one they're about to write. */
  addLinkedRecord: (
    recordId: string,
    field: ScalarLinkField,
    seed?: string,
  ) => void;

  /** Open a context menu on part of the form (one at a time), and close it. */
  openMenu: (menu: FormMenu) => void;
  closeMenu: () => void;

  /** Open the modal record picker on a scalar linked record field, and close it
   * (leaving the field as it was). `distinct` opens it on one of the distinct
   * values of a field the records disagree on instead — for
   * {@link RecordFormActions.pickDistinctRecord}, which re-points only the
   * records holding that value. */
  openPicker: (
    recordId: string,
    fieldKey: string,
    distinct?: { value: string | null },
  ) => void;
  closePicker: () => void;
  /** Point a scalar linked record field at an existing record the user chose in
   * the picker, closing it. `cells` is the preview the picker already loaded, so
   * the embedded record renders without a further request, shown as `columns`
   * say. */
  pickRecord: (
    recordId: string,
    field: ScalarLinkField,
    keyValue: string,
    cells: readonly (string | null)[],
    columns?: readonly ColumnMetadata[],
  ) => void;

  /** Take one of the values the form's records disagree on for *all* of them,
   * which is how a field they disagree on gets a value at all (see
   * {@link selectBeyondBulk}). The field stops being varied on the spot: it
   * collapses back into an ordinary one holding that value — editable, clearable
   * and savable like any other — and the distinct values it was showing go.
   *
   * Ephemeral, like every other form modification: it reaches the database when
   * the form is saved, and then for every record the form is on. */
  useValueForAll: (
    recordId: string,
    field: PrimitiveField | ScalarLinkField | AttachmentField,
    value: string | null,
  ) => void;

  /** Put one of the distinct values of a primitive field the records disagree
   * on into edit mode. The edit is to that value, wherever it's held: what the
   * user types goes into every record holding it, and only those — the others
   * keep theirs. */
  beginEditDistinct: (
    recordId: string,
    field: PrimitiveField,
    value: string | null,
  ) => void;
  /** Take what's in that value's input as the value of the records it's
   * editing, without leaving edit mode — the distinct-value counterpart of
   * {@link RecordFormActions.editValue}, called on every keystroke. */
  editDistinct: (text: string) => void;
  /** Leave that edit mode, keeping `text` as those records' value, with the
   * same NULL rule as {@link RecordFormActions.commitEdit}. The list of
   * distinct values is re-read from what the records now hold: the edited value
   * may have joined another row, or — every record now agreeing — the field may
   * be an ordinary one again, which closes onto that one value. */
  commitDistinct: (text: string) => void;
  /** Point the records holding one distinct value of a scalar linked record
   * field at a record the user chose in the picker, closing it — the
   * distinct-value counterpart of {@link RecordFormActions.pickRecord}. The
   * rest of the records keep pointing where they did. */
  pickDistinctRecord: (
    recordId: string,
    field: ScalarLinkField,
    from: string | null,
    keyValue: string,
    cells: readonly (string | null)[],
    columns?: readonly ColumnMetadata[],
  ) => void;

  /** Open the find-and-replace panel on a field (closing it on any other — there
   * is one at a time), or close it; `open` says which, rather than toggling.
   * Opened, its boxes start empty. */
  toggleFindReplace: (
    recordId: string,
    fieldKey: string,
    open?: boolean,
  ) => void;
  /** Take what's typed into the open panel's Find or Replace box. */
  editFindReplace: (box: "find" | "replace", text: string) => void;
  /** Replace every match of `finder` in the values a text field's records hold
   * with `replacement`, each record keeping whatever it holds that doesn't
   * match, and close the panel. With the same NULL rule as
   * {@link RecordFormActions.commitEdit} for a value replaced down to nothing.
   *
   * Ephemeral, like every other form modification: it reaches the database when
   * the form is saved. The field stays open on the values they now hold —
   * unless they now all hold the same one, when it closes onto that, as
   * {@link RecordFormActions.commitDistinct} does. */
  replaceInField: (
    recordId: string,
    field: PrimitiveField,
    finder: { pattern: RegExp; literal: boolean },
    replacement: string,
  ) => void;
}

/** The form for the records the sidebar points at (re-pointing it builds a new
 * one): its store, its actions, and the lifecycle the forms store drives. */
export interface RecordFormModel extends RecordFormActions {
  /** The form's own store — what `useFormState` reads and the forms store
   * subscribes to for its summary. */
  store: FormStore;
  /** Kicks off the root record's load. Idempotent: only the first call does
   * anything, so every mount of a stashed model can call it. */
  start: () => void;
  /** A fresh {@link RecordFormSummary} of the current state. */
  getSummary: () => RecordFormSummary;
  /** Called once, when the forms store drops the model: loads still in flight
   * find their tokens spent and write nothing, and the DOM registries let go. */
  dispose: () => void;
}

/** How long the Querydown behind a field's embedded records settles before they're
 * re-fetched: what the query page gives its own builder text. */
const EMBED_REFRESH_DEBOUNCE_MS = 300;

/** Where the parts of a `childRecordsQuery` row are, read off what came back. */
function childRowLayout(
  field: MultiRecordField,
  rows: RecordRows,
  columns: readonly string[],
) {
  return {
    keyColumns: field.keyColumns,
    previewWidth: previewWidthOf(rows[0], field.keyColumns, columns),
    columns,
    linkColumn: field.column,
  };
}

/** How a `childRecordsQuery`'s preview cells are shown: the part of its columns
 * they came from. */
function childPreviewColumns(
  field: MultiRecordField,
  { rows, columns: shown }: RecordResult,
  columns: readonly string[],
): readonly ColumnMetadata[] {
  const start = field.keyColumns.length;
  const width = previewWidthOf(rows[0], field.keyColumns, columns);
  return shown.slice(start, start + width);
}

/** What a row of a multi-record field shows. With no preview columns to be had,
 * the key stands in for them. */
function childEmbed(
  group: ChildGroup,
  columns: readonly ColumnMetadata[],
): EmbedNode {
  return {
    status: "loaded",
    ...embedPreview(
      group.cells,
      columns,
      (group.keys[0] ?? []).map((p) => p.value),
    ),
  };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The current moment as a timestamp column's stored text: UTC civil time,
 * `YYYY-MM-DD HH:MM:SS`, like every value the form holds — its text box shows
 * it in local time (`LOCAL_TIME_CODEC`). What a timestamp field is pre-filled
 * with when the user starts adding one. */
function formatCurrentTimestamp(): string {
  return nowUtcText();
}

/** Seeds `values` with the key columns — the part of a record we know without
 * asking the backend, and the only thing rendered while its load is in
 * flight. Every key names the same columns in the same order (they identify
 * records of one table), so the first one gives the column list. */
function seedValues(keys: readonly RecordKey[]): Record<string, ColumnValues> {
  return Object.fromEntries(
    (keys[0] ?? []).map((part, at) => [
      part.column,
      keys.map((key) => key[at]?.value ?? null),
    ]),
  );
}

/** A returned column as the form holds values — text, or NULL. */
function cellText(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export function createRecordForm(opts: RecordFormOptions): RecordFormModel {
  /** The database's structure as the form reads it: what it was made with,
   * until a change to it reaches the form (`syncSchema`). */
  const schema = { tables: opts.tables, json: opts.schemaJson };

  /** The current schema's tables, the ones contextual queries are on:
   * `contextual_query.table_name` names a table alone. */
  const contextTables = (): SchemaTable[] =>
    schema.tables.filter((t) => isCurrentSchemaTable(t.name));

  /** The contextual query fields of a record of `table` the database holds. */
  const contextFieldsOf = (table: string): ContextQueryField[] =>
    opts.contextualQueries
      ? contextFields(contextTables(), table, opts.contextualQueries.list())
      : [];

  /** The computed column fields of a record of `table` the database holds. */
  const computedFieldsOf = (table: string): ComputedField[] =>
    opts.computedColumns
      ? computedFields(schema.tables, table, opts.computedColumns.list())
      : [];

  /** A record node the form knows exists, before anything is loaded into it. */
  const recordNode = (
    table: string,
    keys: readonly RecordKey[],
    hidden: readonly string[],
    status: LoadStatus,
  ): RecordNode => ({
    table,
    keys,
    hidden,
    fields: [
      ...buildFormFields(schema.tables, table, hidden),
      ...computedFieldsOf(table),
      ...contextFieldsOf(table),
    ],
    status,
    error: null,
    values: seedValues(keys),
    original: seedValues(keys),
    counts: {},
    computed: {},
    isNew: false,
  });

  /** The key of the record a `create` form has saved: what it's on from then
   * on, Reset included. */
  let created: RecordKey | undefined;

  /** A record the form is *inventing*: no key, nothing to fetch, every field
   * empty and editable from the start. `hidden` carries the contextual filter of
   * the field it's being created under, exactly as a loaded child of that field
   * would (the column tying it to its parent isn't the user's to fill in).
   *
   * Its values are seeded NULL (bar a required timestamp's) rather than left
   * absent so the fields render as *known to be empty* — pencils and all —
   * instead of as still loading. */
  const newRecordNode = (
    table: string,
    hidden: readonly string[],
    records = 1,
  ): RecordNode => {
    const fields = buildFormFields(schema.tables, table, hidden);
    const values: Record<string, ColumnValues> = {};
    const blank: Record<string, ColumnValues> = {};
    const counts: Record<string, readonly number[]> = {};
    // One entry per record being created: one, ordinarily, and one per base
    // record when a multi-record field is being added to across several.
    const each = Array.from({ length: records }, () => null);
    for (const field of fields) {
      if (field.kind === "multiRecord") counts[field.key] = each.map(() => 0);
      else {
        blank[field.column] = [...each];
        // A required timestamp starts from now, as editing a NULL one does
        // (`beginEdit`): the record can't be inserted without one, and the
        // moment it was drafted is the likeliest value (a `play`'s `played_at`).
        values[field.column] =
          field.kind === "primitive" &&
          field.valueType === "timestamp" &&
          !field.nullable &&
          !field.readOnly
            ? each.map(formatCurrentTimestamp)
            : [...each];
      }
    }
    return {
      table,
      keys: each.map(() => []),
      hidden,
      fields,
      status: "loaded",
      error: null,
      values,
      original: blank,
      counts,
      computed: {},
      isNew: true,
    };
  };

  /** The root as the form starts out (and as Reset puts it back): the records
   * it's on, whose keys are known and whose data `start()` fetches under the
   * loading wash — or, for a form creating a record (`create`), a blank one.
   * A blank root's baseline is what it starts with, so a value the form fills
   * in itself (a required timestamp's "now") isn't an edit of the user's, and
   * the form counts as modified only once they've made one
   * (`selectFormModified`). */
  const rootNode = (): RecordNode => {
    if (created) return recordNode(opts.table, [created], [], "unloaded");
    if (!opts.create) return recordNode(opts.table, opts.keys, [], "unloaded");
    const node = newRecordNode(opts.table, []);
    return { ...node, original: node.values };
  };
  const rootState = (): FormState => ({
    ...initialFormState(),
    records: { [ROOT_ID]: rootNode() },
  });

  const store = createFormVanillaStore(rootState());
  const get = store.getState;
  const set = store.setState;

  // Per-node load tokens: only the newest load for a node may write its result.
  const tokens = new Map<string, number>();
  /** The same for a node's computed columns, which load apart from its data. */
  const computedTokens = new Map<string, number>();
  /** The pending re-read of every node's computed columns. */
  let computedRefresh: ReturnType<typeof setTimeout> | undefined;
  /** The same for embedded record previews. Kept apart from {@link tokens}
   * because a record and its preview share an id, and load independently: the
   * record behind a scalar linked record field starts loading the moment the
   * field opens — which a restored expansion does while the preview is still on
   * its way — and must not cancel the preview. */
  const embedTokens = new Map<string, number>();
  /** Fetches of records that a *save* has to delete (see
   * `loadRemovedChildren`), which is why a save waits for them. */
  const pendingRemovals = new Set<Promise<void>>();
  let tokenSeq = 0;
  /** Cancels whatever is loading for an id — the record and its preview both —
   * for a caller that has just discarded them. */
  const cancelLoads = (id: string) => {
    tokens.set(id, ++tokenSeq);
    embedTokens.set(id, ++tokenSeq);
    computedTokens.set(id, ++tokenSeq);
  };
  /** Distinguishes the records the form creates, whose ids can't come from a
   * position in a loaded list. */
  let newSeq = 0;
  let started = false;

  // What each rendered row can do to itself, and the form's root element — the
  // two non-reactive registries the keyboard commands go through.
  const items = new Map<string, ItemHandle>();
  let root: HTMLElement | undefined;
  /** Where a Shift+Click range starts. */
  let anchor: string | null = null;

  /** The pending `refreshEmbeds` of each field being edited. */
  const embedRefreshes = new Map<string, ReturnType<typeof setTimeout>>();

  /** The prelude in force (`RecordFormOptions.prelude`). */
  const prelude = () => opts.prelude?.() ?? "";
  /** `query` — one carrying a field's sorting and display, which may be the
   * user's — compiled under the prelude, so that what they wrote can use the
   * computed columns and the rest it defines. */
  const underPrelude = (query: RecordQuery) =>
    underDefinitions(query, prelude());

  /** The preview columns for a table are the same every time, so the (pure)
   * generation runs once per table + contextual filter. */
  const specs = new Map<string, EmbedSpec>();
  const specFor = (table: string, contextColumn?: string): EmbedSpec => {
    const cacheKey = `${table} ${contextColumn ?? ""}`;
    let spec = specs.get(cacheKey);
    if (!spec) {
      spec = embedSpec(schema.tables, table, contextColumn);
      specs.set(cacheKey, spec);
    }
    return spec;
  };

  /** A field's spec as generated: a multi-record field's records all point at the
   * one record, which is the context they're previewed in. */
  const generatedSpec = (
    field: ScalarLinkField | MultiRecordField,
  ): EmbedSpec =>
    specFor(
      field.table,
      field.kind === "multiRecord" ? field.column : undefined,
    );

  /** A field's spec as the user has customized it. Customization belongs to the
   * table the field is on, so every form on that table agrees. */
  const fieldSpec = (
    recordId: string,
    field: ScalarLinkField | MultiRecordField,
  ): EmbedSpec =>
    customizedSpec(
      generatedSpec(field),
      opts.fieldMetadata?.()[get().records[recordId]?.table ?? ""]?.[
        fieldRefKey(fieldRef(field))
      ],
    );

  // ── Writes ─────────────────────────────────────────────────────────────────
  //
  // These merge into an existing node only, and skip an absent one: a load that
  // lands after `reset()` must not conjure a partial node, which `planSave`
  // would then trip over. Every caller writes a node it created first.

  const patchRecord = (id: string, patch: Partial<RecordNode>) =>
    set((s) => {
      const node = s.records[id];
      if (node) Object.assign(node, castDraft(patch));
    });

  const patchList = (id: string, patch: Partial<ListNode>) =>
    set((s) => {
      const list = s.lists[id];
      if (list) Object.assign(list, patch);
    });

  const setEmbed = (id: string, embed: EmbedNode) =>
    set((s) => {
      s.embeds[id] = castDraft(embed);
    });

  const addRecord = (
    id: string,
    table: string,
    keys: readonly RecordKey[],
    hidden: readonly string[],
    status: LoadStatus,
  ) =>
    set((s) => {
      s.records[id] = castDraft(recordNode(table, keys, hidden, status));
    });

  /** Creates a record the form is *inventing* (`newRecordNode`) under `id`. */
  const addNewRecord = (
    id: string,
    table: string,
    hidden: readonly string[],
    records = 1,
  ) =>
    set((s) => {
      s.records[id] = castDraft(newRecordNode(table, hidden, records));
    });

  // ── Values, across the records a node stands for ───────────────────────────

  /** Writes one value into a column of *every* record a node stands for — which
   * is what every edit does, the form only ever offering to edit a column whose
   * records already agree. */
  const setColumn = (recordId: string, column: string, value: string | null) =>
    set((s) => {
      const n = s.records[recordId];
      if (n) n.values[column] = n.keys.map(() => value);
    });

  /** Writes one value into a column of *some* of the records a node stands for —
   * those at `indices`, the ones holding a distinct value of a column they
   * disagree on that the user is editing. */
  const setColumnAt = (
    recordId: string,
    column: string,
    indices: readonly number[],
    value: string | null,
  ) =>
    set((s) => {
      const n = s.records[recordId];
      const values = n?.values[column];
      if (!n || !values) return;
      const next = [...values];
      for (const i of indices) next[i] = value;
      n.values[column] = next;
    });

  /** What a finished edit stores for the text left in its input: an empty
   * string is NULL, unless the column is non-nullable text — the one kind of
   * field an empty string is itself a legitimate value for. */
  const storedValue = (
    recordId: string,
    column: string,
    text: string,
  ): string | null => {
    const field = get().records[recordId]?.fields.find(
      (f) =>
        (f.kind === "primitive" || f.kind === "scalarLink") &&
        f.column === column,
    );
    const nonNullableText =
      field?.kind === "primitive" &&
      field.valueType === "text" &&
      !field.nullable;
    return text === "" && !nonNullableText ? null : text;
  };

  /** Likewise for a multi-record field's related-record count, which the form
   * keeps in step with the records it holds under that field. */
  const setCount = (recordId: string, fieldKey: string, count: number) =>
    set((s) => {
      const n = s.records[recordId];
      if (n) n.counts[fieldKey] = n.keys.map(() => count);
    });

  /** Likewise, when the records hold *different* numbers of related records —
   * which is what the field's badge reads as a range. */
  const setCounts = (
    recordId: string,
    fieldKey: string,
    counts: readonly number[],
  ) =>
    set((s) => {
      const n = s.records[recordId];
      if (n) n.counts[fieldKey] = [...counts];
    });

  /** The ids of the records a node stands for — what the records under its
   * multi-record fields point back at. Every inferred link points at
   * `<table>.id`, so that, not the node's key (which may be composite), is the
   * value. A record with no id of its own (one the form is creating) has no
   * children to find, and drops out. */
  const parentValues = (recordId: string): string[] =>
    (get().records[recordId]?.values["id"] ?? []).filter(
      (value): value is string => (value ?? "") !== "",
    );

  /** Every column of a table, as introspection gives them — what a child list's
   * query carries so its records can be compared with each other. */
  const columnsOf = (table: string): string[] =>
    schema.tables.find((t) => t.name === table)?.columns.map((c) => c.name) ??
    [];

  /** Brings a multi-record field's counts back in line with the rows its list
   * holds — one count per record the node stands for, which is what the field's
   * badge reads. Every row knows which base record each of its records hangs
   * off (the link column it was loaded with), so this is a tally rather than
   * another query.
   *
   * A row the form is *creating* has no link value yet: it was scaffolded with
   * one record per base record, in that order, so its records are counted by
   * position instead. */
  /** Moves a multi-record field's count by `delta` for every record the node
   * stands for — what adding to a list that hasn't arrived yet does, there
   * being nothing to tally until it has. */
  const bumpCounts = (recordId: string, fieldKey: string, delta: number) => {
    const node = get().records[recordId];
    if (!node) return;
    setCounts(
      recordId,
      fieldKey,
      node.keys.map((_, i) =>
        Math.max(0, (node.counts[fieldKey]?.[i] ?? 0) + delta),
      ),
    );
  };

  const recountField = (recordId: string, field: MultiRecordField) => {
    const s = get();
    const node = s.records[recordId];
    const list = s.lists[listId(recordId, field.key)];
    // A list still on its way holds none of the rows it is about to: what the
    // field's own load reported is all there is to go on until it lands (which
    // is what `bumpCounts` is for).
    if (!node || list?.status !== "loaded") return;
    const parents = node.keys.map((_, i) => node.values["id"]?.[i] ?? null);
    const counts = node.keys.map(() => 0);
    for (const child of list.childIds) {
      const row = s.records[child];
      if (!row) continue;
      if (row.isNew) {
        row.keys.forEach((_, i) => {
          if (i < counts.length) counts[i] += 1;
        });
      } else {
        for (const link of row.values[field.column] ?? []) {
          const i = parents.indexOf(link);
          if (i !== -1) counts[i] += 1;
        }
      }
    }
    setCounts(recordId, field.key, counts);
  };

  const beyondBulk = (recordId: string, field: FormField): boolean =>
    selectBeyondBulk(get(), recordId, field);

  /** The first field of a record the user can type into — where the caret goes
   * when a new record is scaffolded. Skips the table's primary key, which the
   * database issues rather than the user. `preferText` picks the first *text*
   * field instead, which is where a seed value goes: prose is the only kind of
   * field a search box's contents are a plausible draft of. */
  const firstEditableField = (
    recordId: string,
    preferText = false,
  ): FormField | undefined => {
    const node = get().records[recordId];
    if (!node) return undefined;
    const table = schema.tables.find((t) => t.name === node.table);
    const pk = table ? primaryKey(table) : undefined;
    const editable = node.fields.filter(
      (field) => field.kind === "primitive" && field.column !== pk,
    );
    const text = editable.find(
      (field) => field.kind === "primitive" && field.valueType === "text",
    );
    return (preferText ? text : undefined) ?? editable[0];
  };

  /** The field a record's form shows first, as the user has arranged its
   * table's fields. */
  const firstShownField = (recordId: string): FormField | undefined => {
    const node = get().records[recordId];
    if (!node) return undefined;
    const shown = node.fields.filter(
      (field) =>
        !(
          (field.kind === "primitive" ||
            field.kind === "scalarLink" ||
            field.kind === "attachment") &&
          node.concealed?.includes(field.column)
        ),
    );
    const metadata = opts.fieldMetadata?.()[node.table] ?? NO_TABLE_METADATA;
    return arrangeFields(shown, metadata, false)[0];
  };

  /** Puts the caret in a newly scaffolded record's first editable field, so the
   * user can begin typing immediately, optionally with `seed` already in it. The
   * input focuses itself as it mounts, so this holds whether or not the row is
   * on screen yet (a list still loading shows its placeholders first). */
  const activateNewRecord = (recordId: string, seed?: string) => {
    const field = firstEditableField(recordId, seed !== undefined);
    if (!field) return;
    if (seed !== undefined && field.kind === "primitive") {
      setColumn(recordId, field.column, seed);
    }
    set((s) => {
      s.editing = fieldItemId(recordId, field.key);
    });
  };

  /** Starts the user on a record the form has just scaffolded: choosing what it
   * links to when its first field is a link it can't be saved without (a
   * track's new tag, say), and otherwise typing into its first editable field. */
  const beginNew = (recordId: string) => {
    const first = firstShownField(recordId);
    if (first?.kind === "scalarLink" && !first.nullable) {
      model.openPicker(recordId, first.key);
    } else {
      activateNewRecord(recordId);
    }
  };

  // ── Loading ────────────────────────────────────────────────────────────────

  /** Loads the preview behind one embedded record: the columns that identify it
   * at a glance, for the single record `key` identifies. Used for a scalar
   * linked record field, whose id arrives with its parent's data (a multi-record
   * field's children come with their previews already attached), and for a
   * record that has just been saved into either.
   *
   * `spec` is that of the field the record is in — which is what keeps a freshly
   * saved record looking like the siblings it sits among.
   *
   * With no preview columns to be had, the key stands in for them rather than
   * leaving the widget blank. */
  const loadEmbed = async (
    id: string,
    table: string,
    key: RecordKey,
    spec: EmbedSpec,
  ) => {
    const keyCells = key.map((p) => p.value);
    if (spec.display.length === 0) {
      setEmbed(id, { status: "loaded", cells: keyCells });
      return;
    }
    const token = ++tokenSeq;
    embedTokens.set(id, token);
    setEmbed(id, { status: "loading", cells: [] });
    try {
      const { rows, columns } = await runDisplayQuery(
        underPrelude(embeddedRecordQuery(schema.tables, table, key, spec)),
        schema.json,
      );
      if (embedTokens.get(id) !== token) return;
      setEmbed(id, {
        status: "loaded",
        ...embedPreview(rows[0] ?? [], columns, keyCells),
      });
    } catch (err) {
      if (embedTokens.get(id) !== token) return;
      console.error("embedded record preview failed", errorMessage(err));
      setEmbed(id, { status: "error", cells: keyCells });
    }
  };

  /** Kicks off the preview of every scalar linked record field of a record whose
   * own data has just landed — the ids they point at are known now, and the spec
   * has these load on their own rather than waiting for an expansion. A field
   * whose records point at *different* records has no one preview to show. */
  const loadScalarEmbeds = (recordId: string) => {
    const s = get();
    const node = s.records[recordId];
    if (!node) return;
    for (const field of node.fields) {
      if (field.kind !== "scalarLink") continue;
      const value = selectSharedValue(s, recordId, field.column);
      if (!isShared(value) || value == null || value === "") continue;
      const id = scalarChildId(recordId, field.key);
      // A record already loading in full — the one a join table's record
      // opened onto — shares the id, and its load mustn't be superseded.
      if (s.embeds[id] || s.records[id]) continue;
      void loadEmbed(
        id,
        field.table,
        [{ column: field.keyColumn, value }],
        fieldSpec(recordId, field),
      );
    }
  };

  /** Loads a node's own data — every field's value, every referencing field's
   * count, for every record it stands for — in one query, and folds it in
   * positionally (the query's display columns are the node's key columns, then
   * one per field, in order).
   *
   * The rows come back in the database's own order, so each is matched to its
   * record by the key columns the query carries for exactly that purpose. A
   * record with no row is one that isn't in the database any more, which is a
   * form that can't be trusted to edit anything — so it's reported rather than
   * quietly left out. */
  const loadRecord = async (id: string) => {
    const node = get().records[id];
    if (!node || node.status === "loading") return;
    // A contextual query's field is no part of the record's own data, nor is
    // a computed column's.
    const data = node.fields.filter(isDataField);
    if (data.length === 0) {
      patchRecord(id, { status: "loaded" });
      void loadComputed(id);
      return;
    }
    const keys = node.keys;
    const keyWidth = keys[0]?.length ?? 0;
    const token = ++tokenSeq;
    tokens.set(id, token);
    patchRecord(id, { status: "loading", error: null });
    try {
      const rows = await runRecordQuery(
        recordDataQuery(schema.tables, node.table, data, keys),
        schema.json,
      );
      if (tokens.get(id) !== token) return;
      const byKey = new Map(
        rows.map((row) => [keySignature(row.slice(0, keyWidth)), row]),
      );
      const matched = keys.map((key) =>
        byKey.get(keySignature(key.map((part) => part.value))),
      );
      if (matched.some((row) => row === undefined)) {
        patchRecord(id, {
          status: "error",
          error:
            keys.length === 1
              ? "This record no longer exists."
              : "Some of these records no longer exist.",
        });
        return;
      }
      set((s) => {
        const n = s.records[id];
        if (!n) return;
        data.forEach((field, i) => {
          const cells = matched.map((row) => row?.[keyWidth + i] ?? null);
          if (field.kind === "multiRecord") {
            n.counts[field.key] = cells.map((c) => Number(c ?? 0) || 0);
          } else {
            // A value changed before the record was opened — a row dragged to
            // a new place in its list — stays changed.
            const was = n.values[field.column];
            const base = n.original[field.column];
            const edited =
              was !== undefined &&
              base !== undefined &&
              was.some((value, i) => value !== base[i]);
            if (!edited) n.values[field.column] = cells;
            n.original[field.column] = [...cells];
          }
        });
        n.status = "loaded";
      });
      loadScalarEmbeds(id);
      void loadComputed(id);
      void loadAttachmentRecords(id);
      restoreFields(id);
    } catch (err) {
      if (tokens.get(id) !== token) return;
      patchRecord(id, { status: "error", error: errorMessage(err) });
    }
  };

  /** Reads the records of the attachments a node's attachment fields hold
   * that the form hasn't read yet, all in one request. An id with no record
   * is noted as one (`null`), which the field shows as missing. A read that
   * fails leaves them unread, and the fields show what they can without. */
  const loadAttachmentRecords = async (id: string) => {
    const source = opts.attachments;
    const node = get().records[id];
    if (!source || !node) return;
    const known = get().attachments;
    const ids = new Set<string>();
    for (const field of node.fields) {
      if (field.kind !== "attachment") continue;
      for (const value of node.values[field.column] ?? []) {
        if (value != null && value !== "" && !(value in known)) ids.add(value);
      }
    }
    if (ids.size === 0) return;
    try {
      const rows = await source.load([...ids]);
      set((s) => {
        for (const attachment of ids) {
          // An upload's answer may have landed meanwhile; it's as fresh.
          if (attachment in s.attachments) continue;
          s.attachments[attachment] = rows.get(attachment) ?? null;
        }
      });
    } catch {
      // Unread, the field still shows that it holds an attachment.
    }
  };

  /** The upload under way into each attachment field, by field item id: how
   * it's cancelled. Kept here rather than in state, being no value. */
  const uploads = new Map<string, AbortController>();
  const abortUploads = () => {
    for (const controller of uploads.values()) controller.abort();
    uploads.clear();
  };

  /** Reads what a node's computed columns come to for its records, in a query
   * of their own under the prelude that defines them — apart from the node's
   * data, so that an expression that won't run costs its own field and nothing
   * else. What a field showed stays until the new answer lands.
   *
   * One query reads them all. Should it fail, each is read by itself, and the
   * ones at fault say why. A column with no expression yet defines nothing, and
   * reads as empty without being asked for. */
  const loadComputed = async (id: string) => {
    const node = get().records[id];
    const source = opts.computedColumns;
    const keys = node?.keys ?? [];
    const keyColumns = (keys[0] ?? []).map((part) => part.column);
    if (!node || !source || node.isNew || keyColumns.length === 0) return;
    const fields = node.fields.filter((f) => f.kind === "computed");
    if (fields.length === 0) return;
    const token = ++tokenSeq;
    computedTokens.set(id, token);

    const columns = tableComputedColumns(node.table, source.list());
    const defined = fields.filter((field) =>
      hasExpression(columns.find((c) => c.name === field.name)?.expression),
    );
    set((s) => {
      const n = s.records[id];
      if (!n) return;
      for (const field of fields) {
        n.computed[field.key] = defined.includes(field)
          ? {
              status: "loading",
              values: n.computed[field.key]?.values,
              error: null,
            }
          : { status: "loaded", values: keys.map(() => null), error: null };
      }
    });
    if (defined.length === 0) return;

    const definitions = prelude();
    /** The values of `asked`, one list per field, each index-aligned to the
     * node's keys — as the query shows them, since they're only ever read: a
     * timestamp, say, in local time rather than as its stored UTC text. */
    const read = async (asked: readonly ComputedField[]) => {
      const { rows, columns: shown } = await runDisplayQuery(
        {
          base: node.table,
          filter: keyConditions(schema.tables, node.table, keys),
          sort: "",
          display: computedDisplay(
            keyColumns,
            asked.map((field) => field.name),
          ),
          definitions,
        },
        schema.json,
      );
      const byKey = new Map(
        rows.map((row) => [keySignature(row.slice(0, keyColumns.length)), row]),
      );
      const matched = keys.map((key) =>
        byKey.get(keySignature(key.map((part) => part.value))),
      );
      return asked.map((_, i) => {
        const at = keyColumns.length + i;
        const meta = shown[at] ?? defaultColumnMetadata();
        return matched.map((row) => {
          const cell = row?.[at] ?? null;
          return cell === null ? null : displayText(meta, cell);
        });
      });
    };
    const write = (field: ComputedField, result: ComputedValues) => {
      if (computedTokens.get(id) !== token) return;
      set((s) => {
        const n = s.records[id];
        // A column that has gone in the meantime has no field to show it.
        if (n?.fields.some((f) => f.key === field.key)) {
          n.computed[field.key] = castDraft(result);
        }
      });
    };
    const loaded = (values: ColumnValues): ComputedValues => ({
      status: "loaded",
      values,
      error: null,
    });
    try {
      const values = await read(defined);
      defined.forEach((field, i) => write(field, loaded(values[i])));
    } catch {
      await Promise.all(
        defined.map(async (field) => {
          try {
            write(field, loaded((await read([field]))[0]));
          } catch (err) {
            write(field, {
              status: "error",
              values: undefined,
              error: compileErrorReason(err) ?? errorMessage(err),
            });
          }
        }),
      );
    }
  };

  /** Notes that something the form shows changed on another device. */
  const markChangedElsewhere = () => {
    if (!get().changedElsewhere) set({ changedElsewhere: true });
  };

  /** Whether any record in the form has contextual query `queryId`'s field. */
  const showsContextQuery = (queryId: string) =>
    Object.values(get().records).some((node) =>
      node.fields.some(
        (f) => f.kind === "contextQuery" && f.queryId === queryId,
      ),
    );

  /** Each table's computed column rows, as the form's computed values were
   * last read under, so a change from another device can tell whether it
   * touched a table the form shows. */
  const computedRowsSeen = new Map<string, string>();
  /** Notes the computed column rows of every table the form shows, and
   * returns the tables whose rows have changed since last noted. */
  const noteComputedRows = (): Set<string> => {
    const rows = opts.computedColumns?.list() ?? [];
    const changed = new Set<string>();
    for (const node of Object.values(get().records)) {
      const now = JSON.stringify(
        rows.filter((r) => rowTable(r) === node.table),
      );
      const before = computedRowsSeen.get(node.table);
      if (before !== undefined && before !== now) changed.add(node.table);
      computedRowsSeen.set(node.table, now);
    }
    return changed;
  };

  /** Reads every loaded node's computed columns again: what any of them
   * computes may have changed with what the form just saved, or with the
   * columns themselves. */
  const reloadComputed = () => {
    for (const [id, node] of Object.entries(get().records)) {
      if (node.status === "loaded") void loadComputed(id);
    }
  };

  /** The rows behind a multi-record field, under the prelude. Those of a field
   * whose customization won't run — the schema has moved on, it was saved
   * half-written, or the prelude it leans on won't compile — are fetched as
   * generated instead, and without the prelude, since the list is the only way
   * to its records: the editor it was written in is where that shows. What's
   * generated reads real columns only, so it needs no prelude. */
  const fetchChildRows = async (
    field: MultiRecordField,
    parents: readonly string[],
    spec: EmbedSpec,
    columns: readonly string[],
  ): Promise<RecordResult> => {
    const query = (s: EmbedSpec) =>
      childRecordsQuery(field, parents, s, columns);
    try {
      return await runDisplayQuery(underPrelude(query(spec)), schema.json);
    } catch (err) {
      const generated = generatedSpec(field);
      if (spec === generated && prelude().trim() === "") throw err;
      console.error("customized child records failed", errorMessage(err));
      return runDisplayQuery(query(generated), schema.json);
    }
  };

  /** Makes the node and preview of one row of a multi-record field, within a
   * write. The column tying each of the row's records to its own base record is
   * hidden inside the child's own form (spec: "Progressive expansion"), so nothing
   * will ever load it — and the row needs it, to say how many records each base
   * record has. It's seeded from the load instead. */
  const writeChild = (
    s: Draft<FormState>,
    child: string,
    field: MultiRecordField,
    group: ChildGroup,
    previewColumns: readonly ColumnMetadata[],
  ) => {
    const node = recordNode(
      field.table,
      group.keys,
      [field.column],
      "unloaded",
    );
    node.values[field.column] = [...group.links];
    node.original[field.column] = [...group.links];
    // So are the columns the row itself needs before the record is opened: its
    // place in an ordered list, and the record a join table's stands for.
    for (const column of rowColumns(field)) {
      const value = group.values[column] ?? null;
      node.values[column] = group.keys.map(() => value);
      node.original[column] = group.keys.map(() => value);
    }
    s.records[child] = castDraft({ ...node, ...childTraits(field) });
    s.embeds[child] = castDraft(childEmbed(group, previewColumns));
  };

  /** The columns of a multi-record field's records that its rows read without
   * opening them (see `writeChild`). */
  const rowColumns = (field: MultiRecordField): string[] => [
    ...(field.ordered ? [ORDER_COLUMN] : []),
    ...(field.join ? [field.join.column] : []),
  ];

  /** What a record of a multi-record field takes from the field: the `order` it
   * doesn't show, and the record a join table's stands for. */
  const childTraits = (
    field: MultiRecordField,
  ): Pick<RecordNode, "concealed" | "join"> => ({
    ...(field.ordered ? { concealed: [ORDER_COLUMN] } : {}),
    ...(field.join ? { join: field.join } : {}),
  });

  /** A child's `order`, as the list sorts by it. */
  const orderOf = (s: FormState, child: string): string | null =>
    s.records[child]?.values[ORDER_COLUMN]?.[0] ?? null;

  /** Gives every record the form is creating in an ordered list, and that has
   * no place in it yet, the next place at its end — what a record added before
   * the list had arrived waits for. */
  const numberCreated = (recordId: string, field: MultiRecordField) => {
    if (!field.ordered) return;
    const s = get();
    const childIds = s.lists[listId(recordId, field.key)]?.childIds ?? [];
    const values = childIds.map((child) => orderOf(s, child));
    childIds.forEach((child, i) => {
      if (!s.records[child]?.isNew || values[i] !== null) return;
      values[i] = nextOrder(values);
      setColumn(child, ORDER_COLUMN, values[i]);
    });
  };

  /** Loads the records behind a multi-record field: one query for all of them,
   * across every base record the form is on, carrying each record's key, the
   * preview its embedded record shows and every column of its table — so the
   * list renders in full from a single request.
   *
   * Those records become the field's *rows* by grouping (`childGroups.ts`): one
   * row per thing said, however many of the base records say it. Each row is
   * otherwise unloaded until the user expands it. */
  const loadChildren = async (
    recordId: string,
    field: MultiRecordField,
    parents: readonly string[],
  ) => {
    const id = listId(recordId, field.key);
    const token = ++tokenSeq;
    tokens.set(id, token);
    patchList(id, { status: "loading", error: null });
    try {
      const columns = columnsOf(field.table);
      const result = await fetchChildRows(
        field,
        parents,
        fieldSpec(recordId, field),
        columns,
      );
      if (tokens.get(id) !== token) return;
      const { rows } = result;
      const groups = groupChildRows(rows, childRowLayout(field, rows, columns));
      const previewColumns = childPreviewColumns(field, result, columns);
      // One write for the whole list, rather than one per row.
      set((s) => {
        const childIds: string[] = [];
        groups.forEach((group, index) => {
          const child = childId(id, index);
          writeChild(s, child, field, group, previewColumns);
          childIds.push(child);
        });
        const list = s.lists[id];
        if (!list) return;
        // A record the user began creating before the list arrived belongs to
        // the list too — it keeps its place at the top rather than being
        // overwritten by what came back.
        const created = list.childIds.filter(
          (child) => s.records[child]?.isNew,
        );
        list.status = "loaded";
        // In a list kept in order, it goes at the end instead, as every record
        // added to one does — and the list is in that order, whatever it's
        // sorted by for show elsewhere.
        list.childIds = field.ordered
          ? [...sortByOrder(childIds, (child) => orderOf(s, child)), ...created]
          : [...created, ...childIds];
      });
      numberCreated(recordId, field);
      // What came back may be fewer records than the counts said (a base record
      // the field is empty for), or more rows than one apiece.
      recountField(recordId, field);
      restoreChildren(id);
    } catch (err) {
      if (tokens.get(id) !== token) return;
      patchList(id, { status: "error", error: errorMessage(err) });
    }
  };

  /** Applies a change to what a multi-record field's records show, or the order
   * they show in, to a list already on screen. Those rows may be holding edits, an
   * expansion or a selection, and all of that is keyed on their ids, so the rows
   * keep their ids and take on their new previews and places: a reload would hand
   * them out afresh, by position.
   *
   * A record the user has removed stays removed, and one they're creating stays at
   * the top. One the query didn't find, deleted elsewhere since it was listed, stays
   * at the bottom, in case it's holding edits. One the list hadn't heard of takes a
   * new row. */
  const refreshChildren = async (
    recordId: string,
    field: MultiRecordField,
    parents: readonly string[],
  ) => {
    const id = listId(recordId, field.key);
    const token = ++tokenSeq;
    tokens.set(id, token);
    const columns = columnsOf(field.table);
    const result = await runDisplayQuery(
      underPrelude(
        childRecordsQuery(field, parents, fieldSpec(recordId, field), columns),
      ),
      schema.json,
    );
    if (tokens.get(id) !== token) return;
    const { rows } = result;
    const groups = groupChildRows(rows, childRowLayout(field, rows, columns));
    const previewColumns = childPreviewColumns(field, result, columns);
    set((s) => {
      const list = s.lists[id];
      if (!list) return;
      const signatureOf = (key: RecordKey | undefined) =>
        keySignature((key ?? []).map((part) => part.value));
      const held = new Map<string, string>();
      for (const child of list.childIds) {
        for (const key of s.records[child]?.keys ?? []) {
          held.set(signatureOf(key), child);
        }
      }
      const removed = new Set(
        list.removed.flatMap((child) =>
          (s.records[child]?.keys ?? []).map((key) => signatureOf(key)),
        ),
      );
      let next = list.childIds.length;
      const placed: string[] = [];
      for (const group of groups) {
        const signature = signatureOf(group.keys[0]);
        if (removed.has(signature)) continue;
        let child = held.get(signature);
        if (child !== undefined) {
          s.embeds[child] = castDraft(childEmbed(group, previewColumns));
        } else {
          while (s.records[childId(id, next)]) next++;
          child = childId(id, next);
          writeChild(s, child, field, group, previewColumns);
        }
        placed.push(child);
      }
      const childIds = [
        ...list.childIds.filter((child) => s.records[child]?.isNew),
        ...placed,
        ...list.childIds.filter(
          (child) => !s.records[child]?.isNew && !placed.includes(child),
        ),
      ];
      // A list kept in order stays in the order the user has it in.
      list.childIds = field.ordered
        ? sortByOrder(childIds, (child) => orderOf(s, child))
        : childIds;
    });
    recountField(recordId, field);
  };

  /** Applies a change to what a scalar linked record field shows: to the embedded
   * record it has, or, when its records disagree, the one each value has. */
  const refreshScalarEmbeds = async (
    recordId: string,
    field: ScalarLinkField,
  ) => {
    const s = get();
    const shared = selectSharedValue(s, recordId, field.column);
    const values = isShared(shared)
      ? [shared]
      : distinctValues(s.records[recordId]?.values[field.column]).map(
          ({ value }) => value,
        );
    const spec = fieldSpec(recordId, field);
    await Promise.all(
      values.flatMap((value) => {
        if (value == null || value === "") return [];
        const id = isShared(shared)
          ? scalarChildId(recordId, field.key)
          : variedChildId(recordId, field.key, value);
        // A record being created has no values to preview, nor any to fetch.
        if (!s.embeds[id] || s.records[id]?.isNew) return [];
        return [refreshEmbed(id, field.table, field.keyColumn, value, spec)];
      }),
    );
  };

  /** Re-fetches one embedded record, leaving what it shows in place until the
   * answer lands. A failure is left for the caller to report, and what's there
   * stays on screen — unless nothing is, when the key stands in. */
  const refreshEmbed = async (
    id: string,
    table: string,
    keyColumn: string,
    value: string,
    spec: EmbedSpec,
  ) => {
    const token = ++tokenSeq;
    embedTokens.set(id, token);
    const key = [{ column: keyColumn, value }];
    if (spec.display.length === 0) {
      setEmbed(id, { status: "loaded", cells: [value] });
      return;
    }
    try {
      const { rows, columns } = await runDisplayQuery(
        underPrelude(embeddedRecordQuery(schema.tables, table, key, spec)),
        schema.json,
      );
      if (embedTokens.get(id) !== token) return;
      setEmbed(id, {
        status: "loaded",
        ...embedPreview(rows[0] ?? [], columns, [value]),
      });
    } catch (err) {
      if (embedTokens.get(id) !== token) return;
      if (get().embeds[id]?.status !== "loaded") {
        setEmbed(id, { status: "error", cells: [value] });
      }
      throw err;
    }
  };

  /** Brings one field's embedded records into line with its customization, noting
   * whether the database took it. Querydown that won't compile is no news: the
   * editor it's being written in is already saying so. */
  const refreshField = async (
    recordId: string,
    field: ScalarLinkField | MultiRecordField,
  ) => {
    const itemId = fieldItemId(recordId, field.key);
    const token = ++tokenSeq;
    tokens.set(itemId, token);
    let error: string | null = null;
    try {
      if (field.kind === "scalarLink") {
        await refreshScalarEmbeds(recordId, field);
      } else {
        const list = get().lists[listId(recordId, field.key)];
        const parents = parentValues(recordId);
        if (list && parents.length > 0) {
          // A list with nothing on screen yet has nothing to keep.
          if (list.status === "loaded") {
            await refreshChildren(recordId, field, parents);
          } else {
            await loadChildren(recordId, field, parents);
          }
        }
      }
    } catch (err) {
      if (!isCompileError(err)) error = errorMessage(err);
    }
    if (tokens.get(itemId) !== token) return;
    set((s) => {
      if (error === null) delete s.embedErrors[itemId];
      else s.embedErrors[itemId] = error;
    });
  };

  /** Creates and loads the record behind a scalar linked record field, once. The
   * records the form is on have to agree on which one that is, which is what
   * `beyondBulk` guards at every way in. */
  const ensureScalarChild = (recordId: string, field: ScalarLinkField) => {
    const id = scalarChildId(recordId, field.key);
    if (get().records[id]) return;
    const value = selectSharedValue(get(), recordId, field.column);
    if (!isShared(value) || value == null || value === "") return;
    addRecord(
      id,
      field.table,
      [[{ column: field.keyColumn, value }]],
      [],
      "unloaded",
    );
    void loadRecord(id);
  };

  /** Creates and previews the record behind each *distinct* value of a scalar
   * linked record field — what the same field expands into when the records the
   * form is on point at different ones. One node apiece, so the user can open
   * any of them into its own form (`toggleChild` loads it when they do), and one
   * preview apiece, loaded now: the list is a chooser, and a row of it reads as
   * the record it stands for or not at all.
   *
   * NULL and the empty string point at no record, so they get no node — the list
   * offers them as values to apply, with nothing to open. */
  const ensureVariedChildren = (recordId: string, field: ScalarLinkField) => {
    const values = get().records[recordId]?.values[field.column];
    for (const { value } of distinctValues(values)) {
      if (value == null || value === "") continue;
      const id = variedChildId(recordId, field.key, value);
      const key = [{ column: field.keyColumn, value }];
      if (!get().records[id]) {
        addRecord(id, field.table, [key], [], "unloaded");
      }
      if (!get().embeds[id]) {
        void loadEmbed(id, field.table, key, fieldSpec(recordId, field));
      }
    }
  };

  /** Drops those nodes, their previews and whatever the user opened under them —
   * what taking one of the values for every record leaves behind, the field
   * having just one record to show from then on. The same discarding
   * `pickRecord` does to the record a field used to point at. */
  const dropVariedChildren = (recordId: string, field: ScalarLinkField) => {
    const ids = variedChildIds(
      recordId,
      field.key,
      get().records[recordId]?.values[field.column],
    );
    for (const id of ids) cancelLoads(id);
    set((s) => {
      for (const id of ids) {
        delete s.records[id];
        delete s.embeds[id];
        delete s.expanded[id];
      }
    });
  };

  /** Creates and loads a multi-record field's child list, once. Records with no
   * id of their own (ones the form is creating) have nothing to fetch, but the
   * list is made all the same: records can be added to it. */
  const ensureList = (recordId: string, field: MultiRecordField) => {
    const id = listId(recordId, field.key);
    const s = get();
    if (s.lists[id]) return;
    const parents = parentValues(recordId);
    // Every base record brings its own records, and the counts say how many are
    // coming — an upper bound on the rows, some of which may turn out to be the
    // same row.
    const expected = (s.records[recordId]?.counts[field.key] ?? []).reduce(
      (total, count) => total + count,
      0,
    );
    set((draft) => {
      draft.lists[id] = {
        status: parents.length === 0 ? "loaded" : "unloaded",
        error: null,
        expected,
        childIds: [],
        removed: [],
        dirty: false,
      };
    });
    if (parents.length > 0) void loadChildren(recordId, field, parents);
  };

  /** The contextual query behind a field, as it stands now. */
  const contextQueryOf = (field: ContextQueryField) =>
    opts.contextualQueries?.list().find((query) => query.id === field.queryId);

  /** What `@id` is on a record: its primary key's value. Undefined for a node
   * standing for several records, or one being created — neither of which has
   * the one value (`selectRunsContextQuery`). */
  const contextValue = (recordId: string): string | undefined => {
    const node = get().records[recordId];
    if (!node || !selectRunsContextQuery(get(), recordId)) return undefined;
    const column = contextKeyColumn(contextTables(), node.table);
    const value = column === undefined ? null : node.values[column]?.[0];
    return value == null || value === "" ? undefined : value;
  };

  /** Runs a contextual query for one record, into its field's list: one row per
   * record found, each the record's key and the preview the query displays.
   *
   * Running again — the query has been edited — keeps each row that's still found
   * under its id, with whatever it holds (an edit, an expansion), as
   * `refreshChildren` does; a row no longer found goes, a new one gets an id of its
   * own. Querydown that won't compile leaves what's on screen, its editor already
   * saying why; until there's anything on screen, it's what the list says.
   *
   * A query with no filter doesn't run (`isRunnable`): its list empties and waits
   * for one.
   *
   * A query whose display can't have the record's key put ahead of it — a
   * grouped one, where the key is neither grouped by nor aggregated — has rows
   * that aren't records. It runs as written, and the list holds what it
   * displays (`ListNode.rows`) in place of records to open. */
  const loadContext = async (recordId: string, field: ContextQueryField) => {
    const id = listId(recordId, field.key);
    const query = contextQueryOf(field);
    const value = contextValue(recordId);
    const source = opts.contextualQueries;
    if (!get().lists[id] || !query || value === undefined || !source) return;
    const token = ++tokenSeq;
    tokens.set(id, token);
    if (!isRunnable(query.definition)) {
      patchList(id, {
        status: "unloaded",
        error: null,
        childIds: [],
        rows: undefined,
      });
      return;
    }
    const shown = get().lists[id]?.status === "loaded";
    if (!shown) patchList(id, { status: "loading", error: null });
    try {
      const rowsQuery = (keyColumns: readonly string[]) =>
        contextRowsQuery(
          query.definition,
          source.presets(),
          keyColumns,
          contextDefinitions(prelude(), value),
          specFor(field.table).display.join(" "),
        );
      const keyed = rowsQuery(field.keyColumns);
      const asWritten = rowsQuery([]);
      let width = field.keyColumns.length;
      let result: RecordResult;
      try {
        result = await runDisplayQuery(keyed, schema.json);
      } catch (err) {
        if (width === 0 || !isDisplayCompileError(err)) throw err;
        // The display won't take the key. If it compiles without, its rows
        // aren't records; if it doesn't, the problem is the user's own, and
        // this failure says where in what they wrote.
        result = await runDisplayQuery(asWritten, schema.json);
        width = 0;
      }
      if (tokens.get(id) !== token) return;
      const columns = result.columns.slice(width);
      if (width === 0) {
        set((s) => {
          const list = s.lists[id];
          if (!list) return;
          list.status = "loaded";
          list.error = null;
          list.expected = result.rows.length;
          list.childIds = [];
          list.rows = castDraft(
            result.rows.map((row) => embedPreview(row, columns, [])),
          );
        });
        return;
      }
      set((s) => {
        const list = s.lists[id];
        if (!list) return;
        delete list.rows;
        const signatureOf = (key: RecordKey | undefined) =>
          keySignature((key ?? []).map((part) => part.value));
        const held = new Map(
          list.childIds.map((child) => [
            signatureOf(s.records[child]?.keys[0]),
            child,
          ]),
        );
        const placed: string[] = [];
        const seen = new Set<string>();
        let next = 0;
        for (const row of result.rows) {
          const key: RecordKey = field.keyColumns.map((column, i) => ({
            column,
            value: row[i] ?? "",
          }));
          const signature = signatureOf(key);
          // A query whose display joins out to several rows per record lists
          // the record once.
          if (seen.has(signature)) continue;
          seen.add(signature);
          let child = held.get(signature);
          if (child === undefined) {
            while (s.records[childId(id, next)]) next++;
            child = childId(id, next);
            s.records[child] = castDraft(
              recordNode(field.table, [key], [], "unloaded"),
            );
          }
          s.embeds[child] = castDraft({
            status: "loaded",
            ...embedPreview(
              row.slice(width),
              columns,
              key.map((part) => part.value),
            ),
          });
          placed.push(child);
        }
        list.status = "loaded";
        list.error = null;
        list.expected = placed.length;
        list.childIds = placed;
      });
      restoreChildren(id);
    } catch (err) {
      if (tokens.get(id) !== token) return;
      if (shown && isCompileError(err)) return;
      patchList(id, { status: "error", error: errorMessage(err) });
    }
  };

  /** Creates a contextual query's list for one record and runs the query into it
   * — the first time the field opens, or the first time since the query changed
   * while the field was closed. */
  const ensureContextList = (recordId: string, field: ContextQueryField) => {
    const id = listId(recordId, field.key);
    const list = get().lists[id];
    if (list && list.status !== "unloaded") return;
    if (!list) {
      set((s) => {
        s.lists[id] = {
          status: "unloaded",
          error: null,
          // One placeholder: nothing says how many records there will be.
          expected: 1,
          childIds: [],
          removed: [],
          dirty: false,
        };
      });
    }
    void loadContext(recordId, field);
  };

  /** The definition of each contextual query as the form last ran it, which is
   * how `syncContextualQueries` tells which ones have changed. */
  const ranDefinitions = new Map<string, QueryDefinition>(
    (opts.contextualQueries?.list() ?? []).map((query) => [
      query.id,
      query.definition,
    ]),
  );
  /** The pending re-run of each contextual query being edited. */
  const contextRefreshes = new Map<string, ReturnType<typeof setTimeout>>();

  /** Runs a changed contextual query again wherever the form holds its records:
   * now, where its field is open, and on opening it, where it isn't. */
  const rerunContext = (queryId: string) => {
    const s = get();
    for (const [recordId, node] of Object.entries(s.records)) {
      for (const field of node.fields) {
        if (field.kind !== "contextQuery" || field.queryId !== queryId) {
          continue;
        }
        const id = listId(recordId, field.key);
        if (!s.lists[id]) continue;
        if (s.expanded[fieldItemId(recordId, field.key)]) {
          void loadContext(recordId, field);
        } else {
          tokens.set(id, ++tokenSeq);
          patchList(id, { status: "unloaded" });
        }
      }
    }
  };

  /** Fetches the records a multi-record field holds *only so they can be
   * deleted*: clearing a field the user never opened still has to name every
   * record it stood for when the form is saved. Nothing here is rendered — the
   * list is already empty on screen — so only the keys matter.
   *
   * Tracked in {@link pendingRemovals} because a save made before this lands
   * would otherwise write a deletion it can't name. */
  const loadRemovedChildren = async (
    recordId: string,
    field: MultiRecordField,
    parents: readonly string[],
  ) => {
    const id = listId(recordId, field.key);
    try {
      const spec = specFor(field.table, field.column);
      const columns = columnsOf(field.table);
      const rows = await runRecordQuery(
        childRecordsQuery(field, parents, spec, columns),
        schema.json,
      );
      set((s) => {
        const groups = groupChildRows(rows, {
          keyColumns: field.keyColumns,
          previewWidth: spec.display.length,
          columns,
          linkColumn: field.column,
        });
        const ids = groups.map((group, index) => {
          const child = deletedChildId(id, index);
          s.records[child] = castDraft(
            recordNode(field.table, group.keys, [field.column], "unloaded"),
          );
          return child;
        });
        const list = s.lists[id];
        if (list) list.removed = [...list.removed, ...ids];
      });
    } catch (err) {
      patchList(id, { status: "error", error: errorMessage(err) });
    }
  };

  /** The records of `childRecordIds` that the database actually holds — the ones
   * a save has to delete. A record the form created and the user then dropped
   * never reached it. */
  const deletable = (childRecordIds: readonly string[]): string[] => {
    const { records } = get();
    return childRecordIds.filter((child) => {
      const node = records[child];
      return (
        node !== undefined &&
        !node.isNew &&
        node.keys.some((key) => key.length > 0)
      );
    });
  };

  /** Drops records from a multi-record field — in the form only, until it's
   * saved. The field's count comes down with them, so the badge keeps saying
   * what the form actually holds. */
  const removeChildren = (
    recordId: string,
    field: MultiRecordField,
    childRecordIds: readonly string[],
  ) => {
    const id = listId(recordId, field.key);
    const list = get().lists[id];
    if (!list) return;
    const remaining = list.childIds.filter(
      (child) => !childRecordIds.includes(child),
    );
    if (remaining.length === list.childIds.length) return;
    const removed = [...list.removed, ...deletable(childRecordIds)];
    // Membership is only changed while a record the database holds is out of
    // the list: dropping one the form itself created puts the list back as it
    // was (an added record marks the field modified by being new, not here).
    patchList(id, {
      expected: remaining.length,
      childIds: remaining,
      removed,
      dirty: removed.length > 0,
    });
    // A row taken out takes every record it stood for with it, so the counts
    // come down by that much — one base record's by more than another's, when
    // the row was not the same size for both.
    recountField(recordId, field);
    deselect(childRecordIds);
  };

  // ── Saving ─────────────────────────────────────────────────────────────────
  //
  // The plan (what to send) is worked out in `formSave.ts`; what's here is what
  // to do with the answer. A successful save makes the database and the form
  // agree, so the form takes what came back as its new baseline: nothing is
  // modified any more, records that were being created are records, and records
  // that were removed are gone.

  /** The key of a record the database has just issued one for: the `index`th of
   * however many records the node stands for. */
  const keyOf = (node: RecordNode, index: number): RecordKey => {
    const table = schema.tables.find((t) => t.name === node.table);
    const columns = table ? identifyingColumns(table) : [];
    return columns.map((column) => ({
      column,
      value: node.values[column]?.[index] ?? "",
    }));
  };

  /** Folds one saved record's returned row back into its node, at the record the
   * operation was for. What the user typed stays as they typed it: the row is
   * the same value in the database's own spelling (a timestamp as a count of
   * microseconds, say), and swapping that in would read as the save having
   * changed what they wrote. Everything the form *didn't* have — the id of a
   * record just created, a column the database defaulted — is taken from the
   * row. */
  const applyRow = (
    recordId: string,
    index: number,
    row: Record<string, unknown> | undefined,
  ) =>
    set((s) => {
      const n = s.records[recordId];
      if (!n) return;
      for (const [column, value] of Object.entries(row ?? {})) {
        const current = n.values[column]?.[index];
        if (current == null || current === "") {
          const values = [...(n.values[column] ?? n.keys.map(() => null))];
          values[index] = cellText(value);
          n.values[column] = values;
        }
      }
      // Saved is the new baseline: nothing in this record is modified now.
      for (const column of Object.keys(n.values)) {
        n.original[column] = [...n.values[column]];
      }
    });

  /** The spec of the field a record sits in: the scalar linked record field that
   * points at it, or the multi-record field that lists it. */
  const specOfRecord = (id: string, node: RecordNode): EmbedSpec => {
    const s = get();
    for (const [parentId, parent] of Object.entries(s.records)) {
      for (const field of parent.fields) {
        if (
          field.kind === "primitive" ||
          field.kind === "attachment" ||
          field.kind === "contextQuery" ||
          field.kind === "computed"
        ) {
          continue;
        }
        const holds =
          field.kind === "scalarLink"
            ? scalarChildId(parentId, field.key) === id
            : s.lists[listId(parentId, field.key)]?.childIds.includes(id);
        if (holds) return fieldSpec(parentId, field);
      }
    }
    return specFor(node.table, node.hidden[0]);
  };

  const applySave = (plan: SavePlan, result: DmlResult) => {
    for (const [opId, target] of plan.saved) {
      applyRow(target.recordId, target.index, result[opId]);
    }
    // The records that were being created are records now, each keyed by what
    // the database issued for it — which is why this waits until every returned
    // row above has been folded in.
    //
    // They have never had a preview either, having rendered as "New" until now.
    // A row standing for several records gets one preview, all of them saying
    // the same thing.
    for (const recordId of plan.created) {
      set((s) => {
        const n = s.records[recordId];
        if (!n) return;
        n.isNew = false;
        n.keys = castDraft(n.keys.map((_, index) => keyOf(n, index)));
        // A record the database holds has its table's computed columns and
        // contextual queries.
        n.fields = castDraft([
          ...n.fields,
          ...computedFieldsOf(n.table),
          ...contextFieldsOf(n.table),
        ]);
      });
      const node = get().records[recordId];
      const key = node?.keys[0];
      if (node && key && key.length > 0) {
        void loadEmbed(recordId, node.table, key, specOfRecord(recordId, node));
      }
    }
    set((s) => {
      // A deleted record leaves nothing behind — not its node, not the preview
      // that stood for it (which a child record keeps under the same id).
      for (const recordId of plan.deleted) {
        delete s.records[recordId];
        delete s.embeds[recordId];
      }
      // Every list is in step with the database now: nothing pending to delete,
      // no membership change left unwritten.
      for (const list of Object.values(s.lists)) {
        list.removed = [];
        list.dirty = false;
      }
    });
  };

  // ── Focus and selection ────────────────────────────────────────────────────

  const deselect = (ids: readonly string[]) =>
    set((s) => {
      const next = s.selection.filter((id) => !ids.includes(id));
      if (next.length !== s.selection.length) s.selection = next;
    });

  const clearSelection = () => {
    if (get().selection.length > 0) {
      set((s) => {
        s.selection = [];
      });
    }
    anchor = null;
  };

  /** Brings the selection in line with wherever focus has just been *moved* —
   * an embedded record becomes the selection, anything else clears it.
   *
   * Only programmatic moves (the keyboard) go through here. A click doesn't:
   * its modifiers decide the selection, in `clickEmbedded`, which runs after the
   * mousedown that focused the widget — so a Ctrl+Click has to find the existing
   * selection intact to add to it. */
  const syncSelectionToFocus = () => {
    const active = document.activeElement;
    const item =
      active instanceof HTMLElement
        ? active.closest<HTMLElement>("[data-form-item]")
        : null;
    const id = item?.dataset.itemId;
    if (item && id !== undefined && item.dataset.selectable !== undefined) {
      set((s) => {
        s.selection = [id];
      });
      anchor = id;
    } else {
      clearSelection();
    }
  };

  /** After an item collapses, whatever was focused inside it is gone. Move focus
   * to the item the user acted on, so the keyboard doesn't fall out of the
   * form. Deferred a tick, since the subtree unmounts as this returns. */
  const reconcileFocus = (fallbackItemId: string) => {
    queueMicrotask(() => {
      const { focused } = get();
      if (!root || focused === null) return;
      if (itemElement(root, focused)) return;
      focusItem(root, fallbackItemId);
    });
  };

  const setExpandedItem = (itemId: string, open: boolean) => {
    set((s) => {
      s.expanded[itemId] = open;
      // The panel sits between a field and what it expands into, and goes with
      // them.
      if (!open && s.findReplace?.itemId === itemId) s.findReplace = null;
    });
    if (!open) reconcileFocus(itemId);
  };

  /** Opens a field onto whatever it expands into, loading that the first time. */
  const openField = (recordId: string, field: FormField) => {
    setExpandedItem(fieldItemId(recordId, field.key), true);
    // A scalar field the records disagree on opens into the distinct values
    // they hold rather than into one value's own contents: a linked record
    // apiece to preview and open, where an ordinary link has the single
    // record every one of them points at.
    if (field.kind === "scalarLink") {
      if (beyondBulk(recordId, field)) ensureVariedChildren(recordId, field);
      else ensureScalarChild(recordId, field);
    } else if (field.kind === "multiRecord") {
      ensureList(recordId, field);
    } else if (field.kind === "contextQuery") {
      ensureContextList(recordId, field);
    }
  };

  /** Opens a record within a multi-record field, loading it the first time.
   * A join table's record opens onto the record it stands for (see
   * `ensureJoinTarget`). */
  const openChild = (id: string) => {
    setExpandedItem(id, true);
    if (get().records[id]?.status === "unloaded") void loadRecord(id);
    ensureJoinTarget(id);
  };

  /** Creates and loads the record a join table's record stands for — what
   * opening it shows, in place of its own fields — once it points at one. */
  const ensureJoinTarget = (id: string) => {
    const node = get().records[id];
    const link = node?.fields.find(
      (field): field is ScalarLinkField =>
        field.kind === "scalarLink" && field.column === node.join?.column,
    );
    if (link) ensureScalarChild(id, link);
  };

  /** Whether the user left an item expanded in an earlier form on this table.
   * An item this form has already opened or closed has settled the matter. */
  const shouldRestore = (itemId: string): boolean =>
    get().expanded[itemId] === undefined &&
    opts.expansion?.has(opts.table, itemId) === true;

  /** Reopens what the user left expanded among a record's fields, now its data
   * says which of them have anything to open. Each one that loads a record comes
   * back here for that record's fields, and so the tree reopens from the top
   * down. Text fields wait for their rows (`restoreTextField`). */
  const restoreFields = (recordId: string) => {
    for (const field of get().records[recordId]?.fields ?? []) {
      if (
        shouldRestore(fieldItemId(recordId, field.key)) &&
        selectFieldExpandable(get(), recordId, field, false)
      ) {
        openField(recordId, field);
      }
    }
  };

  /** The same among the rows of a multi-record field, by position. */
  const restoreChildren = (list: string) => {
    for (const child of get().lists[list]?.childIds ?? []) {
      if (shouldRestore(child)) openChild(child);
    }
  };

  /** Records an expansion the user asked for, for the next form to open with. */
  const rememberExpansion = (itemId: string, open: boolean) => {
    if (isDurableItemId(itemId)) opts.expansion?.set(opts.table, itemId, open);
  };

  /** The items a keyboard command acts on: the selection, or — with nothing
   * selected — whatever is focused. */
  const actionTargets = (): string[] => {
    const { selection, focused } = get();
    return selection.length > 0
      ? [...selection]
      : focused !== null
        ? [focused]
        : [];
  };

  /** Takes one of the values the form's records disagree on for all of them
   * (see `useValueForAll`). `preview` is the embedded record a linked record
   * field's value shows, when the caller has one in hand that the list of
   * distinct values didn't — a record just picked for some of them. */
  const takeValueForAll = (
    recordId: string,
    field: PrimitiveField | ScalarLinkField | AttachmentField,
    value: string | null,
    preview?: EmbedNode,
  ) => {
    // A primary key is the database's to issue, never the user's to spread
    // across records — the one field whose distinct values are only to read.
    if (field.kind === "primitive" && field.readOnly) return;
    const itemId = fieldItemId(recordId, field.key);
    if (field.kind === "scalarLink") {
      // Read off the list that is about to be dismissed: the preview of the
      // chosen record becomes the field's own, so the embedded record it now
      // shows renders without a second request. (Before the column is
      // written — the ids are derived from the values it is replacing.)
      const chosen =
        preview ??
        (value == null || value === ""
          ? undefined
          : get().embeds[variedChildId(recordId, field.key, value)]);
      dropVariedChildren(recordId, field);
      const id = scalarChildId(recordId, field.key);
      set((s) => {
        delete s.embeds[id];
        delete s.records[id];
        if (chosen) s.embeds[id] = castDraft(chosen);
      });
      cancelLoads(id);
    }
    setColumn(recordId, field.column, value);
    // The list it was expanded into is gone, so the field closes — onto the
    // one value it now holds, which a primitive field opens straight into
    // edit mode so the chosen value can be adjusted rather than only taken.
    setExpandedItem(itemId, false);
    if (field.kind !== "primitive") return;
    set((s) => {
      s.editing = itemId;
      s.editingSelectAll = false;
    });
  };

  /** The records a menu raised on embedded records can take the user to (see
   * `MenuRecords`), or `undefined` for a field's own menu. */
  const menuRecords = (target: MenuTarget): MenuRecords | undefined => {
    const s = get();
    const field = selectFieldOf(s, target.recordId, target.fieldKey);
    if (target.kind === "scalarEmbed") {
      if (field?.kind !== "scalarLink") return undefined;
      const value = selectSharedValue(s, target.recordId, field.column);
      const child = s.records[scalarChildId(target.recordId, field.key)];
      const linked: RecordSet | null =
        isShared(value) && value != null && value !== "" && !child?.isNew
          ? { table: field.table, keys: [[{ column: field.keyColumn, value }]] }
          : null;
      return { edit: linked, navigate: linked };
    }
    if (target.kind !== "childRecords") return undefined;
    if (field?.kind !== "multiRecord" && field?.kind !== "contextQuery") {
      return undefined;
    }
    const nodes = target.ids.flatMap((id) => {
      const node = s.records[id];
      return node ? [node] : [];
    });
    const keys = nodes.flatMap((node) =>
      node.isNew ? [] : node.keys.filter((key) => key.length > 0),
    );
    const edit = keys.length > 0 ? { table: field.table, keys } : null;
    const join = field.kind === "multiRecord" ? field.join : undefined;
    if (!join) return { edit, navigate: edit };
    // What the join table's records point at — a record just picked into a new
    // one as much as any other.
    const values = new Set(
      nodes.flatMap((node) =>
        (node.values[join.column] ?? []).filter(
          (value): value is string => value != null && value !== "",
        ),
      ),
    );
    return {
      edit,
      navigate:
        values.size > 0
          ? {
              table: join.table,
              keys: [...values].map((value) => [
                { column: join.keyColumn, value },
              ]),
            }
          : null,
    };
  };

  /** The edit to a distinct value in progress, if one is. */
  const activeDistinctEdit = () => {
    const { editing, distinctEdit } = get();
    return distinctEdit && editing === distinctEdit.itemId
      ? distinctEdit
      : null;
  };

  /** Sets the root going: loads the records it's on, or, for a record the
   * form is creating, puts the user to work on its first field (`beginNew`). */
  const startRoot = () => {
    if (get().records[ROOT_ID]?.isNew) beginNew(ROOT_ID);
    else void loadRecord(ROOT_ID);
  };

  const model: RecordFormModel = {
    store,
    start: () => {
      if (started) return;
      started = true;
      noteComputedRows();
      startRoot();
    },
    getSummary: () => selectFormSummary(get()),
    dispose: () => {
      abortUploads();
      for (const timer of embedRefreshes.values()) clearTimeout(timer);
      embedRefreshes.clear();
      for (const timer of contextRefreshes.values()) clearTimeout(timer);
      contextRefreshes.clear();
      clearTimeout(computedRefresh);
      computedTokens.clear();
      tokens.clear();
      embedTokens.clear();
      items.clear();
      root = undefined;
    },

    clearSaveError: () =>
      set((s) => {
        s.saveError = null;
      }),

    fieldSpec,

    refreshEmbeds: (changes, change) => {
      if (change?.remote) {
        const shown = Object.values(get().records).some((node) =>
          changes.some(({ table }) => table === node.table),
        );
        if (shown) markChangedElsewhere();
        return;
      }
      for (const { table, fieldKey } of changes) {
        const key = `${table}\n${fieldKey}`;
        clearTimeout(embedRefreshes.get(key));
        embedRefreshes.set(
          key,
          setTimeout(() => {
            embedRefreshes.delete(key);
            for (const [recordId, node] of Object.entries(get().records)) {
              if (node.table !== table) continue;
              for (const field of node.fields) {
                if (
                  (field.kind === "scalarLink" ||
                    field.kind === "multiRecord") &&
                  fieldRefKey(fieldRef(field)) === fieldKey
                ) {
                  void refreshField(recordId, field);
                }
              }
            }
          }, EMBED_REFRESH_DEBOUNCE_MS),
        );
      }
    },

    syncContextualQueries: (change) => {
      const queries = opts.contextualQueries?.list() ?? [];
      const live = new Set(queries.map((query) => query.id));
      set((s) => {
        for (const [recordId, node] of Object.entries(s.records)) {
          if (node.isNew) continue;
          const current = node.fields.filter((f) => f.kind === "contextQuery");
          const next = contextFieldsOf(node.table);
          if (JSON.stringify(current) === JSON.stringify(next)) continue;
          for (const field of current) {
            if (field.kind !== "contextQuery" || live.has(field.queryId)) {
              continue;
            }
            const itemId = fieldItemId(recordId, field.key);
            delete s.lists[listId(recordId, field.key)];
            delete s.queryEditors[itemId];
            if (s.renaming === itemId) s.renaming = null;
          }
          node.fields = castDraft([
            ...node.fields.filter((f) => f.kind !== "contextQuery"),
            ...next,
          ]);
        }
      });
      for (const id of ranDefinitions.keys()) {
        if (live.has(id)) continue;
        ranDefinitions.delete(id);
        clearTimeout(contextRefreshes.get(id));
        contextRefreshes.delete(id);
      }
      // What changed runs again once it stops changing, as embedded records do
      // while their Querydown is typed.
      for (const query of queries) {
        const before = ranDefinitions.get(query.id);
        ranDefinitions.set(query.id, query.definition);
        if (before === undefined || before === query.definition) continue;
        if (change?.remote) {
          if (showsContextQuery(query.id)) markChangedElsewhere();
          continue;
        }
        clearTimeout(contextRefreshes.get(query.id));
        contextRefreshes.set(
          query.id,
          setTimeout(() => {
            contextRefreshes.delete(query.id);
            rerunContext(query.id);
          }, EMBED_REFRESH_DEBOUNCE_MS),
        );
      }
    },
    syncComputedColumns: (change) => {
      const changedTables = noteComputedRows();
      set((s) => {
        for (const [recordId, node] of Object.entries(s.records)) {
          if (node.isNew) continue;
          const current = node.fields.filter((f) => f.kind === "computed");
          const next = computedFieldsOf(node.table);
          if (JSON.stringify(current) === JSON.stringify(next)) continue;
          const gone = current.filter(
            (field) => !next.some((f) => f.key === field.key),
          );
          const added = next.filter(
            (field) => !current.some((f) => f.key === field.key),
          );
          // One going as one comes is a rename: nothing else the user does
          // changes both at once. What the old name had goes on under the new.
          const renamed =
            gone.length === 1 && added.length === 1
              ? { from: gone[0].key, to: added[0].key }
              : undefined;
          for (const field of gone) {
            const itemId = fieldItemId(recordId, field.key);
            const values = node.computed[field.key];
            const expanded = s.expanded[itemId];
            delete node.computed[field.key];
            delete s.expanded[itemId];
            if (s.renaming === itemId) s.renaming = null;
            if (!renamed) {
              // A menu raised on the field has nothing left to act on.
              const target = s.menu?.target;
              if (
                target?.recordId === recordId &&
                target.fieldKey === field.key
              ) {
                s.menu = null;
              }
              continue;
            }
            const nextId = fieldItemId(recordId, renamed.to);
            if (values) node.computed[renamed.to] = values;
            if (expanded !== undefined) s.expanded[nextId] = expanded;
            if (s.queryEditorFocus === itemId) s.queryEditorFocus = nextId;
          }
          const at = (field: FormField) =>
            field.kind === "contextQuery"
              ? 2
              : field.kind === "computed"
                ? 1
                : 0;
          node.fields = castDraft(
            [...node.fields.filter((f) => f.kind !== "computed"), ...next].sort(
              (a, b) => at(a) - at(b),
            ),
          );
        }
        const removing = s.removingComputed;
        if (
          removing &&
          !findComputedRow(
            opts.computedColumns?.list() ?? [],
            removing.table,
            removing.name,
          )
        ) {
          s.removingComputed = null;
        }
      });
      if (change?.remote) {
        if (changedTables.size > 0) markChangedElsewhere();
        return;
      }
      // What they compute is read again once they stop changing, as embedded
      // records are while their Querydown is typed.
      clearTimeout(computedRefresh);
      computedRefresh = setTimeout(() => {
        computedRefresh = undefined;
        reloadComputed();
      }, EMBED_REFRESH_DEBOUNCE_MS);
    },
    syncSchema: (tables, schemaJson, change) => {
      if (schemaJson === schema.json) return;
      schema.tables = tables;
      schema.json = schemaJson;
      if (!started) return;
      const state = get();
      if (change?.remote || state.saving || selectFormModified(state)) {
        markChangedElsewhere();
      } else {
        model.reset();
      }
    },
    openExpressionEditor: (recordId, fieldKey) => {
      const field = selectFieldOf(get(), recordId, fieldKey);
      if (field?.kind !== "computed") return;
      set((s) => {
        s.menu = null;
        s.queryEditorFocus = fieldItemId(recordId, fieldKey);
      });
      model.toggleField(recordId, field, true);
    },
    beginAddComputed: () =>
      set((s) => {
        s.renaming = null;
        s.provisional = null;
        s.addingComputed = true;
      }),
    cancelAddComputed: () =>
      set((s) => {
        s.addingComputed = false;
      }),
    finishAddComputed: (name) => {
      set((s) => {
        s.addingComputed = false;
      });
      const key = computedFieldKey(name);
      if (get().records[ROOT_ID]?.fields.some((f) => f.key === key)) {
        model.openExpressionEditor(ROOT_ID, key);
      }
    },
    requestRemoveComputed: (table, name) =>
      set((s) => {
        s.menu = null;
        s.removingComputed = { table, name };
      }),
    cancelRemoveComputed: () =>
      set((s) => {
        s.removingComputed = null;
      }),
    openQueryEditor: (recordId, field, section) => {
      const itemId = fieldItemId(recordId, field.key);
      const shown = section ?? queryEditorSections(field)[0];
      if (shown === undefined) return;
      set((s) => {
        s.menu = null;
        s.queryEditors[itemId] = shown;
        s.queryEditorFocus = itemId;
      });
      if (get().expanded[itemId] === true) return;
      const opens =
        field.kind === "contextQuery"
          ? selectRunsContextQuery(get(), recordId)
          : field.kind === "multiRecord" &&
            (selectCountMax(get(), recordId, field.key) ?? 0) > 0;
      if (opens) openField(recordId, field);
    },
    closeQueryEditor: (recordId, fieldKey) =>
      set((s) => {
        delete s.queryEditors[fieldItemId(recordId, fieldKey)];
      }),
    noteQueryEditorFocused: () =>
      set((s) => {
        s.queryEditorFocus = null;
      }),
    openContextRecords: (recordId, field) => {
      const value = contextValue(recordId);
      if (value !== undefined) opts.openContextualQuery?.(field.queryId, value);
    },
    beginRename: (recordId, fieldKey) =>
      set((s) => {
        s.menu = null;
        s.renaming = fieldItemId(recordId, fieldKey);
      }),
    endRename: () =>
      set((s) => {
        s.renaming = null;
      }),
    addProvisional: () =>
      set((s) => {
        s.renaming = null;
        s.addingComputed = false;
        s.provisional = {
          recordId: ROOT_ID,
          name: DEFAULT_CONTEXTUAL_QUERY_NAME,
          naming: true,
        };
      }),
    setProvisionalName: (name) =>
      set((s) => {
        if (s.provisional) s.provisional.name = name;
      }),
    setProvisionalNaming: (naming) =>
      set((s) => {
        if (s.provisional) s.provisional.naming = naming;
      }),
    discardProvisional: () =>
      set((s) => {
        s.provisional = null;
      }),
    finishProvisional: (queryId) => {
      const recordId = get().provisional?.recordId;
      set((s) => {
        s.provisional = null;
      });
      if (recordId === undefined) return;
      const field = get().records[recordId]?.fields.find(
        (f) => f.kind === "contextQuery" && f.queryId === queryId,
      );
      if (field?.kind === "contextQuery") {
        model.openQueryEditor(recordId, field, "filter");
      }
    },
    requestRemove: (queryId) =>
      set((s) => {
        s.menu = null;
        s.removing = queryId;
      }),
    cancelRemove: () =>
      set((s) => {
        s.removing = null;
      }),

    setRoot: (el) => {
      root = el;
    },

    toggleField: (recordId, field, open) => {
      const itemId = fieldItemId(recordId, field.key);
      const expanded = get().expanded[itemId] === true;
      const next = open ?? !expanded;
      if (next === expanded) return;
      // A contextual query has nothing to open into where it can't run.
      if (
        next &&
        field.kind === "contextQuery" &&
        !selectRunsContextQuery(get(), recordId)
      ) {
        return;
      }
      rememberExpansion(itemId, next);
      if (next) openField(recordId, field);
      else setExpandedItem(itemId, false);
    },
    toggleChild: (id, open) => {
      const expanded = get().expanded[id] === true;
      const next = open ?? !expanded;
      if (next === expanded) return;
      rememberExpansion(id, next);
      if (next) openChild(id);
      else setExpandedItem(id, false);
    },
    restoreTextField: (recordId, fieldKey) => {
      const itemId = fieldItemId(recordId, fieldKey);
      if (shouldRestore(itemId)) setExpandedItem(itemId, true);
    },
    toggleSiblings: (itemId, open) => {
      const group = items.get(itemId)?.group;
      if (group === undefined) return;
      for (const [, handle] of items) {
        // Opening reaches only the siblings that have something to open;
        // closing reaches all of them.
        if (handle.group !== group) continue;
        if (open && !handle.expandable()) continue;
        handle.setExpanded(open);
      }
    },

    beginEdit: (recordId, fieldKey, options) => {
      // A primary key is issued by the database, never typed by the user —
      // the one field kind this can't open an editor on.
      const field = selectFieldOf(get(), recordId, fieldKey);
      if (field?.kind === "primitive" && field.readOnly) return;
      // A field the records disagree on has no value to start the edit from;
      // its distinct values are edited one at a time (`beginEditDistinct`).
      if (field && beyondBulk(recordId, field)) return;
      // Adding a timestamp starts from now, rather than blank — a blank one is
      // no more likely to be right than the moment the user opened it, and is
      // more keystrokes away from it.
      if (
        field?.kind === "primitive" &&
        field.valueType === "timestamp" &&
        (selectSharedValue(get(), recordId, field.column) ?? null) === null
      ) {
        setColumn(recordId, field.column, formatCurrentTimestamp());
      }
      set((s) => {
        s.editing = fieldItemId(recordId, fieldKey);
        s.editingSelectAll = options?.selectAll ?? false;
      });
    },
    beginEditAtFocused: (selectAll) => {
      const id = get().focused;
      if (id === null) return;
      items.get(id)?.beginEdit?.(selectAll);
    },
    editValue: (recordId, column, value) => setColumn(recordId, column, value),
    commitEdit: (recordId, column, value) => {
      setColumn(recordId, column, storedValue(recordId, column, value));
      set((s) => {
        s.editing = null;
        s.autocomplete = null;
      });
    },
    toggleAutocomplete: () => {
      if (!selectCanAutocomplete(get())) return;
      set((s) => {
        s.autocomplete = s.autocomplete === s.editing ? null : s.editing;
      });
    },
    closeAutocomplete: () => {
      set((s) => {
        s.autocomplete = null;
      });
    },
    searchValues: async (recordId, field, search) => {
      const table = get().records[recordId]?.table;
      if (table === undefined) return [];
      const rows = await runRecordQuery(
        suggestionsQuery(table, field, search),
        schema.json,
      );
      return parseSuggestions(rows, field, search);
    },

    save: async () => {
      if (get().saving) return;
      set({ saving: true, saveError: null });
      try {
        // A field cleared while collapsed is still fetching the records it has
        // to delete; this request is what they're for, so it waits for them.
        if (pendingRemovals.size > 0) await Promise.all([...pendingRemovals]);
        const s = get();
        const plan = planSave({
          record: (id) => s.records[id],
          list: (id) => s.lists[id],
        });
        if (plan.operations.length > 0) {
          const runDml = opts.runDml ?? ((operations) => dml({ operations }));
          applySave(plan, await runDml(plan.operations));
          // What was written may be what a computed column computes from.
          reloadComputed();
        }
        set({ saving: false, saveError: null });
        // A record the form was creating is one the database holds now.
        if (plan.created.includes(ROOT_ID)) {
          const key = get().records[ROOT_ID]?.keys[0];
          if (key && key.length > 0) {
            created = key;
            opts.onCreated?.(key);
          }
        }
      } catch (err) {
        // The form keeps everything it failed to write, so the user can act on
        // what the message says and save again.
        set({ saving: false, saveError: errorMessage(err) });
      }
    },

    reset: () => {
      if (get().saving) return;
      anchor = null;
      // An upload under way would land in a form that's no longer expecting
      // it. What reached the store is left for collection.
      abortUploads();
      // The attachments read so far are still what they were.
      const { attachments } = get();
      set({ ...rootState(), attachments });
      started = true;
      noteComputedRows();
      startRoot();
    },

    registerItem: (itemId, handle) => {
      items.set(itemId, handle);
    },
    unregisterItem: (itemId) => {
      items.delete(itemId);
    },

    noteFocus: (itemId) =>
      set((s) => {
        s.focused = itemId;
      }),
    noteBlur: () => {
      set((s) => {
        s.focused = null;
      });
      clearSelection();
    },
    focusItem: (itemId) => {
      if (!root) return;
      focusItem(root, itemId);
      syncSelectionToFocus();
    },
    focusAdjacent: (forward) => {
      if (!root || !focusAdjacentItem(root, forward)) return false;
      syncSelectionToFocus();
      return true;
    },
    focusFirst: () => {
      if (!root || !focusFirstItem(root)) return false;
      syncSelectionToFocus();
      return true;
    },

    clickEmbedded: (itemId, mods) => {
      const s = get();
      const group = items.get(itemId)?.group;
      const siblings = group ? (s.lists[group]?.childIds ?? []) : [];
      if (mods.shift && anchor !== null && siblings.includes(anchor)) {
        // Grow a range from the anchor, within this one list.
        const from = siblings.indexOf(anchor);
        const to = siblings.indexOf(itemId);
        const [lo, hi] = from < to ? [from, to] : [to, from];
        set((draft) => {
          draft.selection = siblings.slice(lo, hi + 1);
        });
      } else if (mods.ctrl) {
        // Toggle this record in/out of the existing selection.
        set((draft) => {
          draft.selection = s.selection.includes(itemId)
            ? s.selection.filter((id) => id !== itemId)
            : [...s.selection, itemId];
        });
        anchor = itemId;
      } else {
        set((draft) => {
          draft.selection = [itemId];
        });
        anchor = itemId;
      }
    },
    clearSelection,

    expandSelection: (open) => {
      for (const itemId of actionTargets()) {
        const handle = items.get(itemId);
        if (!handle) continue;
        if (open && !handle.expandable()) continue;
        handle.setExpanded(open);
      }
    },
    collapseAll: () => {
      const { expanded, focused } = get();
      const open = Object.keys(expanded).filter((id) => expanded[id]);
      if (open.length === 0) return;
      opts.expansion?.clear(opts.table);
      set((s) => {
        for (const id of open) s.expanded[id] = false;
      });
      if (focused !== null) reconcileFocus(ROOT_ID);
    },
    deleteSelection: () => {
      const targets = actionTargets();
      for (const itemId of targets) items.get(itemId)?.remove();
      deselect(targets);
    },

    clearField: (recordId, field) => {
      // What a contextual query found isn't the record's to clear, nor is what
      // a computed column computes.
      if (field.kind === "contextQuery" || field.kind === "computed") return;
      const itemId = fieldItemId(recordId, field.key);
      // Clearing is a modification like any other, so a field the form can't
      // reach across the records it's on isn't cleared either.
      if (beyondBulk(recordId, field)) return;
      if (field.kind === "multiRecord") {
        const id = listId(recordId, field.key);
        const s = get();
        const list = s.lists[id];
        const children = list?.childIds ?? [];
        const counts = s.records[recordId]?.counts[field.key] ?? [];
        const had = children.length > 0 || counts.some((count) => count > 0);
        setCount(recordId, field.key, 0);
        deselect(children);
        // The deletion is recorded whether or not the list was ever opened: an
        // unopened one is replaced by an empty, *loaded* list, so the records it
        // stood for don't come back when the user expands the field — nor when a
        // load that was already in flight lands (which the new token cancels).
        if (had) {
          tokens.set(id, ++tokenSeq);
          const removed = [...(list?.removed ?? []), ...deletable(children)];
          set((draft) => {
            draft.lists[id] = {
              status: "loaded",
              error: null,
              expected: 0,
              childIds: [],
              removed,
              dirty: true,
            };
          });
          // Clearing a field the user never opened deletes records the form has
          // never seen, so it fetches their keys now — the one thing a save
          // can't work out for itself later. Every base record's, at that: the
          // field was cleared on all of them.
          const parents = parentValues(recordId);
          if (list?.status !== "loaded" && parents.length > 0) {
            const pending = loadRemovedChildren(recordId, field, parents);
            pendingRemovals.add(pending);
            void pending.finally(() => pendingRemovals.delete(pending));
          }
        }
      } else {
        setColumn(recordId, field.column, null);
        if (field.kind === "scalarLink") {
          // The record it pointed at is no longer this field's: its preview and
          // any sub-form the user opened go with the link.
          const id = scalarChildId(recordId, field.key);
          set((s) => {
            delete s.embeds[id];
            delete s.records[id];
          });
        }
      }
      setExpandedItem(itemId, false);
    },
    uploadAttachment: (recordId, fieldKey, content) => {
      const source = opts.attachments;
      const field = selectFieldOf(get(), recordId, fieldKey);
      if (!source || field?.kind !== "attachment") return;
      const itemId = fieldItemId(recordId, fieldKey);
      uploads.get(itemId)?.abort();
      const controller = new AbortController();
      uploads.set(itemId, controller);
      const current = () => uploads.get(itemId) === controller;
      set((s) => {
        s.uploads[itemId] = {
          status: "uploading",
          sent: 0,
          total: content.size,
        };
      });
      source
        .upload(
          content,
          (sent, total) => {
            if (!current()) return;
            set((s) => {
              s.uploads[itemId] = { status: "uploading", sent, total };
            });
          },
          controller.signal,
        )
        .then(
          (row) => {
            if (!current()) return;
            uploads.delete(itemId);
            set((s) => {
              s.attachments[row.id] = row;
              delete s.uploads[itemId];
            });
            // The record may have gone meanwhile (a Reset, a collapse that
            // dropped it); then there's nothing to set.
            if (!get().records[recordId]) return;
            setColumn(recordId, field.column, row.id);
          },
          (err: unknown) => {
            if (!current()) return;
            uploads.delete(itemId);
            set((s) => {
              if (err instanceof DOMException && err.name === "AbortError") {
                delete s.uploads[itemId];
              } else {
                s.uploads[itemId] = {
                  status: "failed",
                  error: errorMessage(err),
                };
              }
            });
          },
        );
    },
    cancelUpload: (recordId, fieldKey) => {
      uploads.get(fieldItemId(recordId, fieldKey))?.abort();
    },
    dismissUploadError: (recordId, fieldKey) =>
      set((s) => {
        const itemId = fieldItemId(recordId, fieldKey);
        if (s.uploads[itemId]?.status === "failed") delete s.uploads[itemId];
      }),

    removeChild: (recordId, field, childRecordId) =>
      removeChildren(recordId, field, [childRecordId]),
    removeChildren,

    openChildRecords: (recordId, field) => {
      // The values the children point back at, exactly as `ensureList` finds
      // them.
      const parents = parentValues(recordId);
      if (parents.length === 0) return;
      // The tab is named for the record when the form is on just the one.
      const node = get().records[recordId];
      const descriptor =
        node?.keys.length === 1
          ? recordDescriptor(
              node.fields.flatMap((f) =>
                f.kind === "primitive" && f.valueType === "text"
                  ? [
                      {
                        column: f.column,
                        value: node.values[f.column]?.[0] ?? null,
                      },
                    ]
                  : [],
              ),
            )
          : undefined;
      opts.openRecords?.(
        childRecordsTabQuery(field, parents, fieldSpec(recordId, field)),
        childRecordsTabName(field.table, descriptor),
      );
    },

    addChild: (recordId, field) => {
      set((s) => {
        s.expanded[fieldItemId(recordId, field.key)] = true;
      });
      ensureList(recordId, field);
      const id = listId(recordId, field.key);
      const list = get().lists[id];
      if (!list) return;
      const child = newChildId(id, ++newSeq);
      // A record can only be filed under one parent, so adding one to a field
      // on several base records adds one to each — a single row saying the same
      // thing about all of them, which is what every other row here is.
      const records = get().records[recordId]?.keys.length ?? 1;
      addNewRecord(child, field.table, [field.column], records);
      set((s) => {
        Object.assign(s.records[child], castDraft(childTraits(field)));
      });
      // A record added to a list kept in order goes at its end, numbered next
      // — or, before the list has arrived, once it has (`loadChildren`).
      patchList(id, {
        childIds: field.ordered
          ? [...list.childIds, child]
          : [child, ...list.childIds],
        expected: list.expected + records,
      });
      if (get().lists[id]?.status === "loaded") numberCreated(recordId, field);
      // Adding to a field the user never opened leaves nothing to tally — the
      // counts its own load reported still stand, plus the record just filed
      // under each. The load that is on its way will count the lot.
      if (get().lists[id]?.status === "loaded") recountField(recordId, field);
      else bumpCounts(recordId, field.key, 1);
      // It opens for its fields to be filled in — unless it's a join table's,
      // which has only the one to pick and shows as what was picked.
      if (!field.join) {
        set((s) => {
          s.expanded[child] = true;
        });
      }
      beginNew(child);
    },
    reorderChildren: (recordId, field, ids, gap) => {
      if (!field.ordered) return false;
      const id = listId(recordId, field.key);
      const list = get().lists[id];
      if (!list) return false;
      const next = movedTo(list.childIds, ids, gap);
      if (next.every((child, i) => child === list.childIds[i])) return false;
      patchList(id, { childIds: next });
      // The records take the places they now have, as few of them changing
      // their `order` as can be.
      const s = get();
      const values = reorderedValues(next.map((child) => orderOf(s, child)));
      next.forEach((child, i) => {
        if (orderOf(s, child) !== values[i]) {
          setColumn(child, ORDER_COLUMN, values[i]);
        }
      });
      return true;
    },
    addLinkedRecord: (recordId, field, seed) => {
      if (beyondBulk(recordId, field)) return;
      const id = scalarChildId(recordId, field.key);
      // Whatever the field pointed at before, it points at this new record now.
      set((s) => {
        delete s.embeds[id];
        delete s.records[id];
      });
      setColumn(recordId, field.column, null);
      addNewRecord(id, field.table, []);
      set((s) => {
        s.expanded[fieldItemId(recordId, field.key)] = true;
      });
      activateNewRecord(id, seed);
    },

    openMenu: (menu) => {
      const records = menuRecords(menu.target);
      set((s) => {
        s.menu = castDraft(records ? { ...menu, records } : menu);
      });
    },
    closeMenu: () =>
      set((s) => {
        s.menu = null;
      }),

    openPicker: (recordId, fieldKey, distinct) => {
      const field = selectFieldOf(get(), recordId, fieldKey);
      // A field the records disagree on has no one record to re-point — only
      // the records holding one of its values, which is what `distinct` names.
      if (field && !distinct && beyondBulk(recordId, field)) return;
      // The picker is often reached *from* the field's context menu, and takes
      // the keyboard from it.
      set((s) => {
        s.menu = null;
        s.picker = distinct
          ? { recordId, fieldKey, distinct }
          : { recordId, fieldKey };
      });
    },
    closePicker: () =>
      set((s) => {
        s.picker = null;
      }),
    pickRecord: (recordId, field, keyValue, cells, columns) => {
      const id = scalarChildId(recordId, field.key);
      // The record the field pointed at before is not this one: its preview and
      // any sub-form the user had opened under it go, and a preview load still
      // in flight for it is cancelled (its token is spent) so it can't land on
      // top of the one the picker just handed over.
      set((s) => {
        delete s.embeds[id];
        delete s.records[id];
        s.expanded[fieldItemId(recordId, field.key)] = false;
      });
      cancelLoads(id);
      // Every record the form is on comes to point at the picked one.
      setColumn(recordId, field.column, keyValue);
      set((s) => {
        s.embeds[id] = castDraft({ status: "loaded", cells, columns });
        s.picker = null;
      });
      // An open join table's record shows what it stands for, now it has one.
      const node = get().records[recordId];
      if (node?.join?.column === field.column && get().expanded[recordId]) {
        ensureJoinTarget(recordId);
      }
    },
    useValueForAll: (recordId, field, value) =>
      takeValueForAll(recordId, field, value),

    beginEditDistinct: (recordId, field, value) => {
      // A primary key is the database's to issue, whichever of its values.
      if (field.readOnly) return;
      const values = get().records[recordId]?.values[field.column] ?? [];
      const indices = values.flatMap((held, i) => (held === value ? [i] : []));
      if (indices.length === 0) return;
      const itemId = distinctItemId(recordId, field.key, value);
      set((s) => {
        s.editing = itemId;
        s.editingSelectAll = false;
        s.distinctEdit = {
          itemId,
          recordId,
          fieldKey: field.key,
          column: field.column,
          from: value,
          indices,
        };
      });
    },
    editDistinct: (text) => {
      const edit = activeDistinctEdit();
      if (!edit) return;
      setColumnAt(edit.recordId, edit.column, edit.indices, text);
    },
    commitDistinct: (text) => {
      const edit = activeDistinctEdit();
      if (!edit) return;
      const { recordId, fieldKey, column } = edit;
      const value = storedValue(recordId, column, text);
      setColumnAt(recordId, column, edit.indices, value);
      // The value is a new one now, so it's listed under a new id — and an
      // expanded value stays expanded, under that id, rather than snapping
      // shut as the user finishes editing it. (Unless it's been emptied: there
      // is nothing left to expand into.)
      const moved = distinctItemId(recordId, fieldKey, value);
      set((s) => {
        if (s.expanded[edit.itemId]) {
          delete s.expanded[edit.itemId];
          if (value != null && value !== "") s.expanded[moved] = true;
        }
        s.editing = null;
        s.distinctEdit = null;
        s.autocomplete = null;
      });
      // Every record agreeing now, there is no list to show: the field closes
      // onto the one value it holds, as it does when one is taken for all.
      if (selectSharedValue(get(), recordId, column) !== VARIED) {
        setExpandedItem(fieldItemId(recordId, fieldKey), false);
      }
    },
    pickDistinctRecord: (recordId, field, from, keyValue, cells, columns) => {
      set((s) => {
        s.picker = null;
      });
      const values = get().records[recordId]?.values[field.column] ?? [];
      const indices = values.flatMap((held, i) => (held === from ? [i] : []));
      if (indices.length === 0 || from === keyValue) return;
      const preview: EmbedNode = { status: "loaded", cells, columns };
      // Re-pointing the last records that disagreed leaves them all on one
      // record — the same as taking it for every one of them.
      if (values.every((held) => held === from || held === keyValue)) {
        takeValueForAll(recordId, field, keyValue, preview);
        return;
      }
      // The value the records held is gone from the list, and with it the
      // record it opened into — the same discarding `pickRecord` does to the
      // record a field used to point at. The value they hold now gets a node of
      // its own, unless other records already held it, previewed by what the
      // picker loaded.
      const old =
        from == null || from === ""
          ? undefined
          : variedChildId(recordId, field.key, from);
      if (old) {
        cancelLoads(old);
        set((s) => {
          delete s.records[old];
          delete s.embeds[old];
          delete s.expanded[old];
        });
      }
      setColumnAt(recordId, field.column, indices, keyValue);
      const next = variedChildId(recordId, field.key, keyValue);
      if (!get().records[next]) {
        addRecord(
          next,
          field.table,
          [[{ column: field.keyColumn, value: keyValue }]],
          [],
          "unloaded",
        );
      }
      set((s) => {
        if (!s.embeds[next]) s.embeds[next] = castDraft(preview);
      });
    },
    toggleFindReplace: (recordId, fieldKey, open) => {
      const itemId = fieldItemId(recordId, fieldKey);
      const isOpen = get().findReplace?.itemId === itemId;
      if ((open ?? !isOpen) === isOpen) return;
      set((s) => {
        s.findReplace = isOpen ? null : { itemId, find: "", replace: "" };
      });
    },
    editFindReplace: (box, text) =>
      set((s) => {
        if (s.findReplace) s.findReplace[box] = text;
      }),
    replaceInField: (recordId, field, finder, replacement) => {
      // A primary key is the database's to issue.
      if (field.readOnly) return;
      const values = get().records[recordId]?.values[field.column];
      if (!values) return;
      /** What each value the records held becomes — worked out once a value,
       * however many records hold it. */
      const becomes = new Map<string, string | null>();
      const next = values.map((value) => {
        if (value == null) return value;
        if (!becomes.has(value)) {
          becomes.set(
            value,
            hasMatch(value, finder.pattern)
              ? storedValue(
                  recordId,
                  field.column,
                  replaceMatches(value, finder, replacement),
                )
              : value,
          );
        }
        return becomes.get(value) ?? null;
      });
      set((s) => {
        const n = s.records[recordId];
        if (n) n.values[field.column] = next;
        // An expanded value stays expanded under what it has become, as an
        // edited one does (see `commitDistinct`). Every value moves before any
        // lands, since one may become what another was.
        const landing: string[] = [];
        for (const [from, to] of becomes) {
          const fromId = distinctItemId(recordId, field.key, from);
          if (from === to || !s.expanded[fromId]) continue;
          delete s.expanded[fromId];
          if (to != null && to !== "") {
            landing.push(distinctItemId(recordId, field.key, to));
          }
        }
        for (const id of landing) s.expanded[id] = true;
        s.findReplace = null;
        // An edit to one of those values in progress has been overtaken.
        const edit = s.distinctEdit;
        if (edit?.recordId === recordId && edit.column === field.column) {
          s.editing = null;
          s.distinctEdit = null;
          s.autocomplete = null;
        }
      });
      if (selectSharedValue(get(), recordId, field.column) !== VARIED) {
        setExpandedItem(fieldItemId(recordId, field.key), false);
      }
    },
  };

  return model;
}
