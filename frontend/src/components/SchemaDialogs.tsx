import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type JSX,
  type ReactNode,
} from "react";
import type { ConstraintKind, DdlOperation } from "api-client";
import { APP_TABLES } from "../query/appTables";
import { takenComputedNames } from "../query/computedColumns";
import {
  addColumnOperation,
  ATTACHMENT_TYPE_LABEL,
  COLUMN_TYPES,
  columnChangeOperations,
  columnDraft,
  columnNameProblem,
  CONSTRAINT_LABELS,
  constraintProblem,
  inPrimaryKey,
  isAttachmentDraft,
  isOfferedType,
  legalName,
  linkKey,
  linkTargets,
  NEW_COLUMN_DRAFT,
  tableDisplayName,
  tableNameProblem,
  takenTableNames,
  type ColumnDraft,
  type TableConstraint,
} from "../query/ddl";
import { nounFor } from "../query/entityNames";
import { isColumnLocked, isTableLocked } from "../query/locks";
import {
  CURRENT_SCHEMA,
  tableLabel,
  tableRef,
  type SchemaColumn,
  type SchemaTable,
} from "../query/schema";
import { countLabel, tableSummary } from "../query/structure";
import type { SchemaDialog } from "../stores/app";
import { useApp, useAppActions } from "../stores/react";
import { Checkbox } from "./ui/Checkbox";
import { Modal } from "./ui/Modal";
import { cx } from "./ui/cx";

// The dialogs that change the database's structure: a table made, renamed or
// deleted; a column added, edited or deleted; a constraint added or removed.
// The Data structure page raises all of them and the record editor the ones
// about a column (`openSchemaDialog`), and they're drawn here, once, at the
// app's root.
//
// Each sends its change through `runDdl` and closes once it's made. A change
// the server refuses — a value that won't convert to the new type, records
// that share what's to be unique — says why in the dialog, which stays up with
// what the user entered.
//
// Nothing here is offered for what's locked (`query/locks.ts`): whatever
// raises a dialog checks first, and the server checks again.

const INPUT_CLASS =
  "control bg-panel border-edge text-ink placeholder:text-ink-weak focus:border-accent w-full rounded-md outline-none disabled:opacity-60";

const SELECT_CLASS =
  "control bg-panel border-edge text-ink focus:border-accent h-[26px] w-full rounded-md py-0 outline-none disabled:opacity-60";

/** Sends a dialog's change, and tells the dialog how it's going: whether it's
 * on its way (`busy`), and why it was refused (`error`). The dialog closes
 * once the change is made. */
function useDdl(): {
  busy: boolean;
  error: string | null;
  run: (operations: readonly DdlOperation[]) => void;
} {
  const { runDdl, closeSchemaDialog } = useAppActions();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return {
    busy,
    error,
    run: (operations) => {
      if (busy) return;
      if (operations.length === 0) {
        closeSchemaDialog();
        return;
      }
      setBusy(true);
      setError(null);
      void runDdl(operations).then((refusal) => {
        if (refusal === null) closeSchemaDialog();
        else {
          setBusy(false);
          setError(refusal);
        }
      });
    },
  };
}

/** A dialog's frame: its fields, why the change was refused, and the button
 * that confirms (the × backs out). Enter in a field confirms, as the button
 * does. */
function DialogForm(props: {
  title: string;
  width?: string;
  /** The button that confirms: what it says, and whether it deletes. */
  confirm: string;
  danger?: boolean;
  /** Why the change can't be asked for yet, which holds the button back. */
  blocked?: boolean;
  busy: boolean;
  error: string | null;
  onSubmit: () => void;
  children: ReactNode;
}): JSX.Element {
  const { closeSchemaDialog } = useAppActions();
  const formId = useId();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!props.blocked && !props.busy) props.onSubmit();
  };
  return (
    <Modal
      title={props.title}
      onClose={() => closeSchemaDialog()}
      width={props.width ?? "340px"}
      footer={
        // Outside the form, which scrolls, and joined to it by `form`: it's
        // still the form's submit button, the one Enter in a field presses.
        <button
          type="submit"
          form={formId}
          disabled={props.blocked === true || props.busy}
          className={cx(
            "control rounded-md disabled:opacity-40",
            props.danger ? "bg-danger text-white" : "bg-accent text-panel",
          )}
        >
          {props.confirm}
        </button>
      }
    >
      <form id={formId} onSubmit={submit} className="flex flex-col gap-3">
        {props.children}
        {props.error !== null && (
          <p role="alert" className="text-danger text-sm break-words">
            {props.error}
          </p>
        )}
      </form>
    </Modal>
  );
}

/** One labelled control of a dialog, with a quieter line under it. */
function Field(props: {
  label: string;
  /** The id of the control the label is for. */
  htmlFor: string;
  note?: ReactNode;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={props.htmlFor} className="text-ink-weak text-xs">
        {props.label}
      </label>
      {props.children}
      {props.note !== undefined && props.note !== null && (
        <p className="text-ink-weak text-xs">{props.note}</p>
      )}
    </div>
  );
}

/** A name being typed, and what it's saved as when that differs: a name a
 * query can say. Focused as the dialog opens, with what's there selected. */
function NameField(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Why the name can't be used, once something has been typed. */
  problem: string | null;
  note?: string;
}): JSX.Element {
  const id = useId();
  const ref = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const legal = legalName(props.value);
  let note: ReactNode = props.note;
  if (props.value.trim() !== "" && props.problem !== null) {
    note = <span className="text-danger">{props.problem}</span>;
  } else if (legal !== "" && legal !== props.value) {
    note = (
      <>
        Saved as <span className="text-ink font-mono">{legal}</span>, a name a
        query can say.
      </>
    );
  }
  return (
    <Field label={props.label} htmlFor={id} note={note}>
      <input
        ref={ref}
        id={id}
        type="text"
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        className={INPUT_CLASS}
        value={props.value}
        onChange={(e) => props.onChange(e.currentTarget.value)}
      />
    </Field>
  );
}

/** A table's own name, emphasized, as a sentence about it says it. */
function Name(props: { children: ReactNode }): JSX.Element {
  return <span className="font-medium">{props.children}</span>;
}

// ── Tables ──────────────────────────────────────────────────────────────────

function CreateTableDialog(props: { schema: string }): JSX.Element {
  const tables = useApp((s) => s.schema.allTables);
  const [name, setName] = useState("");
  const ddl = useDdl();
  const legal = legalName(name);
  const problem = tableNameProblem(
    legal,
    takenTableNames(tables, props.schema),
  );
  return (
    <DialogForm
      title="New table"
      confirm="Create table"
      blocked={problem !== null}
      busy={ddl.busy}
      error={ddl.error}
      onSubmit={() =>
        ddl.run([
          { op: "createTable", schemaName: props.schema, tableName: legal },
        ])
      }
    >
      <NameField
        label={
          props.schema === CURRENT_SCHEMA
            ? "Name"
            : `Name, in the schema ${props.schema}`
        }
        value={name}
        onChange={setName}
        problem={problem}
        note="It starts with an id column, which tells its records apart."
      />
    </DialogForm>
  );
}

function RenameTableDialog(props: { table: string }): JSX.Element {
  const tables = useApp((s) => s.schema.allTables);
  const ref = tableRef(props.table);
  const [name, setName] = useState(ref.tableName);
  const ddl = useDdl();
  const legal = legalName(name);
  const problem = tableNameProblem(
    legal,
    takenTableNames(tables, ref.schemaName, props.table),
  );
  return (
    <DialogForm
      title="Rename table"
      confirm="Rename"
      blocked={problem !== null}
      busy={ddl.busy}
      error={ddl.error}
      onSubmit={() =>
        ddl.run(
          legal === ref.tableName
            ? []
            : [{ op: "renameTable", ...ref, newName: legal }],
        )
      }
    >
      <NameField
        label="Name"
        value={name}
        onChange={setName}
        problem={problem}
        note="Its settings follow it. A query that names it will need the new name."
      />
    </DialogForm>
  );
}

function DropTableDialog(props: { table: string }): JSX.Element {
  const rowCount = useApp(
    (s) => tableSummary(s.tableSummaries.data, props.table)?.rowCount,
  );
  const ddl = useDdl();
  return (
    <DialogForm
      title="Delete table"
      confirm="Delete table"
      danger
      busy={ddl.busy}
      error={ddl.error}
      onSubmit={() => ddl.run([{ op: "dropTable", ...tableRef(props.table) }])}
    >
      <p className="text-ink text-sm">
        Delete the table <Name>{tableLabel(props.table)}</Name>
        {rowCount !== undefined && rowCount > 0 && (
          <> and its {countLabel(rowCount, "record", "records")}</>
        )}
        ? Its fields&rsquo; settings, computed columns and contextual queries go
        with it, and a query that uses it will stop working.
      </p>
    </DialogForm>
  );
}

// ── Columns ─────────────────────────────────────────────────────────────────

/** What the type control shows when the column's type is typed as SQL. */
const OTHER_TYPE = "other";

/** What the type control shows for an attachment field, which isn't a SQL
 * type but a link to `app.attachment`. */
const ATTACHMENT_TYPE = "attachment";

/** A column's dialog: the one that adds a column to `table`, and, given
 * `column`, the one that changes it. */
function ColumnDialog(props: {
  table: SchemaTable;
  column?: SchemaColumn;
}): JSX.Element {
  const { table, column } = props;
  const tables = useApp((s) => s.schema.allTables);
  const computed = useApp((s) => s.computedColumns.data);
  const [draft, setDraft] = useState<ColumnDraft>(() =>
    column ? columnDraft(column) : NEW_COLUMN_DRAFT,
  );
  // A type the list doesn't offer is typed, and stays typed once it's asked
  // for, whatever is then typed.
  const [typing, setTyping] = useState(() => !isOfferedType(draft.type));
  const ddl = useDdl();
  const linkId = useId();
  const typeId = useId();
  const defaultId = useId();
  const patch = (change: Partial<ColumnDraft>) =>
    setDraft((d) => ({ ...d, ...change }));

  const legal = legalName(draft.name);
  const taken = takenComputedNames(tables, computed, table.name);
  if (column) taken.delete(column.name.toLowerCase());
  const problem = columnNameProblem(legal, taken);

  const targets = linkTargets(tables);
  // An attachment field links, but its link is its type, chosen as one, so it
  // has no "Links to", no Required and no Default.
  const attachment = isAttachmentDraft(draft);
  const wasAttachment = column?.link === APP_TABLES.attachment;
  const linked = attachment
    ? undefined
    : tables.find((t) => t.name === draft.link);
  const key = linked && linkKey(linked);
  const typed = draft.type.trim();
  const operations = column
    ? columnChangeOperations(tables, table.name, column, draft)
    : [addColumnOperation(table.name, draft)];
  // The key of a table has a value in every record, whatever is asked.
  const keyed = column !== undefined && inPrimaryKey(table, column.name);
  const noun = nounFor(table.name, 1) ?? tableLabel(table.name);

  return (
    <DialogForm
      title={column ? "Edit column" : "New column"}
      confirm={column ? "Save" : "Add column"}
      blocked={
        problem !== null ||
        (draft.link === null && typed === "") ||
        (column !== undefined && operations.length === 0)
      }
      busy={ddl.busy}
      error={ddl.error}
      onSubmit={() => ddl.run(operations)}
    >
      <NameField
        label="Name"
        value={draft.name}
        onChange={(name) => patch({ name })}
        problem={problem}
        note={
          column && legal !== column.name && legal !== ""
            ? "A query that names it will need the new name."
            : undefined
        }
      />
      {!attachment && (
        <Field
          label="Links to"
          htmlFor={linkId}
          note={
            key
              ? `It holds the ${key.name} of a record of ${tableLabel(linked.name)}.`
              : undefined
          }
        >
          <select
            id={linkId}
            className={SELECT_CLASS}
            value={draft.link ?? ""}
            onChange={(e) =>
              patch({
                link:
                  e.currentTarget.value === "" ? null : e.currentTarget.value,
              })
            }
          >
            <option value="">Nothing</option>
            {targets.map((target) => (
              <option key={target.name} value={target.name}>
                {tableDisplayName(target.name)}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field
        label="Type"
        htmlFor={typeId}
        note={
          attachment
            ? `Each ${noun} can hold one attachment, uploaded in the record editor.`
            : column && draft.link === null && typed !== (column.type ?? "")
              ? "What it holds is converted. The change is refused if a value can't be."
              : wasAttachment && draft.link === null
                ? "Its attachments' ids stay behind, as text."
                : undefined
        }
      >
        {key ? (
          <input
            id={typeId}
            type="text"
            className={INPUT_CLASS}
            value={key.type ?? ""}
            disabled
            readOnly
          />
        ) : (
          <>
            <select
              id={typeId}
              className={SELECT_CLASS}
              value={
                attachment
                  ? ATTACHMENT_TYPE
                  : typing
                    ? OTHER_TYPE
                    : typed.toUpperCase()
              }
              onChange={(e) => {
                const value = e.currentTarget.value;
                setTyping(value === OTHER_TYPE);
                if (value === ATTACHMENT_TYPE) {
                  patch({ link: APP_TABLES.attachment });
                  return;
                }
                // Another type than Attachment takes its link away.
                const unlink = attachment ? { link: null } : {};
                patch(
                  value === OTHER_TYPE ? unlink : { type: value, ...unlink },
                );
              }}
            >
              {COLUMN_TYPES.map((option) => (
                <option key={option.type} value={option.type}>
                  {option.label}
                </option>
              ))}
              {/* A key's column needs a value, which an attachment field
                  needn't hold. */}
              <option value={ATTACHMENT_TYPE} disabled={keyed}>
                {ATTACHMENT_TYPE_LABEL}
              </option>
              <option value={OTHER_TYPE}>Other…</option>
            </select>
            {typing && !attachment && (
              <input
                type="text"
                aria-label="Type, as SQL"
                placeholder="DECIMAL(10, 2)"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                className={`${INPUT_CLASS} font-mono`}
                value={draft.type}
                onChange={(e) => patch({ type: e.currentTarget.value })}
              />
            )}
          </>
        )}
      </Field>
      {!attachment && (
        <>
          <Field
            label="Default"
            htmlFor={defaultId}
            note="A SQL expression, such as 0, 'unknown' or now(). Empty for none."
          >
            <input
              id={defaultId}
              type="text"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              className={`${INPUT_CLASS} font-mono`}
              value={draft.default}
              onChange={(e) => patch({ default: e.currentTarget.value })}
            />
          </Field>
          <Checkbox
            label="Required"
            description={
              keyed
                ? `It's part of the primary key, which every ${noun} needs.`
                : `Every ${noun} has to have a value for it.`
            }
            checked={draft.required}
            disabled={keyed}
            onChange={(required) => patch({ required })}
          />
        </>
      )}
    </DialogForm>
  );
}

function DropColumnDialog(props: {
  table: string;
  column: string;
}): JSX.Element {
  const ddl = useDdl();
  const noun = nounFor(props.table, 1) ?? tableLabel(props.table);
  return (
    <DialogForm
      title="Delete column"
      confirm="Delete column"
      danger
      busy={ddl.busy}
      error={ddl.error}
      onSubmit={() =>
        ddl.run([
          {
            op: "dropColumn",
            ...tableRef(props.table),
            columnName: props.column,
          },
        ])
      }
    >
      <p className="text-ink text-sm">
        Delete <Name>{props.column}</Name> from every {noun}? What it holds is
        lost, and a query that uses it will stop working.
      </p>
    </DialogForm>
  );
}

// ── Constraints ─────────────────────────────────────────────────────────────

function AddConstraintDialog(props: { table: SchemaTable }): JSX.Element {
  const { table } = props;
  // A locked table's key is the app's, so only a unique constraint is offered
  // there, and so it is on a table that has a key already.
  const canKey =
    !isTableLocked(table.name) && (table.primaryKeyColumns ?? []).length === 0;
  const [kind, setKind] = useState<ConstraintKind>("unique");
  const [columns, setColumns] = useState<readonly string[]>([]);
  const ddl = useDdl();
  const kindId = useId();
  const problem = constraintProblem(table, kind, columns);
  return (
    <DialogForm
      title="New constraint"
      confirm="Add constraint"
      blocked={problem !== null}
      busy={ddl.busy}
      error={ddl.error}
      onSubmit={() =>
        ddl.run([
          {
            op: "addConstraint",
            ...tableRef(table.name),
            kind,
            columns: [...columns],
          },
        ])
      }
    >
      <Field
        label="Kind"
        htmlFor={kindId}
        note={
          kind === "primaryKey"
            ? "The columns that tell one record from another. Every record needs a value in each."
            : "No two records may hold the same in these columns."
        }
      >
        <select
          id={kindId}
          className={SELECT_CLASS}
          value={kind}
          onChange={(e) => setKind(e.currentTarget.value as ConstraintKind)}
        >
          <option value="unique">{CONSTRAINT_LABELS.unique}</option>
          <option value="primaryKey" disabled={!canKey}>
            {CONSTRAINT_LABELS.primaryKey}
          </option>
        </select>
      </Field>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="text-ink-weak mb-1 text-xs">Columns</legend>
        {table.columns.map((column) => {
          // A constraint on a column the app relies on would hold the app's
          // own writes to a rule it doesn't know.
          const locked = isColumnLocked(table.name, column.name);
          return (
            <Checkbox
              key={column.name}
              small
              label={locked ? `${column.name} (locked)` : column.name}
              checked={columns.includes(column.name)}
              disabled={locked}
              onChange={(checked) =>
                setColumns((chosen) =>
                  // In the table's order, whatever order they're ticked in.
                  table.columns
                    .map((c) => c.name)
                    .filter((name) =>
                      name === column.name ? checked : chosen.includes(name),
                    ),
                )
              }
            />
          );
        })}
      </fieldset>
      {columns.length > 0 && problem !== null && (
        <p className="text-danger text-xs">{problem}</p>
      )}
    </DialogForm>
  );
}

function DropConstraintDialog(props: {
  table: string;
  constraint: TableConstraint;
}): JSX.Element {
  const { constraint } = props;
  const ddl = useDdl();
  const columns = constraint.columns.join(", ");
  return (
    <DialogForm
      title="Remove constraint"
      confirm="Remove"
      danger
      busy={ddl.busy}
      error={ddl.error}
      onSubmit={() =>
        ddl.run([
          {
            op: "dropConstraint",
            ...tableRef(props.table),
            kind: constraint.kind,
            columns: [...constraint.columns],
          },
        ])
      }
    >
      <p className="text-ink text-sm">
        {constraint.kind === "primaryKey" ? (
          <>
            Remove the primary key (<Name>{columns}</Name>) of{" "}
            {tableLabel(props.table)}? Without a key, or another unique column,
            its records can&rsquo;t be told apart to edit them.
          </>
        ) : (
          <>
            Remove the unique constraint on <Name>{columns}</Name> from{" "}
            {tableLabel(props.table)}? Its records may then share what they hold
            there.
          </>
        )}
      </p>
    </DialogForm>
  );
}

// ── The one that's open ─────────────────────────────────────────────────────

/** The dialog `dialog` asks for, or nothing when what it's about has gone
 * since it was raised (another device dropped the table, say). */
function OpenDialog(props: { dialog: SchemaDialog }): JSX.Element | null {
  const { dialog } = props;
  const table = useApp((s) =>
    "table" in dialog
      ? s.schema.allTables.find((t) => t.name === dialog.table)
      : undefined,
  );
  switch (dialog.kind) {
    case "createTable":
      return <CreateTableDialog schema={dialog.schema} />;
    case "renameTable":
      return table ? <RenameTableDialog table={dialog.table} /> : null;
    case "dropTable":
      return table ? <DropTableDialog table={dialog.table} /> : null;
    case "addColumn":
      return table ? <ColumnDialog table={table} /> : null;
    case "editColumn": {
      const column = table?.columns.find((c) => c.name === dialog.column);
      return table && column ? (
        <ColumnDialog table={table} column={column} />
      ) : null;
    }
    case "dropColumn":
      return table ? (
        <DropColumnDialog table={dialog.table} column={dialog.column} />
      ) : null;
    case "addConstraint":
      return table ? <AddConstraintDialog table={table} /> : null;
    case "dropConstraint":
      return table ? (
        <DropConstraintDialog
          table={dialog.table}
          constraint={dialog.constraint}
        />
      ) : null;
  }
}

/** The dialog about the database's structure that's open, if one is. Rendered
 * once, at the app's root. Each one raised is a new instance, so what was
 * typed into the last is never there in the next. */
export default function SchemaDialogs(): JSX.Element | null {
  const dialog = useApp((s) => s.schemaDialog);
  if (dialog === null) return null;
  return <OpenDialog key={JSON.stringify(dialog)} dialog={dialog} />;
}
