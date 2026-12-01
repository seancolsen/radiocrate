import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { useFieldDrag } from "../gestures/useFieldDrag";
import { Icons } from "../icons";
import { usesPreset } from "../query/definition";
import { groupPresets, type PresetTableGroup } from "../query/presetGroups";
import {
  TABLES_ITEM,
  countLabel,
  schemaItemId,
  tableItemId,
  tableSummary,
} from "../query/structure";
import { pluralOrRaw } from "../query/entityNames";
import { isAppSchema, isTableLocked, LOCKED_TABLE_NOTE } from "../query/locks";
import { CURRENT_SCHEMA, tableLabel } from "../query/schema";
import {
  groupBySchema,
  isTableHidden,
  orderTables,
} from "../query/tableSettings";
import { dropTableRequest } from "../query/structureChange/requests";
import {
  selectEffectiveTableSettings,
  selectPresetsReady,
  selectTablesArranged,
} from "../stores/app";
import { useApp, useAppActions } from "../stores/react";
import PresetDeleteModal from "./PresetDeleteModal";
import { ConstraintsNode } from "./structure/ConstraintNodes";
import { FieldsNode } from "./structure/FieldNodes";
import TableChip from "./structure/TableChip";
import { PreludeNode } from "./structure/PreludeNode";
import { QuerySettingsNode } from "./structure/PresetNodes";
import { TreeCount, TreeEmpty, TreeName, TreeNode } from "./structure/Tree";
import { ContextMenu } from "./ui/ContextMenu";
import DragChip, { dragChipTransform } from "./ui/DragChip";
import IconButton from "./ui/IconButton";
import { MenuItem } from "./ui/Menu";
import { COUNT_BUBBLE_CLASS } from "./ui/cx";

// The Data structure page: what the database holds and how the app treats it,
// as one tree in one tab.
//
//   Tables                 in the order the user has dragged them into (or
//                          the app's), less those they've hidden
//     <table>              how many rows and columns it has
//     <schema>             another schema's tables (`metadata`, the user's
//       <table>            own), after the app's, each schema in a folder
//       Fields             every field of its record editor form
//         <field>          a column (with its type and statistics), the records
//                          of another table that refer to it, a computed
//                          column, or a contextual query — all but the first
//                          opening into their Querydown
//       Constraints        its primary key and its unique constraints
//       Query settings
//         Filter presets   the table's saved presets, a list for each section
//         Sorting presets  of a query, each opening into its editor
//         Display presets
//         Text search      the table's prelude settings, each opening into
//         Linked record    its expression's editor
//           comparison
//         Custom           the conditions a filter on the table compares its
//           comparisons    records by, under names of their own
//         Record picker    the sorting and display the record picker on the
//                          table opens with
//   Querydown prelude      the editor of the user's own prelude
//
// The Settings menu's "Data structure", the `presets.manage` command, a
// builder section menu's "Manage presets" and an error strip's "Edit prelude"
// open the tab, the last two at what they're about. Which items are open, and
// the new presets being written, live in the app store's `structure`; which
// are open is remembered across reloads.
//
// A row whose item has others under it sticks to the top of the page while
// they're scrolled, under the rows of the items it's within, so what's on
// screen always says where in the tree it is. The keyboard moves between rows
// as it does in any tree (see `structure/Tree.tsx`).
//
// The page is also where the database's structure is changed: a table made
// (the "+" beside "Tables", or beside a schema), renamed or deleted (its
// context menu); a column added (the "+" beside "Fields"), edited or deleted
// (its context menu); a constraint added or removed. The app's own tables,
// columns and constraints wear a small yellow lock, and can't be: see
// `query/locks.ts`. What has no lock is the user's.
//
// The numbers come from `table.summarize`, read as the page opens and again on
// Refresh: DuckDB's `SUMMARIZE` of every table of every schema, in one call.

/** One table: its name and size — "12,509 rows × 7 columns", each count in a
 * bubble, as the counts of what's under other rows are — a button opening all
 * its records in a new query, and under it its fields and query settings. A
 * table presets were written for that the database no longer has is listed for
 * those presets alone. A table the user has hidden, listed because they've
 * asked to see those, is faded. */
function TableNode(props: {
  group: PresetTableGroup;
  hidden: boolean;
  dragging: boolean;
  onPointerDown: (e: PointerEvent<HTMLElement>) => void;
  onContextMenu: (e: MouseEvent<HTMLElement>) => void;
}): JSX.Element {
  const { table, sections } = props.group;
  const columns = useApp(
    (s) => s.schema.allTables.find((t) => t.name === table)?.columns.length,
  );
  const rowCount = useApp(
    (s) => tableSummary(s.tableSummaries.data, table)?.rowCount,
  );
  // The tab opens on the table's default presets, so not before they're in.
  const presetsReady = useApp(selectPresetsReady);
  const { openTableRecords } = useAppActions();
  return (
    <TreeNode
      id={tableItemId(table)}
      expandable
      description={isTableLocked(table) ? LOCKED_TABLE_NOTE : undefined}
      dimmed={props.hidden}
      dragging={props.dragging}
      onPointerDown={props.onPointerDown}
      onContextMenu={props.onContextMenu}
      label={
        <>
          <TableChip table={table} />
          {rowCount !== undefined && (
            <>
              <span className={COUNT_BUBBLE_CLASS}>
                {countLabel(rowCount, "row", "rows")}
              </span>
              {columns !== undefined && (
                <span className="text-ink-weak shrink-0 text-xs">×</span>
              )}
            </>
          )}
          {columns !== undefined && (
            <span className={COUNT_BUBBLE_CLASS}>
              {countLabel(columns, "column", "columns")}
            </span>
          )}
        </>
      }
      actions={
        columns !== undefined && (
          <IconButton
            icon={Icons.OpenInTab}
            size="sm"
            label={`Open all ${pluralOrRaw(table)} in new tab`}
            disabled={!presetsReady}
            onClick={() => openTableRecords(table)}
          />
        )
      }
    >
      {columns !== undefined && <FieldsNode table={table} />}
      {columns !== undefined && <ConstraintsNode table={table} />}
      <QuerySettingsNode
        table={table}
        sections={sections}
        inSchema={columns !== undefined}
      />
    </TreeNode>
  );
}

/** One schema's tables, as the "Tables" list shows them (`shown`), each
 * draggable to rearrange it among the others of its schema — `all` of them,
 * hidden ones included. A table's context menu is `onMenu`'s to raise. */
function TableList(props: {
  shown: readonly PresetTableGroup[];
  all: readonly string[];
  onMenu: (menu: TableMenu) => void;
}): JSX.Element {
  const { shown, all, onMenu } = props;
  const settings = useApp(selectEffectiveTableSettings);
  const { moveTable } = useAppActions();
  const listRef = useRef<HTMLDivElement>(null);
  const dnd = useFieldDrag({
    listRef,
    keys: shown.map((g) => g.table),
    rowAttribute: "data-drag-row",
    onDrop: (table, target) =>
      moveTable(all, table, target.above, target.below),
    onHold: (table, x, y) => onMenu({ table, x, y }),
  });
  const drag = dnd.drag;

  return (
    <div ref={listRef} className="relative">
      {shown.map((g) => (
        <TableNode
          key={g.table}
          group={g}
          hidden={isTableHidden(settings, g.table)}
          dragging={drag?.item === g.table}
          onPointerDown={(e) => dnd.onPointerDown(e, g.table)}
          onContextMenu={(e) => {
            e.preventDefault();
            // A touch resting on the row raises the menu as it lets go,
            // unless it picks the table up instead.
            if (dnd.pressing()) return;
            // The menu key raises it with no pointer to place it by.
            const at = e.currentTarget.getBoundingClientRect();
            const keyed = e.clientX === 0 && e.clientY === 0;
            onMenu({
              table: g.table,
              x: keyed ? at.left + 24 : e.clientX,
              y: keyed ? at.bottom : e.clientY,
            });
          }}
        />
      ))}
      {drag?.target && (
        // Over the rows, which stick, and so are layered.
        <div
          aria-hidden="true"
          className="bg-accent pointer-events-none absolute right-1 left-5 z-[7] h-0.5 -translate-y-1/2 rounded-full"
          style={{ top: drag.lineTop }}
        />
      )}
      {drag &&
        createPortal(
          <DragChip
            icon={Icons.Table}
            label={tableLabel(drag.item)}
            style={{ transform: dragChipTransform(drag.x, drag.y) }}
          />,
          document.body,
        )}
    </div>
  );
}

/** A schema other than the app's own, as a folder among the tables, after
 * them: how many of its tables are listed, the "+" that makes a table in it
 * (in a schema of the user's own), and the tables. */
function SchemaNode(props: {
  schema: string;
  shown: readonly PresetTableGroup[];
  all: readonly string[];
  onMenu: (menu: TableMenu) => void;
}): JSX.Element {
  const id = schemaItemId(props.schema);
  const open = useApp((s) => s.structure.expanded[id] === true);
  const { openSchemaDialog } = useAppActions();
  const SchemaIcon = open ? Icons.SchemaOpen : Icons.Schema;
  return (
    <TreeNode
      id={id}
      expandable
      label={
        <>
          <SchemaIcon className="text-ink-weak size-4 shrink-0" />
          <TreeName>{props.schema}</TreeName>
          <TreeCount n={props.shown.length} one="table" many="tables" />
        </>
      }
      actions={
        // A schema of the user's own takes new tables; the ones the app keeps
        // its own records in aren't a place for the user's.
        !isAppSchema(props.schema) && (
          <IconButton
            icon={Icons.Add}
            size="sm"
            label={`New table in ${props.schema}`}
            onClick={() =>
              openSchemaDialog({ kind: "createTable", schema: props.schema })
            }
          />
        )
      }
    >
      <TableList shown={props.shown} all={props.all} onMenu={props.onMenu} />
    </TreeNode>
  );
}

/** Where a table's context menu is up, and for which table. */
interface TableMenu {
  table: string;
  x: number;
  y: number;
}

/** "Tables": how many are listed, Refresh — which reads them and their
 * statistics again, and spins while it does — the toggle that lists the hidden
 * ones too (while there are any, and the list is open), "Reset arrangement"
 * (while the user has arranged them, and the list is open), and the tables, in
 * the order the user has dragged them into, or until they have, the app's
 * (`builtIns/tables.ts`): the app's own (`main`'s), then each other schema's in
 * a folder of its own. A table moves among those of its
 * schema. A table's context menu hides it from every list of tables, or brings
 * it back; on a touch screen, holding it raises the menu. */
function TablesNode(): JSX.Element {
  const presets = useApp((s) => s.presets);
  const unsaved = useApp((s) => s.unsavedPresets);
  const drafts = useApp((s) => s.structure.drafts);
  const listedNames = useApp((s) => s.structure.listedNames);
  const openTabs = useApp((s) => s.tabs);
  const tables = useApp((s) => s.schema.allTables);
  const schemaStatus = useApp((s) => s.schema.status);
  const settings = useApp(selectEffectiveTableSettings);
  const showHidden = useApp((s) => s.showHiddenTables);
  const arranged = useApp(selectTablesArranged);
  // The toggles are about what's listed under the row: shown only while it is.
  const open = useApp((s) => s.structure.expanded[TABLES_ITEM] === true);
  const reading = useApp(
    (s) =>
      s.tableSummaries.status === "loading" || s.schema.status === "loading",
  );
  const {
    refreshStructure,
    resetTableArrangement,
    setTableHidden,
    setShowHiddenTables,
    openSchemaDialog,
    requestStructureChange,
  } = useAppActions();

  const groups = useMemo(() => {
    // An unsaved preset is here as long as it's being written, here or in a
    // query.
    const listed = unsaved.filter(
      (p) =>
        drafts.includes(p.id) ||
        openTabs.some(
          (t) =>
            (t.kind === "query" || t.kind === "playlist") &&
            usesPreset(t.live, p.id),
        ),
    );
    return orderTables(
      groupPresets(
        [...presets, ...listed],
        tables.map((t) => t.name),
        listedNames,
      ),
      (g) => g.table,
      settings,
    );
  }, [presets, unsaved, drafts, openTabs, tables, listedNames, settings]);
  const hiddenCount = useMemo(
    () => groups.filter((g) => isTableHidden(settings, g.table)).length,
    [groups, settings],
  );
  const shown = useMemo(
    () =>
      showHidden
        ? groups
        : groups.filter((g) => !isTableHidden(settings, g.table)),
    [groups, settings, showHidden],
  );
  // What's listed of each schema, the app's own first, and every table of each,
  // hidden ones included: what a table moved within it is placed among.
  const schemas = useMemo(() => {
    const every = new Map(
      groupBySchema(groups, (g) => g.table).map((s) => [
        s.schema,
        s.items.map((g) => g.table),
      ]),
    );
    return groupBySchema(shown, (g) => g.table).map((s) => ({
      schema: s.schema,
      shown: s.items,
      all: every.get(s.schema) ?? [],
    }));
  }, [groups, shown]);

  // The table whose context menu is up.
  const [menu, setMenu] = useState<TableMenu | null>(null);

  let empty: string | null = null;
  if (groups.length === 0) {
    if (schemaStatus === "loading") empty = "Loading tables…";
    else if (schemaStatus === "error") empty = "The tables couldn't be loaded.";
    else empty = "No tables";
  } else if (shown.length === 0) {
    empty = "Every table is hidden";
  }

  return (
    <>
      <TreeNode
        id={TABLES_ITEM}
        expandable
        label={
          <>
            <Icons.Tables className="text-ink-weak size-4 shrink-0" />
            <TreeName>Tables</TreeName>
            <TreeCount n={shown.length} one="table" many="tables" />
          </>
        }
        actions={
          <>
            <IconButton
              icon={Icons.Add}
              size="sm"
              label="New table"
              onClick={() =>
                openSchemaDialog({
                  kind: "createTable",
                  schema: CURRENT_SCHEMA,
                })
              }
            />
            <IconButton
              icon={Icons.Refresh}
              size="sm"
              label="Refresh"
              iconClassName={reading ? "animate-spin" : undefined}
              onClick={() => refreshStructure()}
            />
            {open && hiddenCount > 0 && (
              <IconButton
                icon={Icons.Show}
                size="sm"
                label="Show hidden tables"
                pressed={showHidden}
                onClick={() => setShowHiddenTables(!showHidden)}
              />
            )}
            {open && arranged && (
              <IconButton
                icon={Icons.Revert}
                size="sm"
                label="Reset arrangement"
                onClick={() => resetTableArrangement()}
              />
            )}
          </>
        }
      >
        {empty !== null ? (
          <TreeEmpty>{empty}</TreeEmpty>
        ) : (
          schemas.map((s, i) =>
            i === 0 ? (
              <TableList
                key={s.schema}
                shown={s.shown}
                all={s.all}
                onMenu={setMenu}
              />
            ) : (
              <SchemaNode
                key={s.schema}
                schema={s.schema}
                shown={s.shown}
                all={s.all}
                onMenu={setMenu}
              />
            ),
          )
        )}
      </TreeNode>
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          {isTableHidden(settings, menu.table) ? (
            <MenuItem
              icon={Icons.Show}
              label="Un-hide table"
              onClick={() => setTableHidden(menu.table, false)}
            />
          ) : (
            <MenuItem
              icon={Icons.Hide}
              label="Hide table"
              onClick={() => setTableHidden(menu.table, true)}
            />
          )}
          {/* A table the database has can be renamed and deleted, unless the
              app relies on it: then the two are there, grayed out, as its lock
              says they would be. One listed for its presets alone has
              neither. */}
          {tables.some((t) => t.name === menu.table) && (
            <>
              <MenuItem
                icon={Icons.Rename}
                label="Rename table…"
                disabled={isTableLocked(menu.table)}
                onClick={() =>
                  openSchemaDialog({ kind: "renameTable", table: menu.table })
                }
              />
              <MenuItem
                icon={Icons.Delete}
                label="Delete table…"
                danger
                disabled={isTableLocked(menu.table)}
                onClick={() => {
                  const request = dropTableRequest(menu.table);
                  void requestStructureChange(
                    request.change,
                    request.operations,
                  );
                }}
              />
            </>
          )}
        </ContextMenu>
      )}
    </>
  );
}

/** The Data structure tab's page. */
export default function DataStructurePage(): JSX.Element {
  const { ensureTableSummaries } = useAppActions();
  // The statistics are read as the page first shows; after that, on Refresh.
  useEffect(() => ensureTableSummaries(), [ensureTableSummaries]);

  return (
    <>
      {/* The tree takes the whole page and scrolls within it. */}
      <div
        data-testid="data-structure"
        className="bg-panel min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-3 pb-3"
      >
        <div role="tree" aria-label="Data structure" className="pt-2">
          <TablesNode />
          <PreludeNode />
        </div>
      </div>

      <PresetDeleteModal />
    </>
  );
}
