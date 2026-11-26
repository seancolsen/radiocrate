import type { JSX } from "react";
import { Icons } from "../../icons";
import { isTableLocked, LOCKED_TABLE_NOTE } from "../../query/locks";
import { tableLabel } from "../../query/schema";
import LockMark from "./LockMark";

/** A table's name and icon, in a chip tinted as a field listing records is
 * (`bg-field-records`): what stands for the table on its row of the Data
 * structure page. A table of another schema is named alone, under the folder
 * of its schema. One the app relies on wears a lock beside its name; one
 * without is the user's own, to rename or delete. */
export default function TableChip(props: { table: string }): JSX.Element {
  return (
    <>
      <span className="text-ink bg-field-records flex min-w-0 items-center gap-1 rounded-md border-2 border-transparent px-1.5 py-px text-xs/5">
        <Icons.Table className="size-3.5 shrink-0 opacity-70" />
        <span className="min-w-0 truncate">{tableLabel(props.table)}</span>
      </span>
      {isTableLocked(props.table) && <LockMark note={LOCKED_TABLE_NOTE} />}
    </>
  );
}
