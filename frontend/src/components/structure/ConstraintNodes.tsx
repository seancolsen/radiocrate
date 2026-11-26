import { useState, type JSX } from "react";
import { Icons } from "../../icons";
import {
  CONSTRAINT_LABELS,
  constraintKey,
  tableConstraints,
  type TableConstraint,
} from "../../query/ddl";
import { isConstraintLocked, LOCKED_CONSTRAINT_NOTE } from "../../query/locks";
import { constraintsItemId } from "../../query/structure";
import { useApp, useAppActions } from "../../stores/react";
import { ContextMenu } from "../ui/ContextMenu";
import IconButton from "../ui/IconButton";
import { MenuItem } from "../ui/Menu";
import LockMark from "./LockMark";
import { TreeCount, TreeEmpty, TreeName, TreeNode, TreeNote } from "./Tree";

// A table's constraints on the Data structure page: its primary key and its
// unique constraints, each with the columns it covers. The ones the app relies
// on wear a lock and stay as they are (`query/locks.ts`); the user's own are
// added with the "+" and removed from their context menu.

/** One constraint: its kind, the columns it covers, and its lock. */
function ConstraintNode(props: {
  table: string;
  constraint: TableConstraint;
  onMenu: (at: { x: number; y: number }) => void;
}): JSX.Element {
  const { table, constraint } = props;
  const Icon =
    constraint.kind === "primaryKey" ? Icons.PrimaryKey : Icons.Unique;
  const locked = isConstraintLocked(table, constraint);
  return (
    <TreeNode
      id={`${constraintsItemId(table)}/${constraintKey(constraint)}`}
      expandable={false}
      description={locked ? LOCKED_CONSTRAINT_NOTE : undefined}
      onContextMenu={(e) => {
        e.preventDefault();
        // The menu key raises it with no pointer to place it by.
        const at = e.currentTarget.getBoundingClientRect();
        const keyed = e.clientX === 0 && e.clientY === 0;
        props.onMenu({
          x: keyed ? at.left + 24 : e.clientX,
          y: keyed ? at.bottom : e.clientY,
        });
      }}
      label={
        <>
          <Icon className="text-ink-weak size-4 shrink-0" />
          <TreeName>{CONSTRAINT_LABELS[constraint.kind]}</TreeName>
          <TreeNote>{constraint.columns.join(", ")}</TreeNote>
          {locked && <LockMark note={LOCKED_CONSTRAINT_NOTE} />}
        </>
      }
    />
  );
}

/** A table's "Constraints": how many it has, the "+" that adds one, and each of
 * them. A constraint's context menu removes it, unless it's locked. */
export function ConstraintsNode(props: { table: string }): JSX.Element {
  const { table } = props;
  const schemaTable = useApp((s) =>
    s.schema.allTables.find((t) => t.name === table),
  );
  const { openSchemaDialog, setStructureExpanded } = useAppActions();
  // The constraint whose context menu is up.
  const [menu, setMenu] = useState<{
    constraint: TableConstraint;
    x: number;
    y: number;
  } | null>(null);
  const constraints = schemaTable ? tableConstraints(schemaTable) : [];
  const id = constraintsItemId(table);
  return (
    <>
      <TreeNode
        id={id}
        expandable
        label={
          <>
            <Icons.Constraints className="text-ink-weak size-4 shrink-0" />
            <TreeName>Constraints</TreeName>
            <TreeCount
              n={constraints.length}
              one="constraint"
              many="constraints"
            />
          </>
        }
        actions={
          <IconButton
            icon={Icons.Add}
            size="sm"
            label="Add constraint"
            onClick={() => {
              setStructureExpanded([id], true);
              openSchemaDialog({ kind: "addConstraint", table });
            }}
          />
        }
      >
        {constraints.map((constraint) => (
          <ConstraintNode
            key={constraintKey(constraint)}
            table={table}
            constraint={constraint}
            onMenu={(at) => setMenu({ constraint, ...at })}
          />
        ))}
        {constraints.length === 0 && <TreeEmpty>None</TreeEmpty>}
      </TreeNode>
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          <MenuItem
            icon={Icons.Delete}
            label="Remove constraint…"
            danger
            disabled={isConstraintLocked(table, menu.constraint)}
            onClick={() =>
              openSchemaDialog({
                kind: "dropConstraint",
                table,
                constraint: menu.constraint,
              })
            }
          />
        </ContextMenu>
      )}
    </>
  );
}
