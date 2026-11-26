import { useLayoutEffect, useRef, type JSX, type ReactNode } from "react";
import { Icons } from "../icons";
import { AUDIO_FILE_TABLE, audioFileCount } from "../record/audioFiles";
import { IGNORABLE_TABLE } from "../record/ignoreAlbum";
import type { DeleteChoices, PlanItem } from "../record/deletePlan";
import type { LeftoverFolder } from "api-client";
import {
  audioFilesLabel,
  audioFilesNote,
  blockedNote,
  deleteTitle,
  folderContents,
  folderName,
  ignoreLabel,
  ignoreNote,
  itemLabel,
  itemNote,
  leftoverFoldersLabel,
  leftoverFoldersNote,
  missingNote,
  totalsNote,
} from "../record/deleteText";
import type { RecordDelete } from "../stores/app";
import { useApp, useAppActions } from "../stores/react";
import { Checkbox } from "./ui/Checkbox";
import { cx } from "./ui/cx";
import { Modal } from "./ui/Modal";

/** The dialog's body, for the deletion pending.
 *
 * It says what deleting the records takes, a line for each relationship the
 * deletion reaches (`record/deletePlan.ts`): the records that refer to a
 * deleted one, and the records a deleted one leaves with nothing referring to
 * them. Each line is a checkbox for whether those records are deleted too.
 * It's checked and can't be changed where they can't be kept, and unchecked to
 * begin with everywhere else, unless the user checked it the last time.
 * Changing one works the plan out again, which can add lines: tracks deleted
 * with their album take their credits with them. Those lines are nested under
 * the one that brought them, so the lines make a tree of what leads to what.
 *
 * When the deletion takes `file` records, one more checkbox, checked unless the
 * user unchecked it the last time, deletes their audio files from disk too.
 * Under it, when that would leave folders with no audio in them but other
 * files (cover art, a cue sheet, a rip log), another deletes those folders
 * whole, naming each and what's in it. That one is unchecked unless the user
 * checked it the last time, and can only be checked along with the audio.
 *
 * When the deletion takes albums, one more checkbox, unchecked every time,
 * ignores them in the future (`record/ignoreAlbum.ts`): they're recorded as
 * they go, and a field asks why.
 *
 * Each of those two sits under the line that deletes the records it's about
 * (the line deleting the file records, or the albums), or after the lines
 * when they're the records asked for.
 *
 * The lines stay up while a plan is being worked out, showing the last one's
 * counts, and Delete waits for the new one. */
function RecordDeleteModalBody(props: { pending: RecordDelete }): JSX.Element {
  const { pending } = props;
  const {
    cancelRecordDelete,
    confirmRecordDelete,
    setRecordDeleteAudioFiles,
    setRecordDeleteChoice,
    setRecordDeleteFolders,
    setRecordDeleteIgnore,
  } = useAppActions();
  const { summary, status, choices } = pending;
  const planning = status === "planning";
  const deleting = status === "deleting";
  const missing =
    summary && missingNote(pending.table, pending.count, summary.found);
  const nothingLeft = summary?.found === 0;
  const blocked = summary?.blocked ?? [];
  const totals = summary && totalsNote(summary);
  const audioFiles = summary ? audioFileCount(summary) : 0;
  const canDelete =
    status === "ready" &&
    summary !== null &&
    pending.error === null &&
    blocked.length === 0;
  const albums = summary?.deletedByTable[IGNORABLE_TABLE] ?? 0;

  /** Where the option about the records of `table` goes: `null` after the
   * lines, when they're the records asked for; otherwise under the first line
   * that deletes some, as the choices stand; `undefined` when none does. */
  const lineFor = (table: string): string | null | undefined => {
    if (pending.table === table) return null;
    return summary?.items.find(
      (item) =>
        item.table === table &&
        (item.required || choices[item.kind][item.relationship.id] === true),
    )?.id;
  };
  const audioFilesLine = audioFiles > 0 ? lineFor(AUDIO_FILE_TABLE) : undefined;
  const ignoreLine =
    pending.canIgnore && albums > 0 && !nothingLeft
      ? lineFor(IGNORABLE_TABLE)
      : undefined;

  const audioFilesOption = (className: string) => (
    <div className={className} aria-busy={planning}>
      <Checkbox
        label={audioFilesLabel(audioFiles)}
        description={audioFilesNote(audioFiles)}
        checked={pending.deleteAudioFiles}
        disabled={deleting}
        onChange={(checked) => setRecordDeleteAudioFiles(checked)}
      />
      {pending.leftoverFolders.length > 0 && (
        <div className="mt-2 ml-6">
          <Checkbox
            label={leftoverFoldersLabel(pending.leftoverFolders)}
            description={leftoverFoldersNote(pending.leftoverFolders)}
            checked={pending.deleteAudioFiles && pending.deleteFolders}
            disabled={!pending.deleteAudioFiles || deleting}
            onChange={(checked) => setRecordDeleteFolders(checked)}
          />
          <FolderList
            folders={pending.leftoverFolders}
            dimmed={!pending.deleteAudioFiles}
          />
        </div>
      )}
    </div>
  );

  const ignoreOption = (className: string) => (
    <div className={className}>
      <Checkbox
        label={ignoreLabel(IGNORABLE_TABLE, albums)}
        description={ignoreNote(albums)}
        checked={pending.ignore}
        disabled={deleting}
        onChange={(checked) => setRecordDeleteIgnore(checked)}
      />
      {pending.ignore && (
        <IgnoreReasonField
          reason={pending.ignoreReason}
          count={albums}
          disabled={deleting}
        />
      )}
    </div>
  );

  return (
    <Modal
      title={deleteTitle(pending.table, pending.count)}
      onClose={() => cancelRecordDelete()}
      width="400px"
    >
      <p className="text-ink text-sm">
        {nothingLeft ? missing : <>This can&rsquo;t be undone.</>}
      </p>
      {missing && !nothingLeft && (
        <p className="text-ink-weak mt-1 text-sm">{missing}</p>
      )}

      {summary === null && pending.error === null && (
        <p className="text-ink-weak mt-3 flex items-center gap-2 text-sm">
          <Icons.Spinner className="size-4" />
          Looking for the records tied to {pending.count === 1 ? "it" : "them"}
          &hellip;
        </p>
      )}

      {summary !== null && summary.items.length > 0 && (
        <div className="mt-3" aria-busy={planning}>
          <p className="text-ink-weak text-sm">
            Other records are tied to {pending.count === 1 ? "it" : "them"}:
          </p>
          <PlanItemList
            parent={null}
            items={summary.items}
            choices={choices}
            disabled={deleting}
            onChange={(item, checked) =>
              setRecordDeleteChoice(item.kind, item.relationship.id, checked)
            }
            under={(item) => (
              <>
                {item.id === audioFilesLine && audioFilesOption("mt-2 ml-6")}
                {item.id === ignoreLine && ignoreOption("mt-2 ml-6")}
              </>
            )}
          />
        </div>
      )}

      {audioFilesLine === null && audioFilesOption("mt-3")}
      {ignoreLine === null && ignoreOption("mt-3")}

      {blocked.map((item) => (
        <p key={item.relationship.id} className="text-danger mt-3 text-sm">
          {blockedNote(item)}
        </p>
      ))}

      {totals !== undefined && totals !== null && (
        <p
          className={cx("text-ink-weak mt-3 text-sm", {
            "opacity-50": planning,
          })}
        >
          {totals}
        </p>
      )}

      {pending.error !== null && (
        <p role="alert" className="text-danger mt-3 text-sm break-words">
          {pending.error}
        </p>
      )}

      <div className="mt-4 flex items-center justify-end gap-2">
        {summary !== null && (planning || deleting) && (
          <span className="text-ink-weak mr-auto flex items-center gap-2 text-sm">
            <Icons.Spinner className="size-4" />
            {deleting ? "Deleting…" : "Working it out…"}
          </span>
        )}
        <button
          type="button"
          className="control text-ink hover:bg-hover rounded-md disabled:opacity-40"
          disabled={deleting}
          onClick={() => cancelRecordDelete()}
        >
          Cancel
        </button>
        <button
          type="button"
          className="control bg-danger rounded-md text-white disabled:opacity-40"
          disabled={!canDelete || nothingLeft}
          onClick={() => confirmRecordDelete()}
        >
          Delete
        </button>
      </div>
    </Modal>
  );
}

/** Where the user says why they're ignoring the albums, under the checkbox.
 * Takes the focus as it appears, with the checkbox just checked. */
function IgnoreReasonField(props: {
  reason: string;
  count: number;
  disabled: boolean;
}): JSX.Element {
  const { setRecordDeleteIgnoreReason } = useAppActions();
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    fieldRef.current?.focus();
  }, []);
  return (
    <div className="mt-2 ml-6">
      <textarea
        ref={fieldRef}
        rows={2}
        aria-label="Reason"
        placeholder="Reason (optional)"
        className="control bg-panel border-edge text-ink placeholder:text-ink-weak focus:border-accent block w-full resize-y rounded-md outline-none disabled:opacity-40"
        value={props.reason}
        disabled={props.disabled}
        onChange={(e) => setRecordDeleteIgnoreReason(e.currentTarget.value)}
      />
      {props.count > 1 && (
        <p className="text-ink-weak mt-1 text-xs">
          Recorded for each of the {props.count.toLocaleString("en-US")}.
        </p>
      )}
    </div>
  );
}

/** The lines of a plan under `parent` (`null` for the top level), each with
 * what `under` gives for it, then its own lines, nested under it. */
function PlanItemList(props: {
  parent: string | null;
  items: readonly PlanItem[];
  choices: DeleteChoices;
  disabled: boolean;
  onChange: (item: PlanItem, checked: boolean) => void;
  under: (item: PlanItem) => ReactNode;
}): JSX.Element | null {
  const { parent, items, choices, disabled, onChange, under } = props;
  const children = items.filter((item) => item.parent === parent);
  if (children.length === 0) return null;
  return (
    <ul
      className={cx("mt-2 flex flex-col gap-2", {
        "border-edge ml-2 border-l pl-4": parent !== null,
      })}
    >
      {children.map((item) => (
        <li key={item.id}>
          <Checkbox
            label={itemLabel(item)}
            description={itemNote(item)}
            // The choice as it stands, which is ahead of the plan while the
            // plan for it is being worked out.
            checked={
              item.required || choices[item.kind][item.relationship.id] === true
            }
            disabled={item.required || disabled}
            onChange={(checked) => onChange(item, checked)}
          />
          {under(item)}
          <PlanItemList {...props} parent={item.id} />
        </li>
      ))}
    </ul>
  );
}

/** How many folders the list names before it counts the rest. */
const LISTED_FOLDERS = 4;

/** The folders the "Delete the rest of the folder" checkbox would delete:
 * each one's name, and what's in it, in brief. A name cut short by the
 * dialog's width, and the whole list of files, show on hover. */
function FolderList(props: {
  folders: readonly LeftoverFolder[];
  dimmed: boolean;
}): JSX.Element {
  const { folders, dimmed } = props;
  const listed = folders.slice(0, LISTED_FOLDERS);
  const more = folders.length - listed.length;
  return (
    <ul
      aria-label="Folders"
      className={cx("mt-1 ml-6 flex flex-col gap-1 text-xs", {
        "opacity-50": dimmed,
      })}
    >
      {listed.map((folder) => (
        <li
          key={folder.path}
          title={`${folderName(folder)}\n${folder.files.join("\n")}`}
        >
          <span className="text-ink block truncate">{folderName(folder)}</span>
          <span className="text-ink-weak block break-words">
            {folderContents(folder)}
          </span>
        </li>
      ))}
      {more > 0 && (
        <li className="text-ink-weak">
          and {more.toLocaleString("en-US")} more{" "}
          {more === 1 ? "folder" : "folders"}
        </li>
      )}
    </ul>
  );
}

/** The "Delete records" confirmation dialog, raised from a result row's menu
 * on the records its rows identify. Confirming deletes them, and whatever the
 * dialog's lines say goes with them, in one request; cancelling (button, ×,
 * scrim, or Esc) dismisses, though not while the deletion is in flight. */
export default function RecordDeleteModal(): JSX.Element | null {
  const pending = useApp((s) => s.recordDelete);
  return pending ? <RecordDeleteModalBody pending={pending} /> : null;
}
