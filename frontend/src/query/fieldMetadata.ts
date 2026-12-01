// What the user has customized about a table's fields in the record editor —
// `metadata.field` in the database — and the arithmetic behind it. Pure, like the
// rest of `query/`: the app store holds this, and the form renders through it.
//
// The app has its own defaults for its tables' fields (`builtIns/fields.ts`):
// which are hidden, their order, and what their embedded records show. A row of
// the user's overrides them a column at a time, a null column meaning "the
// app's" (`FieldOverride`). The two merge into the effective metadata
// (`FieldMetadata`) that the forms read. A field with neither behaves as it does
// in a database that has never been customized: visible, in its default place,
// with its embedded records as the form generates them. A row can also name a
// field that no longer exists, which nothing here ever asks about.

import type { FieldMetadataRow, FieldOrder, FieldRef } from "api-client";
import { fieldRef, type FormField } from "./recordForm";
import { qualifiedTableName } from "./schema";
import { byOrder, materializeOrders, moveOrders } from "./sortKeys";

/** What's in force for one field: the user's override over the app's built-in
 * over the form's own default. */
export interface FieldMetadata {
  visible: boolean;
  /** The field's sort key, or null where nothing places it. */
  order: number | null;
  /** Querydown for the display section of the query behind the field's embedded
   * records, or null to go by what the form generates. */
  display: string | null;
  /** Querydown for that query's sorting section, likewise. */
  sorting: string | null;
}

/** The two parts of a field's embedded records the user can write Querydown for. */
export type EmbedSection = "display" | "sorting";

/** A field nothing has been customized about, by the app or the user. */
export function defaultFieldMetadata(): FieldMetadata {
  return { visible: true, order: null, display: null, sorting: null };
}

/** A table's fields, as in force, by {@link fieldRefKey}. */
export type TableMetadata = Readonly<Record<string, FieldMetadata>>;

/** Every table's fields, as in force, by table name. */
export type MetadataByTable = Readonly<Record<string, TableMetadata>>;

/** What the user has set about one field: its row of `metadata.field`. A null
 * column is "the app's": the built-in's value where there is one
 * (`builtIns/fields.ts`), else the form's default. A row with nothing left to
 * override is deleted. */
export interface FieldOverride {
  visible: boolean | null;
  /** The field's sort key. The user's keys are the table's order only when one
   * of them is set (see {@link isArranged}). */
  order: number | null;
  display: string | null;
  sorting: string | null;
}

/** A row that overrides nothing yet. */
export function emptyFieldOverride(): FieldOverride {
  return { visible: null, order: null, display: null, sorting: null };
}

/** Whether `row` overrides nothing, so it's deleted. */
export const overridesNothing = (row: FieldOverride): boolean =>
  row.visible === null &&
  row.order === null &&
  row.display === null &&
  row.sorting === null;

/** A table's rows of the user's, by {@link fieldRefKey}. */
export type TableOverrides = Readonly<Record<string, FieldOverride>>;

/** Every table's rows of the user's, by table name. */
export type OverridesByTable = Readonly<Record<string, TableOverrides>>;

/** Whether the user has arranged a table's fields: once any of their rows
 * holds a sort key, their keys are the order, and the app's are set aside. The
 * order is all or nothing, so a later release can't reshuffle fields the user
 * placed. */
export function isArranged(rows: TableOverrides | undefined): boolean {
  return (
    rows !== undefined && Object.values(rows).some((r) => r.order !== null)
  );
}

/** The metadata of a table with none — one shared object, so a selector falling
 * back to it returns the same reference every time. */
export const NO_TABLE_METADATA: TableMetadata = {};

/** A field's identity as one string, for looking it up in a {@link TableMetadata}.
 * Two different fields never share one, whatever their columns are named: the
 * length of the array tells a column from a link, a contextual query and a
 * computed column are objects rather than arrays, and JSON keeps the parts
 * apart. */
export function fieldRefKey(field: FieldRef): string {
  if ("contextualQuery" in field) {
    return JSON.stringify({ contextualQuery: field.contextualQuery });
  }
  if ("computedColumn" in field) {
    return JSON.stringify({ computedColumn: field.computedColumn });
  }
  return JSON.stringify(
    "columnName" in field
      ? [field.columnName]
      : [field.multiLink.relatedTableName, field.multiLink.fkColumnName],
  );
}

/** The rows `metadata.field.list` returns, keyed for lookup. */
export function groupFieldMetadata(
  rows: readonly FieldMetadataRow[],
): OverridesByTable {
  const tables: Record<string, Record<string, FieldOverride>> = {};
  for (const { schemaName, tableName, field, ...metadata } of rows) {
    const table = qualifiedTableName(schemaName, tableName);
    (tables[table] ??= {})[fieldRefKey(field)] = metadata;
  }
  return tables;
}

/** One field whose embedded records no longer say what they said. */
export interface EmbedChange {
  table: string;
  /** The field, by {@link fieldRefKey}. */
  fieldKey: string;
}

/** What {@link embedChanges} compares of a field. */
type EmbedParts = Pick<FieldMetadata, "display" | "sorting">;

/** The fields whose display or sorting differs between `previous` and `next`. A
 * table holding the same reference is passed over, which is nearly all of them,
 * since a write replaces only its own path. */
export function embedChanges(
  previous: Readonly<Record<string, Readonly<Record<string, EmbedParts>>>>,
  next: Readonly<Record<string, Readonly<Record<string, EmbedParts>>>>,
): EmbedChange[] {
  const changes: EmbedChange[] = [];
  for (const table of new Set([
    ...Object.keys(previous),
    ...Object.keys(next),
  ])) {
    const [before, after] = [previous[table], next[table]];
    if (before === after) continue;
    for (const fieldKey of new Set([
      ...Object.keys(before ?? {}),
      ...Object.keys(after ?? {}),
    ])) {
      const [a, b] = [before?.[fieldKey], after?.[fieldKey]];
      if (
        (a?.display ?? null) !== (b?.display ?? null) ||
        (a?.sorting ?? null) !== (b?.sorting ?? null)
      ) {
        changes.push({ table, fieldKey });
      }
    }
  }
  return changes;
}

export function isFieldHidden(
  metadata: TableMetadata,
  field: FieldRef,
): boolean {
  return metadata[fieldRefKey(field)]?.visible === false;
}

/** Whether any field of any table is hidden. */
export function anyFieldHidden(metadata: MetadataByTable): boolean {
  return Object.values(metadata).some((table) =>
    Object.values(table).some((field) => !field.visible),
  );
}

/** `items`, given in their default order, in the order the user has arranged
 * them (see `sortKeys.ts`). */
function byFieldOrder<T>(
  items: readonly T[],
  refOf: (item: T) => FieldRef,
  metadata: TableMetadata,
): T[] {
  return byOrder(items, (item) => metadata[fieldRefKey(refOf(item))]?.order);
}

/** `fields`, given in their default order, in the order the user has arranged
 * them. A field the table gained after being arranged lands at the end. */
export function orderFields<F extends FormField>(
  fields: readonly F[],
  metadata: TableMetadata,
): F[] {
  return byFieldOrder(fields, fieldRef, metadata);
}

/** The fields a form shows, in the order it shows them. */
export function arrangeFields<F extends FormField>(
  fields: readonly F[],
  metadata: TableMetadata,
  showHidden: boolean,
): F[] {
  return orderFields(
    showHidden
      ? fields
      : fields.filter((field) => !isFieldHidden(metadata, fieldRef(field))),
    metadata,
  );
}

/** The sort keys that put field `added` at the end of its table's fields, `refs`
 * — where a field the user has just added belongs. It's given a key of its own
 * even where the default order would put it last already: a contextual query's
 * place by default follows its name, which the user can change.
 *
 * When every other field has a sort key, only `added` needs one, after the last
 * of them. Otherwise every field is resequenced to 1…n with `added` last, leaving
 * out those already holding their new key, as {@link fieldMoveOrders} does. */
export function appendFieldOrders(
  refs: readonly FieldRef[],
  metadata: TableMetadata,
  added: FieldRef,
): FieldOrder[] {
  const key = fieldRefKey(added);
  const others = byFieldOrder(
    refs.filter((ref) => fieldRefKey(ref) !== key),
    (ref) => ref,
    metadata,
  );
  const orderOf = (ref: FieldRef) => metadata[fieldRefKey(ref)]?.order ?? null;
  const orders = others.map(orderOf);
  if (orders.every((order) => order !== null)) {
    const last = Math.max(0, ...(orders as number[]));
    const own = orderOf(added);
    return own !== null && own > last
      ? []
      : [{ field: added, order: last + 1 }];
  }
  return [...others, added].flatMap((field, i) =>
    orderOf(field) === i + 1 ? [] : [{ field, order: i + 1 }],
  );
}

/** The sort keys that put field `moved` between the fields shown just above and
 * just below where it was dropped, either of which is `undefined` at an edge.
 * `refs` is all of the table's fields in their default order, and empty is what
 * comes back when `moved` would go nowhere.
 *
 * The form may be showing fewer fields than the table has, since hidden fields
 * and a nested record's contextual filter leave gaps. The field goes right beside
 * the neighbor it was dropped next to, ahead of anything hidden between the two.
 *
 * When every field already has a sort key, only `moved` needs a new one, between
 * those of the fields now on either side of it. Otherwise, or when those two are
 * too close for a value to fit between them, every field is resequenced to 1…n in
 * the new order, leaving out those already holding their new key. */
export function fieldMoveOrders(
  refs: readonly FieldRef[],
  metadata: TableMetadata,
  moved: FieldRef,
  above: FieldRef | undefined,
  below: FieldRef | undefined,
): FieldOrder[] {
  return moveOrders(
    refs,
    fieldRefKey,
    (ref) => metadata[fieldRefKey(ref)]?.order,
    moved,
    above,
    below,
  ).map(({ item, order }) => ({ field: item, order }));
}

/** `orders`, the sort keys a move or an addition writes on a table the user
 * hasn't arranged yet, with every other field's key as it's in force — the
 * app's — so that the write arranges the table as it's shown, and only the
 * field moved or added changes its place. `metadata` is the table's fields in
 * force. On an arranged table, or with nothing to write, `orders` itself. */
export function materializeFieldOrders(
  refs: readonly FieldRef[],
  metadata: TableMetadata,
  orders: readonly FieldOrder[],
): FieldOrder[] {
  return materializeOrders(
    refs,
    fieldRefKey,
    (ref) => metadata[fieldRefKey(ref)]?.order,
    orders.map(({ field, order }) => ({ item: field, order })),
  ).map(({ item, order }) => ({ field: item, order }));
}

/** `metadata` after its table's computed column `from` is renamed `to`: what's
 * customized about the column's field goes on under the new name, as the
 * database's row does (`metadata.computed_column.rename`). `metadata` itself,
 * when nothing is customized about it. */
export function renameComputedField<M>(
  metadata: Readonly<Record<string, M>>,
  from: string,
  to: string,
): Readonly<Record<string, M>> {
  const before = fieldRefKey({ computedColumn: from });
  if (!Object.hasOwn(metadata, before)) return metadata;
  const { [before]: moved, ...rest } = metadata;
  return { ...rest, [fieldRefKey({ computedColumn: to })]: moved };
}

/** `metadata` without what's customized about `field`, which is gone. */
export function withoutField<M>(
  metadata: Readonly<Record<string, M>>,
  field: FieldRef,
): Readonly<Record<string, M>> {
  const key = fieldRefKey(field);
  if (!Object.hasOwn(metadata, key)) return metadata;
  const rest = { ...metadata };
  delete rest[key];
  return rest;
}
