// The command registry.
//
// Every user-triggerable action the command palette or a keyboard shortcut can
// invoke is one entry here: a stable `snake_case`-ish id (the string persisted
// to the `settings.keybinding` table — never change a shipped one), a
// human-readable `"Category: Action"` title, a {@link When} context gating when
// its shortcut may fire, and a built-in default chord. User overrides layer on
// top (see `keymap.ts`); everything else uses its default.
//
// ## Commands intentionally not in this registry
//
// Commands whose target feature hasn't been built yet are omitted rather than
// left dead:
//
// - `tabs.pin_active` / `tabs.unpin_active` — tabs carry no pinned state.
//
// Their ids stay reserved: a stored override for one of them is skipped on
// load (`overridesFromEntries`) and left in the database untouched, so it
// comes back if the command does.

import { chordOf, type Chord } from "./chord";

/** Every command the palette lists and a keyboard shortcut can invoke. */
export type CommandId =
  | "palette.open"
  | "shortcuts.configure"
  | "presets.manage"
  | "app.check_for_updates"
  | "explorer.toggle"
  | "search.open"
  | "playback.toggle_play"
  | "playback.next_track"
  | "playback.previous_track"
  | "playback.seek_backward"
  | "playback.seek_forward"
  | "playback.manage_timeline"
  | "playback.close"
  | "queue.add_selected"
  | "queue.add_selected_next"
  | "queue.remove_selected"
  | "queue.clear"
  | "query.new"
  | "query.focus_filter"
  | "query.focus_sort"
  | "query.focus_display"
  | "query.refresh"
  | "query.change_base"
  | "query.duplicate"
  | "query.delete"
  | "query.export_data"
  | "query.convert_to_playlist"
  | "playlist.remove_selected_tracks"
  | "results.select_next"
  | "results.select_previous"
  | "results.extend_selection_down"
  | "results.extend_selection_up"
  | "results.select_first"
  | "results.select_last"
  | "results.open_selected"
  | "results.edit_selected"
  | "results.go_to_playing_track"
  | "results.focus"
  | "results.select_all"
  | "rating.playing_most_common"
  | "rating.selected_most_common"
  | "rating.playing_decrease"
  | "rating.playing_increase"
  | "record.focus"
  | "records.insert_new"
  | "records.delete_selected"
  | "record.save"
  | "record.autocomplete"
  | "selection.expand_nested"
  | "selection.collapse_nested"
  | "selection.delete"
  | "tabs.save_active"
  | "tabs.save_all"
  | "tabs.close_active"
  | "tabs.rename_active"
  | "tabs.next"
  | "tabs.previous"
  | "tabs.switch_next"
  | "tabs.switch_previous"
  | "tabs.move_left"
  | "tabs.move_right";

/** The context gating a command. Deliberately a fixed set of boolean predicates
 * over {@link CommandContext}, not an expression language. */
export type When =
  | "always"
  | "activeTab"
  | "queryTab"
  | "queryOnly"
  | "queryTracks"
  | "playlistResults"
  | "results"
  | "trackLoaded"
  | "tracksQueued"
  | "transport"
  | "resultsFocused"
  | "recordForm"
  | "recordModified"
  | "recordAutocomplete";

/** A snapshot of the app state the {@link When} predicates read, computed per
 * input pass / palette render. */
export interface CommandContext {
  /** A tab is open (and therefore active), whatever page it holds. */
  activeTab: boolean;
  /** The active tab is a query page — a query's or a playlist's: what the
   * builder and save commands need. */
  queryTabActive: boolean;
  /** The active tab is a query's page, not a playlist's. */
  queryOnlyActive: boolean;
  /** The active tab is a query (not a playlist) whose rows on screen are its
   * tracks: they carry a track id column, and its last run is neither still
   * going nor failed (`selectCanConvertToPlaylist`). */
  queryTracksActive: boolean;
  /** The active tab is a playlist with result rows, and the user isn't working
   * in a record editor form: the rows' own keys, which the form's give way
   * to. */
  playlistResultsActive: boolean;
  /** The active tab has result rows. */
  resultsAvailable: boolean;
  /** A track is loaded in the now-playing bar. */
  trackLoaded: boolean;
  /** At least one track is in the play queue. */
  tracksQueued: boolean;
  /** The user is working inside a record editor form: one of its items holds
   * focus, or it has a selection. The arrow keys belong to the form then, not to
   * the result rows or anything else on the page. */
  recordFormFocused: boolean;
  /** The active tab's record editor holds unsaved changes. */
  recordFormModified: boolean;
  /** A record editor field is in edit mode, with a value autocomplete can offer
   * suggestions for. */
  recordAutocompleteAvailable: boolean;
}

export interface CommandDef {
  id: CommandId;
  /** The palette/editor display title, `"Category: Action"`. */
  title: string;
  when: When;
  /** The built-in default chord; `null` for a command that ships unbound. */
  defaultChord: Chord | null;
  /** Stands down while a text field has focus, even for a ⌘/Ctrl chord — for a
   * chord the field has its own meaning for (⌘/Ctrl+A selects its text). */
  yieldsToTextFields?: boolean;
}

/** Every command, in the order the palette lists them (grouped by category). */
export const ALL_COMMANDS: readonly CommandDef[] = [
  {
    id: "palette.open",
    title: "Commands: Open command palette",
    when: "always",
    defaultChord: chordOf("mod+shift+P"),
  },
  {
    // Ships unbound — it's reachable from the palette, and an editor that can
    // rebind everything doesn't need to claim a chord itself.
    id: "shortcuts.configure",
    title: "Commands: Configure keyboard shortcuts",
    when: "always",
    defaultChord: null,
  },
  {
    // Ships unbound, like the shortcuts editor beside it: a settings page,
    // reached from the palette and the Settings menu. It opens the Data
    // structure page, which is where presets are managed now; the id is from
    // when they had a page to themselves, and stays as it shipped.
    id: "presets.manage",
    title: "App: Open data structure",
    when: "always",
    defaultChord: null,
  },
  {
    // Ships unbound: checking for a new client is a once-in-a-while action, and
    // it opens the About panel rather than acting invisibly — the check's result
    // (the two build ids, and whether they agree) is the point.
    id: "app.check_for_updates",
    title: "App: Check for updates",
    when: "always",
    defaultChord: null,
  },
  {
    // Needs a tab open: with none, the explorer is held open (`App`).
    id: "explorer.toggle",
    title: "Explorer: Toggle explorer sidebar",
    when: "activeTab",
    defaultChord: chordOf("mod+B"),
  },
  {
    // Toggles: the same chord closes it again, as the palette's does.
    id: "search.open",
    title: "Search: Search artists, albums and tracks",
    when: "always",
    defaultChord: chordOf("mod+K"),
  },
  {
    id: "playback.toggle_play",
    title: "Playback: Toggle play/pause of active track",
    when: "trackLoaded",
    defaultChord: chordOf("Space"),
  },
  {
    id: "playback.next_track",
    title: "Playback: Skip to next track",
    when: "trackLoaded",
    defaultChord: chordOf("PageDown"),
  },
  {
    id: "playback.previous_track",
    title: "Playback: Skip to previous track",
    when: "trackLoaded",
    defaultChord: chordOf("PageUp"),
  },
  // Left and Right are the record editor form's too (expanding and collapsing
  // nested items), which wins while it has focus: `transport` stands down then.
  {
    id: "playback.seek_backward",
    title: "Playback: Seek back 10 seconds",
    when: "transport",
    defaultChord: chordOf("Left"),
  },
  {
    id: "playback.seek_forward",
    title: "Playback: Seek forward 10 seconds",
    when: "transport",
    defaultChord: chordOf("Right"),
  },
  // Unbound: it's a dialog raised now and then, from the bar's own menu.
  {
    id: "playback.manage_timeline",
    title: "Playback: Manage timeline of active track",
    when: "trackLoaded",
    defaultChord: null,
  },
  // Unbound: the now-playing bar's "Close" — stops playback and dismisses the
  // bar.
  {
    id: "playback.close",
    title: "Playback: Close",
    when: "trackLoaded",
    defaultChord: null,
  },
  // The queue's commands ship unbound: Alt+click (or a swipe right) is the
  // quick way to queue a row, and the row's context menu names them.
  {
    id: "queue.add_selected",
    title: "Queue: Add the selected tracks to the end of the queue",
    when: "results",
    defaultChord: null,
  },
  {
    id: "queue.add_selected_next",
    title: "Queue: Add the selected tracks to the front of the queue",
    when: "results",
    defaultChord: null,
  },
  {
    id: "queue.remove_selected",
    title: "Queue: Remove the selected tracks from the queue",
    when: "tracksQueued",
    defaultChord: null,
  },
  {
    id: "queue.clear",
    title: "Queue: Clear the queue",
    when: "tracksQueued",
    defaultChord: null,
  },
  {
    id: "query.new",
    title: "Query: New query",
    when: "always",
    defaultChord: chordOf("mod+N"),
  },
  {
    id: "query.focus_filter",
    title: "Query: Focus filter builder",
    when: "queryTab",
    defaultChord: chordOf("mod+shift+F"),
  },
  {
    id: "query.focus_sort",
    title: "Query: Focus sort builder",
    when: "queryTab",
    defaultChord: chordOf("mod+shift+S"),
  },
  {
    id: "query.focus_display",
    title: "Query: Focus display builder",
    when: "queryTab",
    defaultChord: chordOf("mod+shift+D"),
  },
  {
    // The toolbar's Refresh: runs the active page's query again.
    id: "query.refresh",
    title: "Query: Refresh query",
    when: "queryTab",
    defaultChord: chordOf("F5"),
  },
  // The five below ship unbound, as the wrench menu's and the tab handle's rows
  // they stand for did.
  {
    // Raises the wrench menu with its Base submenu open, there to pick from.
    id: "query.change_base",
    title: "Query: Change base",
    when: "queryOnly",
    defaultChord: null,
  },
  {
    // The toolbar's Save, for a query whose save failed or that has never
    // been saved: one saves itself as it's edited otherwise. ⌘/Ctrl+S is the
    // record editor's (`record.save`). The id is from when this was titled
    // "Tabs: Save active tab", and stays as it shipped.
    id: "tabs.save_active",
    title: "Query: Save",
    when: "queryTab",
    defaultChord: null,
  },
  {
    // A query's duplicate opens unsaved; a playlist's is saved.
    id: "query.duplicate",
    title: "Query: Duplicate",
    when: "queryTab",
    defaultChord: null,
  },
  {
    // Asks first.
    id: "query.delete",
    title: "Query: Delete",
    when: "queryTab",
    defaultChord: null,
  },
  {
    id: "query.export_data",
    title: "Query: Export results data",
    when: "queryTab",
    defaultChord: null,
  },
  {
    // Ships unbound, as the spec asks: it's a rare, heavyweight action (it
    // saves a new playlist), reachable from the palette and the wrench menu.
    id: "query.convert_to_playlist",
    title: "Query: Convert to playlist",
    when: "queryTracks",
    defaultChord: null,
  },
  {
    // Shares `Delete` with `selection.delete`: their contexts never hold at
    // once (`playlistResults` stands down while a record form has focus), so
    // the record form's Delete stays its own.
    id: "playlist.remove_selected_tracks",
    title: "Playlist: Remove selected tracks",
    when: "playlistResults",
    defaultChord: chordOf("Delete"),
  },
  {
    id: "results.select_next",
    title: "Selection: Select down",
    when: "results",
    defaultChord: chordOf("Down"),
  },
  {
    id: "results.select_previous",
    title: "Selection: Select up",
    when: "results",
    defaultChord: chordOf("Up"),
  },
  {
    id: "results.extend_selection_down",
    title: "Selection: Extend selection down",
    when: "results",
    defaultChord: chordOf("shift+Down"),
  },
  {
    id: "results.extend_selection_up",
    title: "Selection: Extend selection up",
    when: "results",
    defaultChord: chordOf("shift+Up"),
  },
  {
    // Stand down in a text field (where they move the caret to its start or
    // end) and in the record form.
    id: "results.select_first",
    title: "Selection: Select first record",
    when: "resultsFocused",
    defaultChord: chordOf("mod+Home"),
    yieldsToTextFields: true,
  },
  {
    id: "results.select_last",
    title: "Selection: Select last record",
    when: "resultsFocused",
    defaultChord: chordOf("mod+End"),
    yieldsToTextFields: true,
  },
  {
    // The keyboard's double click, through the same action: opens the row the
    // arrow keys are on — plays its track, or opens an album's tracks or an
    // artist's albums. Stands down while the record editor form has focus,
    // where Enter acts on the focused field instead.
    id: "results.open_selected",
    title: "Results: Open selected row",
    when: "resultsFocused",
    defaultChord: chordOf("Enter"),
  },
  {
    // Opens the record editor on the current row selection — the keyboard/
    // palette equivalent of a row's "Edit {table}" context-menu entry — or
    // closes it when it's already open. `when` only requires *some* results
    // (not a non-empty selection): opening does nothing if nothing's selected,
    // same as the other row commands racing a tab close.
    //
    // The id predates the toggle (it was "Results: Edit selected rows") and
    // stays, since it's what a user's override is stored under.
    id: "results.edit_selected",
    title: "Record editor: Toggle record editor",
    when: "results",
    defaultChord: chordOf("mod+E"),
  },
  {
    // Moves the rows' selection to the playing track and scrolls it into view,
    // in the tab it was played from — the now-playing bar's "Locate".
    id: "results.go_to_playing_track",
    title: "Results: Go to the currently playing track",
    when: "trackLoaded",
    defaultChord: chordOf("mod+G"),
  },
  {
    // Ships unbound. Hands the keyboard back to the rows (the arrow keys,
    // Shift+arrows, select all) from a text field or the record editor form.
    id: "results.focus",
    title: "Results: Focus results",
    when: "results",
    defaultChord: null,
  },
  {
    // Ships unbound. Opens the editor first when it's closed.
    id: "record.focus",
    title: "Record editor: Focus record editor",
    when: "queryTab",
    defaultChord: null,
  },
  // The two below ship unbound. They're the toolbar's "New …" button and a
  // result row menu's "Delete …" entry, for the base table's records.
  {
    // A new record of the active query's base table, in the record editor —
    // nothing on a page with no table to add to (`selectNewRecordTable`).
    id: "records.insert_new",
    title: "Records: Insert new record",
    when: "queryTab",
    defaultChord: null,
  },
  {
    // Raises the "Delete records" dialog on the selected rows' records of the
    // base table (`deletableGroup`). The dialog deletes nothing until it's
    // confirmed.
    id: "records.delete_selected",
    title: "Records: Delete selected records",
    when: "results",
    defaultChord: null,
  },
  // The rating commands ship unbound: they're for a user who wants to bind
  // their own quick-rate keys. "The most common rating" is the rating the most
  // tracks in the collection have.
  {
    id: "rating.playing_most_common",
    title: "Rating: Give the currently playing track the most common rating",
    when: "trackLoaded",
    defaultChord: null,
  },
  {
    id: "rating.selected_most_common",
    title: "Rating: Give the selected tracks the most common rating",
    when: "results",
    defaultChord: null,
  },
  {
    id: "rating.playing_decrease",
    title: "Rating: Decrease the rating of the currently playing track",
    when: "trackLoaded",
    defaultChord: null,
  },
  {
    id: "rating.playing_increase",
    title: "Rating: Increase the rating of the currently playing track",
    when: "trackLoaded",
    defaultChord: null,
  },
  {
    // Stands down in a text field (its own select-all) and in the record form
    // (whose items are what the keyboard is aimed at then).
    id: "results.select_all",
    title: "Selection: Select all rows",
    when: "resultsFocused",
    defaultChord: chordOf("mod+A"),
    yieldsToTextFields: true,
  },
  {
    // The record editor's Save button. Not `tabs.save_active`, which saves the
    // query itself and ships unbound.
    id: "record.save",
    title: "Record editor: Save changes",
    when: "recordModified",
    defaultChord: chordOf("mod+S"),
  },
  {
    // Only claims the chord where there's autocomplete to turn on. Anywhere else
    // Ctrl+Enter is left to the text box, where it ends the edit as Enter does.
    id: "record.autocomplete",
    title: "Record editor: Autocomplete value",
    when: "recordAutocomplete",
    defaultChord: chordOf("ctrl+Enter"),
  },
  // The three commands below act on the record editor form's selection — the
  // items it has selected, or the one it has focused. They're gated on the form
  // holding focus, which is what lets them claim bare arrow keys and Delete
  // without taking those keys from the rest of the app.
  {
    id: "selection.expand_nested",
    title: "Selection: Expand nested items",
    when: "recordForm",
    defaultChord: chordOf("Right"),
  },
  {
    id: "selection.collapse_nested",
    title: "Selection: Collapse nested items",
    when: "recordForm",
    defaultChord: chordOf("Left"),
  },
  {
    id: "selection.delete",
    title: "Selection: Delete",
    when: "recordForm",
    defaultChord: chordOf("Delete"),
  },
  {
    id: "tabs.save_all",
    title: "Tabs: Save all unsaved tabs",
    when: "activeTab",
    defaultChord: chordOf("mod+alt+S"),
  },
  {
    id: "tabs.close_active",
    title: "Tabs: Close active tab",
    when: "activeTab",
    defaultChord: chordOf("mod+alt+W"),
  },
  {
    // Renames the query or playlist behind the active tab. `queryTab` is
    // exactly "the active tab is a renamable source": the settings-like tabs
    // (shortcuts, data structure, log) have a fixed name and no such object.
    id: "tabs.rename_active",
    title: "Tabs: Rename current tab",
    when: "queryTab",
    defaultChord: chordOf("F2"),
  },
  {
    id: "tabs.next",
    title: "Tabs: Go to next tab (tab bar order)",
    when: "activeTab",
    defaultChord: chordOf("mod+alt+Right"),
  },
  {
    id: "tabs.previous",
    title: "Tabs: Go to previous tab (tab bar order)",
    when: "activeTab",
    defaultChord: chordOf("mod+alt+Left"),
  },
  {
    // Opens the tab switcher, which stays up while the modifier is held, and
    // steps through the tabs most recently used first.
    id: "tabs.switch_next",
    title: "Tabs: Switch to next tab (most recently used)",
    when: "activeTab",
    defaultChord: chordOf("ctrl+Tab"),
  },
  {
    id: "tabs.switch_previous",
    title: "Tabs: Switch to previous tab (most recently used)",
    when: "activeTab",
    defaultChord: chordOf("ctrl+shift+Tab"),
  },
  {
    id: "tabs.move_left",
    title: "Tabs: Move active tab to the left",
    when: "activeTab",
    defaultChord: chordOf("mod+shift+alt+Left"),
  },
  {
    id: "tabs.move_right",
    title: "Tabs: Move active tab to the right",
    when: "activeTab",
    defaultChord: chordOf("mod+shift+alt+Right"),
  },
];

const BY_ID = new Map<CommandId, CommandDef>(
  ALL_COMMANDS.map((c) => [c.id, c]),
);

/** The definition for a known command id. */
export function commandDef(id: CommandId): CommandDef {
  const def = BY_ID.get(id);
  if (!def) throw new Error(`unknown command: ${id}`);
  return def;
}

/** Resolves a persisted id back to its command, or `undefined` for an id this
 * build doesn't know (an override for an omitted or newer command). */
export function commandDefById(id: string): CommandDef | undefined {
  return BY_ID.get(id as CommandId);
}

/** Whether a command's context is satisfied — the gate on both its shortcut
 * firing and its appearance in the palette. */
export function whenSatisfied(when: When, ctx: CommandContext): boolean {
  switch (when) {
    case "always":
      return true;
    case "activeTab":
      return ctx.activeTab;
    case "queryTab":
      return ctx.queryTabActive;
    case "queryOnly":
      return ctx.queryOnlyActive;
    case "queryTracks":
      return ctx.queryTracksActive;
    case "playlistResults":
      return ctx.playlistResultsActive;
    case "results":
      return ctx.resultsAvailable;
    case "trackLoaded":
      return ctx.trackLoaded;
    case "tracksQueued":
      return ctx.tracksQueued;
    case "transport":
      return ctx.trackLoaded && !ctx.recordFormFocused;
    case "resultsFocused":
      return ctx.resultsAvailable && !ctx.recordFormFocused;
    case "recordForm":
      return ctx.recordFormFocused;
    case "recordModified":
      return ctx.recordFormModified;
    case "recordAutocomplete":
      return ctx.recordAutocompleteAvailable;
  }
}

/** Pairs of contexts that can never hold at once, whatever the app's state.
 * Kept short and explicit: any pair not listed is assumed to overlap. */
const DISJOINT_WHENS: readonly (readonly [When, When])[] = [
  // `playlistResults` stands down while a record form has focus.
  ["playlistResults", "recordForm"],
  // One is a query's page, the other a playlist's.
  ["playlistResults", "queryTracks"],
  ["playlistResults", "queryOnly"],
  // Both stand down while a record form has focus.
  ["transport", "recordForm"],
  ["resultsFocused", "recordForm"],
];

/** Whether contexts `a` and `b` can hold at the same time. Two commands may
 * share a chord only when they can't, since then a keypress never has to
 * choose between them. */
export function whensOverlap(a: When, b: When): boolean {
  return !DISJOINT_WHENS.some(
    ([x, y]) => (x === a && y === b) || (x === b && y === a),
  );
}

/** A short label for the shortcuts editor's "When" column. Empty for `always`. */
export function whenLabel(when: When): string {
  switch (when) {
    case "always":
      return "";
    case "activeTab":
      return "tab open";
    case "queryTab":
      return "query tab active";
    case "queryOnly":
      return "query (not playlist) active";
    case "queryTracks":
      return "query of tracks";
    case "playlistResults":
      return "playlist results";
    case "results":
      return "results";
    case "trackLoaded":
      return "track loaded";
    case "tracksQueued":
      return "tracks queued";
    case "transport":
      return "track loaded";
    case "resultsFocused":
      return "results";
    case "recordForm":
      return "record editor focused";
    case "recordModified":
      return "record editor modified";
    case "recordAutocomplete":
      return "editing a record field";
  }
}
