// What the "Delete records" dialog says about a deletion plan
// (`deletePlan.ts`), in English.
//
// Every line is put together from the names of tables and columns, since the
// plan follows relationships the user may have declared between tables of
// their own. A table the app knows gets its noun (`entityNames.ts`); any other
// is called by its name, whatever the count.

import type { LeftoverFolder } from "api-client";
import { nounFor } from "../query/entityNames";
import { tableLabel } from "../query/schema";
import { AUDIO_FILE_TABLE } from "./audioFiles";
import { IGNORABLE_TABLE } from "./ignoreAlbum";
import type { BlockedItem, DeleteSummary, PlanItem } from "./deletePlan";

const number = (n: number): string => n.toLocaleString("en-US");

/** "track" or "tracks", or the table's own name for one the app has no noun
 * for. A record of `file` is a "file record": the dialog deletes the audio
 * file itself only when asked, by a checkbox of its own, and "Delete 1 file"
 * would say otherwise. */
export function recordNoun(table: string, n: number): string {
  if (table === AUDIO_FILE_TABLE) {
    return n === 1 ? "file record" : "file records";
  }
  return nounFor(table, n) ?? tableLabel(table);
}

/** "1 track", "3 tracks". */
export function recordCount(table: string, n: number): string {
  return `${number(n)} ${recordNoun(table, n)}`;
}

/** A column's name as prose reads it: `source_folder` is "source folder". */
const columnWords = (column: string): string => column.replaceAll("_", " ");

/** The dialog's title: "Delete track", "Delete 3 tracks". */
export function deleteTitle(table: string, count: number): string {
  return count === 1
    ? `Delete ${recordNoun(table, 1)}`
    : `Delete ${recordCount(table, count)}`;
}

/** What a line's checkbox does: "Delete 6 credits". */
export function itemLabel(item: PlanItem): string {
  return `Delete ${recordCount(item.table, item.count)}`;
}

/** Why a line is there, and what leaving it unchecked means. */
export function itemNote(item: PlanItem): string {
  const { relationship, count } = item;
  const one = count === 1;
  const column = columnWords(relationship.fromColumn);
  if (item.kind === "orphans") {
    const referrers = recordNoun(relationship.fromTable, 2);
    return `${one ? "It" : "They"} would be left with no ${referrers}.`;
  }
  if (item.required) {
    const record = recordNoun(item.table, 1);
    return `${article(record)} ${record} can’t be kept without its ${column}.`;
  }
  return one
    ? `Otherwise it’s kept, with no ${column}.`
    : `Otherwise they’re kept, with no ${column}.`;
}

/** "A" or "An", for the noun that follows. */
function article(noun: string): string {
  return /^[aeiou]/i.test(noun) ? "An" : "A";
}

/** What the "delete the audio files" checkbox does, for `n` of them. */
export function audioFilesLabel(n: number): string {
  return n === 1
    ? "Delete the audio file from disk"
    : `Delete the ${number(n)} audio files from disk`;
}

/** What leaving it unchecked means. */
export function audioFilesNote(n: number): string {
  return n === 1
    ? "Otherwise it stays, and the next scan adds it back."
    : "Otherwise they stay, and the next scan adds them back.";
}

/** What the "delete the folders left behind" checkbox does: "Delete the rest
 * of the folder", "Delete the rest of 2 folders". */
export function leftoverFoldersLabel(
  folders: readonly LeftoverFolder[],
): string {
  return folders.length === 1
    ? "Delete the rest of the folder"
    : `Delete the rest of ${number(folders.length)} folders`;
}

/** Why it's offered: "No audio would be left in it, only 4 other files." */
export function leftoverFoldersNote(
  folders: readonly LeftoverFolder[],
): string {
  const files = folders.reduce((sum, folder) => sum + folder.fileCount, 0);
  const others = `${number(files)} other ${files === 1 ? "file" : "files"}`;
  return folders.length === 1
    ? `No audio would be left in it, only ${others}.`
    : `No audio would be left in them, only ${others}.`;
}

/** A folder as the dialog names it, from the collection's: "Artist/Album/". */
export function folderName(folder: LeftoverFolder): string {
  return `${folder.path.replace(/^\.\//, "")}/`;
}

/** What's in a folder, in brief: "cover.jpg, rip.log, album.cue and 2 more". */
export function folderContents(folder: LeftoverFolder, shown = 3): string {
  const names = folder.files.slice(0, shown);
  const more = folder.fileCount - names.length;
  return more > 0
    ? `${names.join(", ")} and ${number(more)} more`
    : names.join(", ");
}

/** Why the deletion can't go ahead past `item`. */
export function blockedNote(item: BlockedItem): string {
  const { relationship, count } = item;
  const records = recordCount(relationship.fromTable, count);
  const verb = count === 1 ? "refers" : "refer";
  return (
    `${records} ${verb} to what’s being deleted, and can be neither deleted ` +
    `nor changed from here: nothing identifies one record of ` +
    `“${tableLabel(relationship.fromTable)}”.`
  );
}

/** The whole deletion in a line, when it goes beyond the records asked for:
 * "In all, 14 records will be deleted and 12 will be modified." `undefined`
 * when it doesn't. */
export function totalsNote(summary: DeleteSummary): string | undefined {
  const { deleteCount, updateCount, found } = summary;
  if (deleteCount <= found && updateCount === 0) return undefined;
  const deleted = `${number(deleteCount)} ${
    deleteCount === 1 ? "record" : "records"
  } will be deleted`;
  if (updateCount === 0) return `In all, ${deleted}.`;
  return `In all, ${deleted} and ${number(updateCount)} will be modified.`;
}

/** What's become of the records asked for, when not all `count` of them are
 * still there to delete. `undefined` when they all are. */
export function missingNote(
  table: string,
  count: number,
  found: number,
): string | undefined {
  if (found >= count) return undefined;
  if (found === 0) {
    return count === 1
      ? `This ${recordNoun(table, 1)} has already been deleted.`
      : `These ${recordNoun(table, count)} have already been deleted.`;
  }
  const gone = count - found;
  return `${number(gone)} of the ${recordCount(table, count)} ${
    gone === 1 ? "has" : "have"
  } already been deleted.`;
}

/** What the "ignore" checkbox does: "Ignore this album in the future",
 * "Ignore these 3 albums in the future". */
export function ignoreLabel(table: string, count: number): string {
  return count === 1
    ? `Ignore this ${recordNoun(table, 1)} in the future`
    : `Ignore these ${recordCount(table, count)} in the future`;
}

/** What checking it means. */
export function ignoreNote(count: number): string {
  return count === 1
    ? "Its title and artists stay on record, so you know not to download it again."
    : "Their titles and artists stay on record, so you know not to download them again.";
}

/** What the toast says once the deletion is done: "Deleted 3 tracks", and
 * the albums it ignored, "Deleted 3 tracks and ignored 1 album", or "Deleted
 * and ignored 2 albums" when those are the records asked for. */
export function deletedToast(
  table: string,
  count: number,
  ignored: number,
): string {
  const deleted = `${number(count)} ${nounFor(table, count) ?? table}`;
  if (ignored === 0) return `Deleted ${deleted}`;
  if (table === IGNORABLE_TABLE && ignored === count) {
    return `Deleted and ignored ${deleted}`;
  }
  return `Deleted ${deleted} and ignored ${recordCount(IGNORABLE_TABLE, ignored)}`;
}
