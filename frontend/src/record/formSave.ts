// Turning the form's unsaved work into a DML request.
//
// The form holds its changes as a tree of records (`formModel.ts`); the DML API
// takes one flat, ordered list of operations, run in a single transaction. This
// module is the translation — tree in, operations out — and it's pure, so the
// ordering rules that make a request valid are unit-testable without a store, a
// DOM or a backend.
//
// Three rules decide the order:
//
// - **Deletes first, deepest first.** The API never cascades: a delete fails if
//   any row still references the record. So the records hanging off a deleted
//   one go before it, and all the deletes go before the inserts — so that
//   re-entering a record the user just removed can't collide with the row it's
//   replacing on a unique constraint.
// - **A referenced insert comes before the reference to it.** A record the form
//   is creating has no id yet, so whatever points at it carries
//   `{ id: <operation id> }` instead, which the server only resolves backwards.
// - **A record comes before the records that point back at it.** A new child of
//   a multi-record field carries its parent's id, so the parent goes first.
//
// What the planner does *not* do is discover records it was never shown: a
// deleted record whose children were never loaded is sent on its own, and the
// server rejects it as a dangling reference. That error lands in the form like
// any other.
//
// A node standing for several records (the editor on a multi-row selection, or
// one row of a multi-record field standing for what several base records each
// say) needs no rule of its own: an operation names one record, so the node
// yields one per record it holds — each with its own `where` and its own changed
// columns, which for an edit made across all of them is the same column with the
// same value. A node being *created* likewise inserts one record apiece, and a
// new child of such a node carries the parent record at its own index, since the
// two are aligned: the nth record of the row belongs to the nth base record.
// Everything above still holds, record by record.
//
// A contextual query's field lists records too, which the user can open and edit
// in place but neither add to nor remove from: they're planned as records in their
// own right, owing nothing to the record they were found for.
//
// One such node can hold *several* linked records under a single scalar linked
// record field, though — one per distinct value, when its records point at
// different ones and the user opened them to compare. Each is an ordinary
// record being updated in place, so each is planned like any other; only the
// one the field actually points at is a reference for it to resolve.

import type { DmlOperation, JsonValue } from "api-client";
import type {
  AttachmentField,
  PrimitiveField,
  RecordKey,
  ScalarLinkField,
} from "../query/recordForm";
import { dmlTable } from "../query/schema";
import { listId, ROOT_ID, scalarChildId, variedChildIds } from "./formIds";
import type { ListNode, RecordNode } from "../stores/recordForm/state";

/** The slice of the form's state the planner reads: nodes by id, however they
 * happen to be stored. */
export interface FormTree {
  record: (id: string) => RecordNode | undefined;
  list: (id: string) => ListNode | undefined;
}

/** Where one operation's returned row belongs: the node it was planned from,
 * and which of that node's records it wrote — a node standing for several
 * records produces one operation each. */
export interface SaveTarget {
  recordId: string;
  index: number;
}

/** A request to save the form, and what the answer means for it. */
export interface SavePlan {
  operations: DmlOperation[];
  /** Operation id → the record that operation writes, so the row it returns can
   * be folded back into the right place. */
  saved: ReadonlyMap<string, SaveTarget>;
  /** The records being created — the ones that become real, with a key and a
   * preview of their own, once the request succeeds. */
  created: readonly string[];
  /** The records being deleted, whose nodes go once the request succeeds. */
  deleted: readonly string[];
}

/** A record's `where` clause: the columns that identify it, as loaded. */
function keyObject(key: RecordKey): Record<string, JsonValue> {
  return Object.fromEntries(key.map((part) => [part.column, part.value]));
}

/** One column's value as the API takes it. Everything travels as the string the
 * form holds — the server binds text and lets the database cast it to the
 * column's own type.
 *
 * An empty box means "no value" wherever NULL is allowed; only a NOT NULL text
 * column keeps the empty string, that being the only empty it can hold. */
function columnValue(
  field: PrimitiveField | ScalarLinkField | AttachmentField,
  value: string | null | undefined,
): JsonValue {
  if (value == null) return null;
  if (value !== "") return value;
  const isText = field.kind === "primitive" && field.valueType === "text";
  return isText && !field.nullable ? "" : null;
}

/** The records one scalar linked record field opened into when the records of
 * `node` turned out to point at *different* ones — a node per distinct value,
 * each a record the user can edit in place. Only the ones the form actually
 * holds; a field they agree on has none of them, and an unopened one has none
 * either.
 *
 * Derived from the column's values rather than from a list the model keeps, so
 * the planner finds them the same way the form made them. */
function variedRecords(
  tree: FormTree,
  recordId: string,
  node: RecordNode,
  field: ScalarLinkField,
): string[] {
  return variedChildIds(recordId, field.key, node.values[field.column]).filter(
    (id) => tree.record(id) !== undefined,
  );
}

/** Every record hanging off `node` that the form has loaded: the children of its
 * multi-record fields, including the ones the user has already removed (still in
 * the database until this request lands). */
function dependents(tree: FormTree, recordId: string, node: RecordNode) {
  const ids: string[] = [];
  for (const field of node.fields) {
    if (field.kind !== "multiRecord") continue;
    const list = tree.list(listId(recordId, field.key));
    if (!list) continue;
    ids.push(...list.childIds, ...list.removed);
  }
  return ids;
}

/** The DML request that saves everything the user has changed in one form, or
 * an empty operation list when they've changed nothing. */
export function planSave(tree: FormTree, rootId: string = ROOT_ID): SavePlan {
  const operations: DmlOperation[] = [];
  const saved = new Map<string, SaveTarget>();
  const created: string[] = [];
  const deleted: string[] = [];
  let seq = 0;
  const nextOpId = () => `op${++seq}`;

  // ── Deletes ────────────────────────────────────────────────────────────────

  /** Deletes one record, preceded by everything the form knows to be hanging off
   * it. A record the form merely invented and then dropped never reached the
   * database, so it needs no operation at all. */
  const planDelete = (recordId: string) => {
    const node = tree.record(recordId);
    if (!node || node.isNew) return;
    const keys = node.keys.filter((key) => key.length > 0);
    if (keys.length === 0) return;
    for (const child of dependents(tree, recordId, node)) planDelete(child);
    deleted.push(recordId);
    for (const key of keys) {
      operations.push({
        operation: "delete",
        id: nextOpId(),
        ...dmlTable(node.table),
        where: keyObject(key),
      });
    }
  };

  /** Walks the live tree for records the user has removed from a multi-record
   * field, at any depth. */
  const planRemovals = (recordId: string) => {
    const node = tree.record(recordId);
    if (!node) return;
    for (const field of node.fields) {
      if (field.kind === "scalarLink") {
        planRemovals(scalarChildId(recordId, field.key));
        for (const id of variedRecords(tree, recordId, node, field)) {
          planRemovals(id);
        }
      } else if (field.kind === "multiRecord") {
        const list = tree.list(listId(recordId, field.key));
        if (!list) continue;
        for (const child of list.removed) planDelete(child);
        for (const child of list.childIds) planRemovals(child);
      } else if (field.kind === "contextQuery") {
        for (const child of tree.list(listId(recordId, field.key))?.childIds ??
          []) {
          planRemovals(child);
        }
      }
    }
  };

  // ── Inserts and updates ────────────────────────────────────────────────────

  /** Plans one record and everything under it, returning the id of the operation
   * that *creates* it — which only a record being created has, and which is what
   * anything pointing at it references.
   *
   * `context` is the foreign key tying a new record to the record it's being
   * created under: the column a multi-record field filters on, which the child's
   * own form hides precisely because it isn't the user's to fill in. It carries
   * one value per record the *parent* node stands for, which a new row under it
   * is aligned to record for record. */
  const planRecord = (
    recordId: string,
    context?: { column: string; values: readonly JsonValue[] },
  ): string | undefined => {
    const node = tree.record(recordId);
    if (!node) return undefined;

    // The records this one points at go first: a reference only resolves against
    // an operation that has already run.
    const links: Record<string, JsonValue> = {};
    for (const field of node.fields) {
      if (field.kind !== "scalarLink") continue;
      // The records a *disagreeing* field was opened into are planned too: each
      // is a record the user could have edited in place. None of them is being
      // created, and none of them is the one value this field is about, so none
      // is a reference for it to resolve.
      for (const id of variedRecords(tree, recordId, node, field)) {
        planRecord(id);
      }
      const childId = scalarChildId(recordId, field.key);
      if (!tree.record(childId)) continue;
      const opId = planRecord(childId);
      if (opId !== undefined) links[field.column] = { id: opId };
    }

    // What each record of the node has to write: its own changed columns,
    // against its own baseline. A record being created sends everything it has
    // instead — the database supplies the rest.
    const values = node.keys.map((_, index) => {
      const changed: Record<string, JsonValue> = {};
      for (const field of node.fields) {
        if (
          field.kind === "multiRecord" ||
          field.kind === "contextQuery" ||
          field.kind === "computed"
        ) {
          continue;
        }
        const current = node.values[field.column]?.[index] ?? null;
        const value = columnValue(field, current);
        if (node.isNew) {
          if (value !== null) changed[field.column] = value;
        } else if (current !== (node.original[field.column]?.[index] ?? null)) {
          changed[field.column] = value;
        }
      }
      // A record the form is creating for a link is created once, and every
      // record of the node comes to point at it.
      Object.assign(changed, links);
      if (node.isNew && context) {
        changed[context.column] = context.values[index] ?? null;
      }
      return changed;
    });

    /** The operation creating each record of this node — empty for a node that
     * already exists. What points back at this node reads it by index. */
    const insertIds: string[] = [];
    if (node.isNew) {
      // One insert per record the node stands for: adding to a multi-record
      // field across several base records files one new record under each.
      node.keys.forEach((_, index) => {
        const id = nextOpId();
        insertIds.push(id);
        operations.push({
          operation: "insert",
          id,
          ...dmlTable(node.table),
          values: values[index] ?? {},
        });
        saved.set(id, { recordId, index });
      });
      created.push(recordId);
    } else {
      node.keys.forEach((key, index) => {
        if (Object.keys(values[index]).length === 0) return;
        const id = nextOpId();
        operations.push({
          operation: "update",
          id,
          ...dmlTable(node.table),
          where: keyObject(key),
          values: values[index],
        });
        saved.set(id, { recordId, index });
      });
    }

    // The records that point back at this one go after it, so a new child can
    // carry the id this operation is about to produce. Every inferred link
    // points at `<table>.id`, so that — not this record's key, which may be
    // composite — is what a child carries. One per record this node stands for,
    // since a new child row holds one record for each of them.
    for (const field of node.fields) {
      // The records a contextual query found are records like any other, which
      // the user may have edited in place — but nothing ties them to this one.
      if (field.kind === "contextQuery") {
        for (const child of tree.list(listId(recordId, field.key))?.childIds ??
          []) {
          planRecord(child);
        }
        continue;
      }
      if (field.kind !== "multiRecord") continue;
      const list = tree.list(listId(recordId, field.key));
      if (!list) continue;
      const parents: JsonValue[] = node.keys.map((_, index) => {
        const insert = insertIds[index];
        return insert !== undefined
          ? { id: insert }
          : (node.values["id"]?.[index] ?? null);
      });
      for (const child of list.childIds) {
        planRecord(child, { column: field.column, values: parents });
      }
    }
    // What anything pointing *at* this node references. A link is only ever to
    // one record, and only a node holding exactly one is ever linked to.
    return insertIds[0];
  };

  planRemovals(rootId);
  planRecord(rootId);
  return { operations, saved, created, deleted };
}
