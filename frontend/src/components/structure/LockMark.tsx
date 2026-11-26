import type { JSX } from "react";
import { Icons } from "../../icons";
import { useTooltip } from "../ui/Tooltip";

/** The small yellow lock beside something RadioCrate relies on — a table, a
 * column, a constraint — which is why it can't be renamed, changed or deleted
 * (`query/locks.ts`). What has no lock is the user's own.
 *
 * `note` says why, for whichever it is, when the pointer rests on the lock.
 * The lock itself is a picture and nothing more: the row it's on carries the
 * same note as its description (`TreeNode`'s `description`), so a screen reader
 * hears it with the row, and the row's name stays what the item is called. */
export default function LockMark(props: { note: string }): JSX.Element {
  const { triggerProps, tooltip } = useTooltip({
    label: "Locked",
    description: props.note,
  });
  return (
    <>
      <span
        data-testid="lock"
        className="text-lock flex shrink-0 items-center"
        {...triggerProps}
        aria-label={undefined}
        aria-describedby={undefined}
        aria-hidden="true"
      >
        <Icons.Lock className="size-3.5" />
      </span>
      {tooltip}
    </>
  );
}
