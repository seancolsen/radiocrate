// Reads over one form's state — pure functions of a `FormState` snapshot.
// Components call them inside
// `useFormState(model, (s) => …)`; the model's own actions call them on
// `get()`.
//
// Every one returns a primitive or a reference already in state, except
// `selectFormSummary`, which builds a fresh object (state management rule 2) —
// the forms store compares it shallowly, and nothing renders from it directly.

import type { AttachmentRow } from "api-client";
import type { Section } from "../../query/definition";
import { isFieldHidden, type MetadataByTable } from "../../query/fieldMetadata";
import {
  fieldRef,
  type FormField,
  type ScalarLinkField,
} from "../../query/recordForm";
import {
  fieldItemId,
  listId,
  ROOT_ID,
  scalarChildId,
  variedChildIds,
} from "../../record/formIds";
import {
  isShared,
  shared,
  VARIED,
  type ColumnValues,
  type SharedValue,
} from "../../record/formValues";
import { recordDescriptor } from "../../query/tabNames";
import type { RecordFormSummary } from "../forms";
import type {
  DistinctEdit,
  FindReplace,
  EmbedNode,
  FormState,
  ListNode,
  RecordNode,
} from "./state";

/** A record node by id — `undefined` before it exists (nothing expanded yet). */
export const selectRecord = (
  s: FormState,
  id: string,
): RecordNode | undefined => s.records[id];

/** A child list by id, likewise. */
export const selectList = (s: FormState, id: string): ListNode | undefined =>
  s.lists[id];

/** An embedded record's preview by id, likewise. */
export const selectEmbed = (s: FormState, id: string): EmbedNode | undefined =>
  s.embeds[id];

/** What one field of a node shows: the value its records share, `VARIED` when
 * they don't share one, `undefined` before it loads (see `formValues.ts`). */
export const selectSharedValue = (
  s: FormState,
  recordId: string,
  column: string,
): SharedValue => shared(s.records[recordId]?.values[column]);

/** How many database records a node stands for: one, ordinarily; as many as the
 * result-row selection holds, at the root; and — for a row of a multi-record
 * field — as many as agreed on everything but which base record they hang off
 * (`record/childGroups.ts`). */
export const selectRecordCount = (s: FormState, recordId: string): number =>
  s.records[recordId]?.keys.length ?? 0;

/** The least and greatest number of related records a multi-record field has,
 * across the records its node stands for. `undefined` before the counts land.
 *
 * Two selectors over one private reading rather than one returning a range:
 * a selector returns a primitive (state management rule 2), and a fresh
 * `{ min, max }` would re-render its row on every write to the form. */
function countRange(
  s: FormState,
  recordId: string,
  fieldKey: string,
): [number, number] | undefined {
  const counts = s.records[recordId]?.counts[fieldKey];
  if (!counts || counts.length === 0) return undefined;
  return [Math.min(...counts), Math.max(...counts)];
}

export const selectCountMin = (
  s: FormState,
  recordId: string,
  fieldKey: string,
): number | undefined => countRange(s, recordId, fieldKey)?.[0];

export const selectCountMax = (
  s: FormState,
  recordId: string,
  fieldKey: string,
): number | undefined => countRange(s, recordId, fieldKey)?.[1];

/** One value a node's records hold in a column, and how many of them hold it. */
export interface DistinctValue {
  value: string | null;
  count: number;
}

/** Nothing to choose between — one shared reference, so a caller falling back
 * to it gets the same value every time. */
const NO_DISTINCT_VALUES: readonly DistinctValue[] = [];

/** The values a node's records hold in one column, when they don't all hold the
 * same one: the commonest first, ties broken by the values themselves. Empty
 * when they agree, or before the column loads — a value every record holds is
 * not a choice to be offered.
 *
 * Pure in the column's values rather than a selector over the whole state,
 * because it builds a list: a component reads the column — a reference already
 * in state (state management rule 2) — and `useMemo`s this over it, so the rows
 * it renders survive every write that isn't to that column. */
export function distinctValues(
  values: ColumnValues | undefined,
): readonly DistinctValue[] {
  if (!values || values.length === 0) return NO_DISTINCT_VALUES;
  const counts = new Map<string | null, number>();
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  if (counts.size === 1) return NO_DISTINCT_VALUES;
  return Array.from(counts.entries())
    .map(([value, count]) => ({ value, count }))
    .sort(
      (a, b) =>
        b.count - a.count || String(a.value).localeCompare(String(b.value)),
    );
}

/** The edit to one of a column's distinct values that is in progress, or null —
 * a reference already in state. A {@link FormState.distinctEdit} left behind by
 * an edit that something else has since replaced (another field's editor
 * opening) no longer counts. */
export function selectDistinctEdit(
  s: FormState,
  recordId: string,
  column: string,
): DistinctEdit | null {
  const edit = s.distinctEdit;
  return edit !== null &&
    s.editing === edit.itemId &&
    edit.recordId === recordId &&
    edit.column === column
    ? edit
    : null;
}

/** The text of one distinct value's box: the value itself, or, while it's the
 * one being edited, what the records it's writing to hold by now. */
export function selectDistinctText(
  s: FormState,
  itemId: string,
  value: string | null,
): string {
  const edit = s.editing === itemId ? s.distinctEdit : null;
  const current = edit
    ? s.records[edit.recordId]?.values[edit.column]?.[edit.indices[0]]
    : value;
  return current ?? "";
}

/** The find-and-replace panel open on `itemId` (a field's), or null — a
 * reference already in state. */
export const selectFindReplace = (
  s: FormState,
  itemId: string,
): FindReplace | null =>
  s.findReplace?.itemId === itemId ? s.findReplace : null;

/** Whether the field in edit mode can offer autocomplete, the same for a field's
 * own editor and a distinct value's. It has to be a plain column (a linked record
 * is picked, not typed) that doesn't require a value of its own on each record,
 * since suggesting another record's value would only offer a conflict, and hold
 * one line of text: suggestions are all whole values, nothing to continue a
 * second line with. */
export function selectCanAutocomplete(s: FormState): boolean {
  const { editing, distinctEdit } = s;
  if (editing === null) return false;
  const distinct = distinctEdit?.itemId === editing ? distinctEdit : null;
  const recordId =
    distinct?.recordId ??
    Object.keys(s.records).find((id) =>
      s.records[id].fields.some((f) => fieldItemId(id, f.key) === editing),
    );
  if (recordId === undefined) return false;
  const field = distinct
    ? selectFieldOf(s, recordId, distinct.fieldKey)
    : s.records[recordId].fields.find(
        (f) => fieldItemId(recordId, f.key) === editing,
      );
  if (field?.kind !== "primitive" || field.readOnly || field.unique) {
    return false;
  }
  const text = distinct
    ? selectDistinctText(s, editing, distinct.from)
    : selectSharedValue(s, recordId, field.column);
  return !(typeof text === "string" && text.includes("\n"));
}

/** Whether `itemId` is in edit mode, with its text box in autocomplete mode. */
export function selectIsAutocompleting(s: FormState, itemId: string): boolean {
  return s.editing === itemId && s.autocomplete === itemId;
}

/** A column's values as its list of distinct values shows them: as they are,
 * except that the records an edit in progress is writing to still read as the
 * value they held when it began. So the list holds still while the user types —
 * the row being edited keeps its place, and isn't merged into another row (or
 * the whole field back into one value, closing the editor) just because the
 * text passes through a value some other records hold. A fresh array while an
 * edit is in progress; the column itself otherwise. */
export function listedValues(
  values: ColumnValues | undefined,
  edit: DistinctEdit | null,
): ColumnValues | undefined {
  if (!values || !edit) return values;
  const listed = [...values];
  for (const i of edit.indices) listed[i] = edit.from;
  return listed;
}

/** How many of them there are — the primitive a row shows in place of the one
 * value it hasn't got. */
export const selectDistinctCount = (
  s: FormState,
  recordId: string,
  column: string,
): number =>
  distinctValues(
    listedValues(
      s.records[recordId]?.values[column],
      selectDistinctEdit(s, recordId, column),
    ),
  ).length;

/** Whether a scalar field shows its distinct values rather than one value: the
 * records disagree about it, or one of its distinct values is being edited —
 * which may have brought them into agreement for now, but the list stays up
 * under the editor until the edit is done. */
export const selectListsDistinct = (
  s: FormState,
  recordId: string,
  column: string,
): boolean =>
  selectSharedValue(s, recordId, column) === VARIED ||
  selectDistinctEdit(s, recordId, column) !== null;

/** Whether a field's row has anything to expand, given the form's state and
 * whether its collapsed value is cut off — which only the rendered row can say. */
export function selectFieldExpandable(
  s: FormState,
  recordId: string,
  field: FormField,
  overflowing: boolean,
): boolean {
  if (field.kind === "contextQuery") return selectRunsContextQuery(s, recordId);
  // A computed column opens onto the editor of its expression, whatever it
  // came to.
  if (field.kind === "computed") return true;
  if (field.kind === "multiRecord") {
    // A field with no records anywhere has nothing to open — one base record
    // having some is enough — and one whose table has no record identity at all
    // can be counted but not listed.
    const most = selectCountMax(s, recordId, field.key) ?? 0;
    return most > 0 && field.keyColumns.length > 0;
  }
  // A scalar field the records disagree on opens into the distinct values they
  // hold, whichever kind it is — that list is the only way such a field gets a
  // value at all, so it always opens.
  if (selectListsDistinct(s, recordId, field.column)) return true;
  // Otherwise an attachment field shows all it holds in its row.
  if (field.kind === "attachment") return false;
  if (field.kind === "scalarLink") {
    return selectHasLinkedRecord(s, recordId, field);
  }
  return field.valueType === "text" && overflowing;
}

/** Whether a record's contextual queries can run: it's one record, whose key is
 * what `@id` stands for — not several, which would make `@id` several values, nor
 * one the form is creating, which has no key yet. Until they run, there's no
 * telling whether they find anything, so this is all that makes one expandable. */
export function selectRunsContextQuery(
  s: FormState,
  recordId: string,
): boolean {
  const node = s.records[recordId];
  return node !== undefined && !node.isNew && node.keys.length === 1;
}

/** How many records a contextual query found for a record, once it has run —
 * `undefined` before, there being no telling. For a query whose rows aren't
 * records (`ListNode.rows`), how many rows. */
export function selectContextCount(
  s: FormState,
  recordId: string,
  fieldKey: string,
): number | undefined {
  const list = s.lists[listId(recordId, fieldKey)];
  if (list?.status !== "loaded") return undefined;
  return (list.rows ?? list.childIds).length;
}

/** What a computed column's field shows: the value its column came to for
 * every record, `VARIED` when it differs between them, `undefined` until it's
 * read (see `formValues.ts`). */
export const selectComputedValue = (
  s: FormState,
  recordId: string,
  fieldKey: string,
): SharedValue => shared(s.records[recordId]?.computed[fieldKey]?.values);

/** How many different values a computed column came to across the records. */
export const selectComputedDistinct = (
  s: FormState,
  recordId: string,
  fieldKey: string,
): number =>
  new Set(s.records[recordId]?.computed[fieldKey]?.values ?? []).size;

/** Why a computed column couldn't be computed for a record, or null. */
export const selectComputedError = (
  s: FormState,
  recordId: string,
  fieldKey: string,
): string | null => s.records[recordId]?.computed[fieldKey]?.error ?? null;

/** Whether a computed column's value is on its way with nothing to show in
 * the meantime. */
export const selectComputedLoading = (
  s: FormState,
  recordId: string,
  fieldKey: string,
): boolean => {
  const computed = s.records[recordId]?.computed[fieldKey];
  return computed?.status === "loading" && computed.values === undefined;
};

/** Which section of a query a field's editor is showing, or null while the
 * editor is closed. */
export const selectQueryEditor = (
  s: FormState,
  recordId: string,
  fieldKey: string,
): Section | null => s.queryEditors[fieldItemId(recordId, fieldKey)] ?? null;

/** Whether a field's query editor has been asked to take the caret. */
export const selectQueryEditorFocusAsked = (
  s: FormState,
  recordId: string,
  fieldKey: string,
): boolean => s.queryEditorFocus === fieldItemId(recordId, fieldKey);

/** Whether an item (field or child record) is expanded. */
export const selectIsExpanded = (s: FormState, itemId: string): boolean =>
  s.expanded[itemId] === true;

/** Whether an embedded record is part of the selection. */
export const selectIsSelected = (s: FormState, itemId: string): boolean =>
  s.selection.includes(itemId);

/** A node's field by key. */
export const selectFieldOf = (
  s: FormState,
  recordId: string,
  fieldKey: string,
): FormField | undefined =>
  s.records[recordId]?.fields.find((f) => f.key === fieldKey);

/** Whether a field is beyond what the form will do to several records at once:
 * a scalar field the records disagree on, which has no one value to edit from,
 * clear, or point somewhere else. It still *expands* — into the distinct values
 * the records hold (`RecordFields.tsx`'s `DistinctValues`), each of which the
 * user can edit where it stands, for the records holding it, or take for all of
 * them, which is how such a field gets one value to edit. False for a single record, which can
 * neither disagree with itself nor be a bulk anything — this is the whole of
 * the form's behavioral difference between one record and many.
 *
 * A multi-record field is *not* among them: its records group into rows that
 * say the same thing about every base record they hang off, and editing one row
 * edits all of them (`record/childGroups.ts`). */
export function selectBeyondBulk(
  s: FormState,
  recordId: string,
  field: FormField,
): boolean {
  const node = s.records[recordId];
  if (!node || node.keys.length <= 1) return false;
  if (
    field.kind === "multiRecord" ||
    field.kind === "contextQuery" ||
    field.kind === "computed"
  ) {
    return false;
  }
  return selectSharedValue(s, recordId, field.column) === VARIED;
}

/** Whether a field is out of reach for as long as the form is on more than one
 * record (see {@link selectBeyondBulk}). Always false on a single record. Every
 * modification asks this first; the context menu asks it to gray its entries
 * out. */
export function selectIsBulkBlocked(
  s: FormState,
  recordId: string,
  fieldKey: string,
): boolean {
  const field = selectFieldOf(s, recordId, fieldKey);
  return field !== undefined && selectBeyondBulk(s, recordId, field);
}

/** Whether a scalar linked record field has *one* record to show: one every
 * record the form is on points at, or a new one the user is entering into it.
 * False when they point at different records — that field shows its distinct
 * values instead (see {@link selectBeyondBulk}). */
export function selectHasLinkedRecord(
  s: FormState,
  recordId: string,
  field: ScalarLinkField,
): boolean {
  // Records pointing at *different* records have none to show between them.
  const value = selectSharedValue(s, recordId, field.column);
  if (isShared(value) && value != null && value !== "") return true;
  return s.records[scalarChildId(recordId, field.key)]?.isNew === true;
}

// ── Modification ───────────────────────────────────────────────────────────
//
// Nothing is written to the database until the user saves, so "modified" is a
// question the form answers by comparing what it holds against the baseline it
// loaded — and by remembering the structural edits that no single value
// records (a list gaining or losing a record, a record being created).
//
// The two functions below recurse into each other, so a field reports the
// edits made *inside* it as its own: a star on a collapsed field says there's
// something changed somewhere under it. The recursion only ever visits nodes
// that exist — what the user has opened — and node ids strictly grow as it
// descends, so it terminates.
//
// A record being *created* counts as modified here — its parent's field (a
// dirty list, a changed foreign key) is what a star on *that* field means.
// The record's own star, and its own fields', are a display-layer question:
// the record fields view suppresses those directly, since a record still being
// filled in to insert it has nothing of its own to compare against yet.
//
// Every visible row asks, on every keystroke, so answers are memoized per
// snapshot: Immer gives each write a new root object, so a `WeakMap` keyed on
// the root holds exactly one keystroke's answers, and the whole form's stars
// cost O(nodes) per write however many rows subscribe.

const modifiedCache = new WeakMap<FormState, Map<string, boolean>>();

function memoFor(s: FormState): Map<string, boolean> {
  let memo = modifiedCache.get(s);
  if (!memo) {
    memo = new Map();
    modifiedCache.set(s, memo);
  }
  return memo;
}

/** Whether one column has drifted from its baseline in any of the records the
 * node stands for. */
function columnModified(node: RecordNode, column: string): boolean {
  const values = node.values[column];
  const original = node.original[column];
  if (!values) return false;
  return values.some((value, i) => value !== original?.[i]);
}

function fieldModified(
  s: FormState,
  memo: Map<string, boolean>,
  recordId: string,
  field: FormField,
): boolean {
  const memoKey = `f ${fieldItemId(recordId, field.key)}`;
  const cached = memo.get(memoKey);
  if (cached !== undefined) return cached;
  let result: boolean;
  const node = s.records[recordId];
  if (!node) {
    result = false;
  } else if (field.kind === "computed") {
    // What a computed column computes is never the form's to change.
    result = false;
  } else if (field.kind === "contextQuery") {
    // What the query found can't be added to or taken from, only edited.
    result =
      s.lists[listId(recordId, field.key)]?.childIds.some((child) =>
        recordModified(s, memo, child),
      ) ?? false;
  } else if (field.kind === "multiRecord") {
    const list = s.lists[listId(recordId, field.key)];
    result =
      list !== undefined &&
      (list.dirty ||
        list.childIds.some((child) => recordModified(s, memo, child)));
  } else if (columnModified(node, field.column)) {
    result = true;
  } else if (field.kind === "scalarLink") {
    // The record the field points at, or — when the form's records point at
    // different ones — any of the records its distinct values opened into.
    result =
      recordModified(s, memo, scalarChildId(recordId, field.key)) ||
      variedChildIds(recordId, field.key, node.values[field.column]).some(
        (id) => recordModified(s, memo, id),
      );
  } else {
    result = false;
  }
  memo.set(memoKey, result);
  return result;
}

function recordModified(
  s: FormState,
  memo: Map<string, boolean>,
  recordId: string,
): boolean {
  const memoKey = `r ${recordId}`;
  const cached = memo.get(memoKey);
  if (cached !== undefined) return cached;
  const node = s.records[recordId];
  const result =
    node !== undefined &&
    (node.isNew ||
      node.fields.some((field) => fieldModified(s, memo, recordId, field)));
  memo.set(memoKey, result);
  return result;
}

/** Whether one record carries an unsaved edit, at any depth. */
export function selectRecordModified(s: FormState, recordId: string): boolean {
  return recordModified(s, memoFor(s), recordId);
}

/** Whether one field carries an unsaved edit — its own, or one anywhere in
 * what it expands into. What the red star is drawn from. */
export function selectFieldModified(
  s: FormState,
  recordId: string,
  fieldKey: string,
): boolean {
  const field = selectFieldOf(s, recordId, fieldKey);
  return field !== undefined && fieldModified(s, memoFor(s), recordId, field);
}

/** Whether the form as a whole has unsaved changes. A record being created
 * deeper down is a change by being there, but the record the form itself is
 * creating isn't until the user has filled something in: a blank one is
 * nothing to save, and nothing to keep. */
export function selectFormModified(s: FormState): boolean {
  const root = s.records[ROOT_ID];
  if (!root?.isNew) return selectRecordModified(s, ROOT_ID);
  const memo = memoFor(s);
  return root.fields.some((field) => fieldModified(s, memo, ROOT_ID, field));
}

/** What the forms store mirrors out of this form (see `RecordFormSummary`):
 * whether it holds focus, a selection or its picker, and whether it's modified.
 * A fresh object on every call. */
export function selectFormSummary(s: FormState): RecordFormSummary {
  return {
    focused: s.focused !== null,
    selecting: s.selection.length > 0,
    pickerOpen: s.picker !== null,
    modified: selectFormModified(s),
    canAutocomplete: selectCanAutocomplete(s),
  };
}

/** The root records' UUID `id`s, one per line, for copying — `undefined` when
 * the root's table has no UUID `id` column (or it hasn't loaded yet). */
export function selectRootIds(s: FormState): string | undefined {
  const root = s.records[ROOT_ID];
  const field = root?.fields.find(
    (f) => f.kind === "primitive" && f.column === "id",
  );
  if (field?.kind !== "primitive" || field.valueType !== "uuid") {
    return undefined;
  }
  const ids = root?.values.id?.filter((v): v is string => v !== null);
  return ids && ids.length > 0 ? ids.join("\n") : undefined;
}

/** Whether the user has hidden any field among those this form has opened so
 * far: the root's table, and the table of every record opened within it. A
 * field already left out as a nested record's contextual filter doesn't count,
 * as it isn't there to hide. */
export function selectHasHiddenFields(
  s: FormState,
  metadata: MetadataByTable,
): boolean {
  for (const node of Object.values(s.records)) {
    const table = metadata[node.table];
    if (!table) continue;
    if (node.fields.some((field) => isFieldHidden(table, fieldRef(field))))
      return true;
  }
  return false;
}

/** Whether any field or record in the form is expanded. */
export const selectAnyExpanded = (s: FormState): boolean =>
  Object.values(s.expanded).some(Boolean);

/** A short text describing record `recordId` by its own text fields (its name,
 * its title, …), as a tab named for it would read: what an attachment
 * downloaded from it is named for. `undefined` when there's none, or when the
 * node stands for several records. */
export function selectRecordDescriptor(
  s: FormState,
  recordId: string,
): string | undefined {
  const node = s.records[recordId];
  if (!node || node.keys.length !== 1) return undefined;
  return recordDescriptor(
    node.fields.flatMap((f) =>
      f.kind === "primitive" && f.valueType === "text"
        ? [{ column: f.column, value: node.values[f.column]?.[0] ?? null }]
        : [],
    ),
  );
}

/** The record of attachment `id`, once the form has read it: `null` for one
 * with no record, `undefined` while it's unread. */
export function selectAttachment(
  s: FormState,
  id: string,
): AttachmentRow | null | undefined {
  return s.attachments[id];
}
