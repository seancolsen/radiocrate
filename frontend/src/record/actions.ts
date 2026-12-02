// What can be done to records: one list of actions, offered the same way
// everywhere records are — a result row's context menu (and the multi-select
// toolbar's actions menu), the submenus leading from a row to related records,
// the record editor's actions menu, the context menu of a record embedded in
// the editor, and the global search.
//
// An action is either **custom**, belonging to the records of one table
// ("Play" a track, "Show albums" of an artist), or **common**, offered on
// records of any table ("Edit", "Delete"). Each list below is in the order the
// UI lists them, and every place lists the custom actions first, then a
// separator, then the common ones (`listActions`). A new action is one entry
// here: every place that lists actions offers it wherever it applies, under
// the same name and icon, and runs it the same way.
//
// Framework-free: an action runs through `ActionHandlers`, the handful of app
// store actions it needs, which `AppActions` provides.

import type { CommandId } from "../commands/registry";
import type { Icons } from "../icons";
import { nounFor } from "../query/entityNames";
import type { RecordNavigationId } from "../query/recordNavigation";
import type { QueuePlace } from "../state/playQueue";
import type { RecordRef } from "../stores/app/state";

export type RecordActionId =
  | "track.play"
  | "track.queue"
  | "track.rate"
  | "track.add_to_playlist"
  | "artist.show_albums"
  | "artist.show_tracks"
  | "album.show_tracks"
  | "album.find_cover"
  | "edit"
  | "delete";

/** Where actions are offered:
 *
 * - `results`: a result row's own records, in its context menu or the
 *   multi-select toolbar's actions menu;
 * - `related`: records a result row leads to, in that menu's submenus (a
 *   track's artists, its album);
 * - `embedded`: records embedded in the record editor's form, in their
 *   context menu;
 * - `editor`: the records the record editor is on, in its actions menu;
 * - `search`: a global search result;
 * - `field`: one field of a record, where the action names that field
 *   ({@link CustomAction.fields}): the field's row in the record editor, and
 *   its context menu; and the now-playing bar's album cover, which is the
 *   album's `cover`. */
export type ActionPlace =
  "results" | "related" | "embedded" | "editor" | "search" | "field";

/** The places other than the global search and a field, where an action is
 * offered unless it says otherwise ({@link ActionBase.places}). */
const MENU_PLACES: readonly ActionPlace[] = [
  "results",
  "related",
  "embedded",
  "editor",
];

/** What an action is taken on, and from where. */
export interface ActionTarget {
  /** The tab it's taken from: whose rows or record editor the records are in,
   * and beside which a tab it opens goes. */
  tabId: string;
  place: ActionPlace;
  table: string;
  /** Records of `table`, each once. */
  records: readonly RecordRef[];
  /** The result rows of `tabId` that hold these records, when they're tracks
   * and the rows are where they were chosen from: playing or queueing them
   * from their rows lets playback carry on along those rows. */
  rows?: readonly number[];
  /** For a result row's own records, which the selection's commands act on:
   * `lead` for the one table a command acting on one table's records picks
   * (`deletableGroup`), `member` for the others. Absent anywhere else, where
   * no entry names a command. */
  selection?: "lead" | "member";
}

/** The app's actions an action runs through (`AppActions` has them all). */
export interface ActionHandlers {
  playRow: (tabId: string, index: number) => void;
  playTrackAlone: (id: string) => void;
  queueRows: (tabId: string, rows: Iterable<number>, place: QueuePlace) => void;
  queueTracks: (ids: readonly string[], place: QueuePlace) => void;
  unqueueRows: (tabId: string, rows: Iterable<number>) => void;
  unqueueTracks: (ids: readonly string[]) => void;
  requestRate: (tabId: string, records: readonly RecordRef[]) => void;
  requestFindCover: (tabId: string, records: readonly RecordRef[]) => void;
  requestAddToPlaylist: (tabId: string, rows: Iterable<number>) => void;
  requestAddTracksToPlaylist: (
    tabId: string,
    trackIds: readonly string[],
  ) => void;
  navigateRecords: (
    tabId: string,
    id: RecordNavigationId,
    records: readonly RecordRef[],
  ) => void;
  openRecordEditor: (
    tabId: string,
    table: string,
    records: readonly RecordRef[],
  ) => void;
  pushRecordEditor: (
    tabId: string,
    table: string,
    records: readonly RecordRef[],
  ) => void;
  requestRecordDelete: (
    tabId: string,
    table: string,
    records: readonly RecordRef[],
  ) => void;
}

/** The name of one of the app's icons (`Icons` in `icons.tsx`). */
export type ActionIcon = keyof typeof Icons;

/** One of the entries an action shows as in a menu, when it shows as more than
 * its own ({@link ActionBase.variants}). */
export interface ActionVariant {
  /** Tells it from the action's other variants. */
  key: string;
  /** The action's own label ({@link actionLabel}), unless it says otherwise. */
  label?: string;
  icon: ActionIcon;
  command?: CommandId;
  run: (target: ActionTarget, handlers: ActionHandlers) => void;
}

/** What the variants of an action can depend on. */
export interface ActionSituation {
  /** The ids of the tracks in the play queue, in order. */
  queued: readonly string[];
}

interface ActionBase {
  id: RecordActionId;
  /** What it's called. */
  name: string;
  /** What it's called beside other tables' actions, naming its records'
   * table by `noun` ("Show album tracks"). Otherwise the noun follows the
   * name ("Edit album"). */
  qualifiedName?: (noun: string) => string;
  icon: ActionIcon;
  /** Destroys something: shown in red. */
  danger?: true;
  /** Acts on several records at once. An action that doesn't is offered only
   * on one. */
  multiple: boolean;
  /** Whether it acts at once, or opens a dialog that guides the user through
   * it (its menu entry ends in "…"). */
  opens: "now" | "modal";
  /** Offered on the global search's results. */
  globalSearch: boolean;
  /** The other places it's offered: every one, unless it lists them. */
  places?: readonly ActionPlace[];
  /** The command that does the same to the result selection, whose chord a
   * result row's menu shows beside it. */
  command?: CommandId;
  /** The command acts on only one table's records of the selection, so only
   * that table's entry names it. */
  commandLeadOnly?: true;
  /** The entries it shows as in a menu, instead of the one entry of its own,
   * when what it does depends on the situation — or none, when there's
   * nothing for it to do. The global search runs the action itself. */
  variants?: (
    target: ActionTarget,
    situation: ActionSituation,
  ) => ActionVariant[];
  run: (target: ActionTarget, handlers: ActionHandlers) => void;
}

/** An action on the records of one table. */
export interface CustomAction extends ActionBase {
  kind: "custom";
  table: string;
  /** The fields of its table (by column name) that offer it too, on their
   * record: what it acts on, or fills in. "Find cover art" is offered on an
   * album's `cover`. */
  fields?: readonly string[];
}

/** An action on records of any table. */
export interface CommonAction extends ActionBase {
  kind: "common";
}

export type RecordAction = CustomAction | CommonAction;

/** The `id`s of `records`. */
export function recordIds(records: readonly RecordRef[]): string[] {
  return records.flatMap((record) => {
    const id = record.key.find((k) => k.column === "id")?.value;
    return id ? [id] : [];
  });
}

/** "1 track" or "3 tracks". */
function tracksLabel(n: number): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? "track" : "tracks"}`;
}

/** Queues the target's tracks at `place`: by their rows when they have them,
 * so playback can carry on along those rows, and by id otherwise. */
function queue(
  target: ActionTarget,
  handlers: ActionHandlers,
  place: QueuePlace,
): void {
  if (target.rows) handlers.queueRows(target.tabId, target.rows, place);
  else handlers.queueTracks(recordIds(target.records), place);
}

/** Every custom action, in the order the UI lists them. */
export const CUSTOM_ACTIONS: readonly CustomAction[] = [
  {
    id: "track.play",
    kind: "custom",
    table: "track",
    name: "Play",
    icon: "Play",
    multiple: false,
    opens: "now",
    globalSearch: true,
    run: (target, handlers) => {
      const row = target.rows?.[0];
      if (row !== undefined) {
        handlers.playRow(target.tabId, row);
        return;
      }
      const [id] = recordIds(target.records);
      if (id !== undefined) handlers.playTrackAlone(id);
    },
  },
  {
    id: "track.queue",
    kind: "custom",
    table: "track",
    name: "Queue",
    icon: "QueueLast",
    multiple: true,
    opens: "now",
    globalSearch: true,
    command: "queue.add_selected",
    // With nothing else queued, "Queue"; otherwise a choice of "Queue next",
    // ahead of what's queued, and "Queue after 5 queued tracks", behind it.
    // And "Remove from queue", when any of them is queued.
    variants: (target, situation) => {
      const ids = new Set(recordIds(target.records));
      const queued = situation.queued.filter((id) => ids.has(id)).length;
      // What's queued besides these tracks, which is what they'd go before or
      // after.
      const others = situation.queued.length - queued;
      const variants: ActionVariant[] = [];
      if (others === 0 && queued < ids.size) {
        variants.push({
          key: "last",
          icon: "QueueLast",
          command: "queue.add_selected",
          run: (t, h) => queue(t, h, "last"),
        });
      }
      if (others > 0) {
        variants.push(
          {
            key: "next",
            label: "Queue next",
            icon: "QueueNext",
            command: "queue.add_selected_next",
            run: (t, h) => queue(t, h, "next"),
          },
          {
            key: "last",
            label: `Queue after ${others} queued ${others === 1 ? "track" : "tracks"}`,
            icon: "QueueLast",
            command: "queue.add_selected",
            run: (t, h) => queue(t, h, "last"),
          },
        );
      }
      if (queued > 0) {
        variants.push({
          key: "remove",
          label:
            ids.size === 1
              ? "Remove from queue"
              : `Remove ${tracksLabel(queued)} from queue`,
          icon: "Unqueue",
          command: "queue.remove_selected",
          run: (t, h) => {
            if (t.rows) h.unqueueRows(t.tabId, t.rows);
            else h.unqueueTracks(recordIds(t.records));
          },
        });
      }
      return variants;
    },
    run: (target, handlers) => queue(target, handlers, "last"),
  },
  {
    id: "track.rate",
    kind: "custom",
    table: "track",
    name: "Rate",
    icon: "Rate",
    multiple: true,
    opens: "modal",
    globalSearch: false,
    run: (target, handlers) =>
      handlers.requestRate(target.tabId, target.records),
  },
  {
    id: "track.add_to_playlist",
    kind: "custom",
    table: "track",
    name: "Add to playlist",
    qualifiedName: (noun) => `Add ${noun} to playlist`,
    icon: "Playlist",
    multiple: true,
    opens: "modal",
    globalSearch: false,
    run: (target, handlers) => {
      if (target.rows) {
        handlers.requestAddToPlaylist(target.tabId, target.rows);
      } else {
        handlers.requestAddTracksToPlaylist(
          target.tabId,
          recordIds(target.records),
        );
      }
    },
  },
  {
    id: "artist.show_albums",
    kind: "custom",
    table: "artist",
    name: "Show albums",
    qualifiedName: (noun) => `Show ${noun} albums`,
    icon: "Album",
    multiple: true,
    opens: "now",
    globalSearch: true,
    run: (target, handlers) =>
      handlers.navigateRecords(target.tabId, "artist_albums", target.records),
  },
  {
    id: "artist.show_tracks",
    kind: "custom",
    table: "artist",
    name: "Show tracks",
    qualifiedName: (noun) => `Show ${noun} tracks`,
    icon: "Track",
    multiple: true,
    opens: "now",
    globalSearch: true,
    run: (target, handlers) =>
      handlers.navigateRecords(target.tabId, "artist_tracks", target.records),
  },
  {
    id: "album.show_tracks",
    kind: "custom",
    table: "album",
    name: "Show tracks",
    qualifiedName: (noun) => `Show ${noun} tracks`,
    icon: "Track",
    multiple: true,
    opens: "now",
    globalSearch: true,
    run: (target, handlers) =>
      handlers.navigateRecords(target.tabId, "album_tracks", target.records),
  },
  {
    id: "album.find_cover",
    kind: "custom",
    table: "album",
    name: "Find cover art",
    qualifiedName: (noun) => `Find ${noun} cover art`,
    icon: "FindCover",
    multiple: true,
    opens: "modal",
    globalSearch: false,
    fields: ["cover"],
    run: (target, handlers) =>
      handlers.requestFindCover(target.tabId, target.records),
  },
];

/** Every common action, in the order the UI lists them. */
export const COMMON_ACTIONS: readonly CommonAction[] = [
  {
    id: "edit",
    kind: "common",
    name: "Edit",
    icon: "Edit",
    multiple: true,
    opens: "now",
    globalSearch: false,
    // Not the records the editor is already on.
    places: ["results", "related", "embedded"],
    run: (target, handlers) => {
      // An embedded record goes to the top of the editor it's in, with a way
      // back to the record it was in.
      if (target.place === "embedded") {
        handlers.pushRecordEditor(target.tabId, target.table, target.records);
      } else {
        handlers.openRecordEditor(target.tabId, target.table, target.records);
      }
    },
  },
  {
    id: "delete",
    kind: "common",
    name: "Delete",
    icon: "Delete",
    danger: true,
    multiple: true,
    opens: "modal",
    globalSearch: false,
    // A row's own records and the editor's, not records they lead to; and not
    // records embedded in the editor, which the form deletes itself, when it's
    // saved.
    places: ["results", "editor"],
    command: "records.delete_selected",
    commandLeadOnly: true,
    run: (target, handlers) =>
      handlers.requestRecordDelete(target.tabId, target.table, target.records),
  },
];

/** Every action, custom first. */
export const RECORD_ACTIONS: readonly RecordAction[] = [
  ...CUSTOM_ACTIONS,
  ...COMMON_ACTIONS,
];

/** The action `id`. */
export function recordAction(id: RecordActionId): RecordAction {
  const action = RECORD_ACTIONS.find((a) => a.id === id);
  if (!action) throw new Error(`no record action ${id}`);
  return action;
}

/** Whether `action` is offered at `place` on `count` records — at a `field`,
 * the column of the field it's offered on. */
export function isOffered(
  action: RecordAction,
  place: ActionPlace,
  count: number,
  field?: string,
): boolean {
  if (count === 0 || (count > 1 && !action.multiple)) return false;
  if (place === "search") return action.globalSearch;
  if (place === "field") {
    return (
      action.kind === "custom" &&
      field !== undefined &&
      (action.fields ?? []).includes(field)
    );
  }
  return (action.places ?? MENU_PLACES).includes(place);
}

/** Some records of one table that actions are offered on. */
export interface ActionGroup {
  table: string;
  records: readonly RecordRef[];
  rows?: readonly number[];
  selection?: "lead" | "member";
}

/** An action offered on some records. */
export interface OfferedAction {
  action: RecordAction;
  target: ActionTarget;
}

/** The actions offered on some records, as the UI lists them. */
export interface ActionListing {
  /** The custom actions, in {@link CUSTOM_ACTIONS} order. */
  custom: OfferedAction[];
  /** The common actions, in {@link COMMON_ACTIONS} order — each action's
   * entries in the order of the groups. */
  common: OfferedAction[];
  /** Whether the actions are on more than one table's records, so each names
   * its table ({@link actionLabel}). */
  qualified: boolean;
}

/** The actions offered at `place` on `groups`' records — the custom ones on
 * `customGroups` instead, when they're given: a record embedded through a
 * join table is edited as itself, but stands for the record it joins to. At a
 * `field`, `field` is its column. */
export function listActions(opts: {
  tabId: string;
  place: ActionPlace;
  groups: readonly ActionGroup[];
  customGroups?: readonly ActionGroup[];
  field?: string;
}): ActionListing {
  const offer = (action: RecordAction, group: ActionGroup): OfferedAction[] =>
    isOffered(action, opts.place, group.records.length, opts.field)
      ? [
          {
            action,
            target: {
              tabId: opts.tabId,
              place: opts.place,
              table: group.table,
              records: group.records,
              rows: group.rows,
              selection: group.selection,
            },
          },
        ]
      : [];
  const customGroups = opts.customGroups ?? opts.groups;
  const custom = CUSTOM_ACTIONS.flatMap((action) =>
    customGroups
      .filter((group) => group.table === action.table)
      .flatMap((group) => offer(action, group)),
  );
  const common = COMMON_ACTIONS.flatMap((action) =>
    opts.groups.flatMap((group) => offer(action, group)),
  );
  const tables = new Set(
    [...custom, ...common].map((offered) => offered.target.table),
  );
  return { custom, common, qualified: tables.size > 1 };
}

/** Whether any action is offered on field `column` of `table`'s records,
 * whatever the records: whether the field has a trigger to draw. */
export function fieldHasActions(table: string, column: string): boolean {
  return CUSTOM_ACTIONS.some(
    (action) =>
      action.table === table && (action.fields ?? []).includes(column),
  );
}

/** The custom actions the global search offers on a record of `table`, in
 * order. */
export function searchActions(table: string): CustomAction[] {
  return CUSTOM_ACTIONS.filter(
    (action) => action.table === table && isOffered(action, "search", 1),
  );
}

/** What a menu calls `action` on records of `table`: its name, naming the
 * table too when `qualified`, and ending in "…" when it opens a dialog. */
export function actionLabel(
  action: RecordAction,
  table: string,
  qualified: boolean,
): string {
  let label = action.name;
  if (qualified) {
    const noun = nounFor(table, 1) ?? table;
    label = action.qualifiedName?.(noun) ?? `${action.name} ${noun}`;
  }
  return action.opens === "modal" ? `${label}…` : label;
}

/** The command an entry for `target` names: the one that does the same to the
 * result selection, when the target is the selection's records. */
export function actionCommand(
  command: CommandId | undefined,
  action: RecordAction,
  target: ActionTarget,
): CommandId | undefined {
  if (command === undefined || target.selection === undefined) return undefined;
  if (action.commandLeadOnly && target.selection !== "lead") return undefined;
  return command;
}
