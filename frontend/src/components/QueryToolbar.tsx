import { useRef, useState, type JSX } from "react";
import type { CommandId } from "../commands/registry";
import { Icons, type IconComponent } from "../icons";
import { sectionLabel, type Section } from "../query/definition";
import { nounFor } from "../query/entityNames";
import {
  selectBuilderSection,
  selectCanRedo,
  selectCanUndo,
  selectDiagnosticSection,
  selectFullEditorOpen,
  selectIsFullQuery,
  selectIsUnsaved,
  selectIsWriting,
  selectNewRecordTable,
  selectPageBase,
  selectPageChangedElsewhere,
  selectResultCount,
  selectRunning,
  selectTab,
} from "../stores/app";
import { useApp, useAppActions } from "../stores/react";
import IconButton from "./ui/IconButton";
import SplitButton from "./ui/SplitButton";
import { Menu } from "./ui/Menu";
import PageActionsMenu from "./PageActionsMenu";
import PlaylistTrackPicker from "./PlaylistTrackPicker";
import SectionOptionsMenu from "./builder/SectionOptionsMenu";
import QueryBuilder from "./builder/QueryBuilder";
import PresetSaveModal from "./PresetSaveModal";
import QueryDiagnosticBar from "./QueryDiagnosticBar";
import ViewSqlModal from "./ViewSqlModal";
import { cx } from "./ui/cx";
import { CHANGED_SINCE_RUN } from "./ui/ChangedDot";
import { useElementWidth } from "./ui/useElementWidth";

/** Width at/below which the bar drops the section buttons' text labels. */
const COMPACT_WIDTH = 500;

/** The section toggles, each with the command that opens (and focuses) its
 * builder from the keyboard. */
const SECTIONS: {
  section: Section;
  icon: IconComponent;
  command: CommandId;
}[] = [
  { section: "filter", icon: Icons.Filter, command: "query.focus_filter" },
  { section: "sort", icon: Icons.Sort, command: "query.focus_sort" },
  { section: "display", icon: Icons.Display, command: "query.focus_display" },
];

/** A human label for the result count, thousands grouped ("1,362 tracks").
 * Names the base table's entity; "results" when there is no known base table
 * (a full Querydown query, or a table the entity mapping doesn't know). */
function resultCountLabel(n: number, base: string | null): string {
  const noun = nounFor(base, n) ?? (n === 1 ? "result" : "results");
  return `${n.toLocaleString("en-US")} ${noun}`;
}

function Separator(): JSX.Element {
  return <div className="bg-edge mx-1 h-5 w-px shrink-0" />;
}

/** The query-page toolbar: a top control line over a conditionally-shown
 * builder line for the open section. The control line runs, left to right: the
 * wrench query-actions menu · a separator · the Filter/Sort/Display section
 * toggles · then, each only while it applies, Undo, Redo and Save (behind a
 * separator of their own while any of them shows; Undo and Redo dim while a
 * write to a playlist's entries is in flight) — and, at the far right, the
 * result count, "New …" (a new record of the base table, where the record
 * editor can make one), a playlist's "Add tracks" (the record picker on
 * `track`) and Refresh, dotted when what the rows answer has changed since
 * they ran. */
export default function QueryToolbar(props: { tabId: string }): JSX.Element {
  const unsaved = useApp((s) => selectIsUnsaved(s, props.tabId));
  const canUndo = useApp((s) => selectCanUndo(s, props.tabId));
  const canRedo = useApp((s) => selectCanRedo(s, props.tabId));
  // Undo and Redo wait on a write to the page's playlist entries.
  const writing = useApp((s) => selectIsWriting(s, props.tabId));
  const count = useApp((s) => selectResultCount(s, props.tabId));
  // Full mode swaps the three section toggles for one Querydown toggle, so what
  // "the builder is open" means swaps with it.
  const fullMode = useApp((s) => selectIsFullQuery(s, props.tabId));
  const base = useApp((s) => selectPageBase(s, props.tabId));
  const fullEditorOpen = useApp((s) => selectFullEditorOpen(s, props.tabId));
  const section = useApp((s) => selectBuilderSection(s, props.tabId));
  const running = useApp((s) => selectRunning(s, props.tabId));
  const changedElsewhere = useApp((s) =>
    selectPageChangedElsewhere(s, props.tabId),
  );
  const playlist = useApp(
    (s) => selectTab(s, props.tabId)?.kind === "playlist",
  );
  const newRecordTable = useApp((s) => selectNewRecordTable(s, props.tabId));
  // `query.change_base` opens the wrench menu, its Base submenu with it.
  const baseMenuRequested = useApp((s) => s.baseMenuRequest === props.tabId);
  const builderOpen = fullMode ? fullEditorOpen : section !== null;
  // The section whose toggle is marked: the one the error strip's problem is
  // in.
  const problemSection = useApp((s) => selectDiagnosticSection(s, props.tabId));
  const {
    saveQuery,
    runQuery,
    undo,
    redo,
    toggleFullEditor,
    toggleBuilderSection,
    openNewRecord,
  } = useAppActions();

  // The track picker behind a playlist's "Add tracks".
  const [addingTracks, setAddingTracks] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const compact = useElementWidth(containerRef) <= COMPACT_WIDTH;

  return (
    <div data-testid="query-toolbar" className="bg-panel shrink-0">
      <div
        ref={containerRef}
        className={cx("flex h-[38px] items-center gap-1 px-1.5", {
          "border-edge border-b": !builderOpen,
        })}
      >
        <Menu
          align="start"
          width="210px"
          openRequested={baseMenuRequested}
          trigger={(api) => (
            <IconButton
              icon={Icons.Build}
              label={playlist ? "Playlist actions" : "Query actions"}
              active={api.open}
              onClick={() => api.toggle()}
            />
          )}
        >
          <PageActionsMenu tabId={props.tabId} />
        </Menu>

        <Separator />

        {fullMode ? (
          <SplitButton
            icon={Icons.Querydown}
            label="Querydown"
            active={fullEditorOpen}
            showLabel={!compact}
            showMenu={false}
            alert={problemSection === "full"}
            onMainClick={() => toggleFullEditor(props.tabId)}
          />
        ) : (
          SECTIONS.map((s) => (
            <SplitButton
              key={s.section}
              icon={s.icon}
              label={sectionLabel(s.section)}
              active={section === s.section}
              showLabel={!compact}
              command={s.command}
              alert={problemSection === s.section}
              onMainClick={() => toggleBuilderSection(props.tabId, s.section)}
              menu={
                <SectionOptionsMenu tabId={props.tabId} section={s.section} />
              }
              menuWidth="220px"
            />
          ))
        )}

        {(canUndo || canRedo || unsaved) && <Separator />}
        {canUndo && (
          <IconButton
            icon={Icons.Undo}
            label="Undo"
            disabled={writing}
            onClick={() => undo(props.tabId)}
          />
        )}
        {canRedo && (
          <IconButton
            icon={Icons.Redo}
            label="Redo"
            disabled={writing}
            onClick={() => redo(props.tabId)}
          />
        )}
        {unsaved && (
          <IconButton
            icon={Icons.Save}
            label="Save"
            command="tabs.save_active"
            onClick={() => saveQuery(props.tabId)}
          />
        )}

        <div className="flex-1" />
        {count !== undefined && (
          <span className="text-ink-weak px-1 text-xs whitespace-nowrap">
            {resultCountLabel(count, fullMode ? null : base)}
          </span>
        )}
        {/* A new record of the base table, in the record editor. */}
        {newRecordTable !== undefined && (
          <IconButton
            icon={Icons.Add}
            label={`New ${nounFor(newRecordTable, 1) ?? `${newRecordTable} record`}`}
            command="records.insert_new"
            onClick={() => openNewRecord(props.tabId)}
          />
        )}
        {/* A playlist's tracks, searched for and added one at a time. */}
        {playlist && (
          <IconButton
            icon={Icons.Add}
            label="Add tracks"
            onClick={() => setAddingTracks(true)}
          />
        )}
        {/* The glyph turns while the run it starts is in flight. Its circular
            arrow is drawn centred in the icon's own box, so the default
            transform origin already spins it about the centre of the circle
            rather than about the arrowhead that juts out past it. */}
        {/* A dot when what the rows answer has changed since they ran (on
            another device, or by a structure change made here): the change
            came in, the rows wait for this. */}
        <IconButton
          icon={Icons.Refresh}
          label="Refresh"
          command="query.refresh"
          description={changedElsewhere ? CHANGED_SINCE_RUN : undefined}
          badge={changedElsewhere}
          iconClassName={cx({ "animate-spin": running })}
          onClick={() => runQuery(props.tabId)}
        />
      </div>

      {builderOpen && <QueryBuilder tabId={props.tabId} />}
      <QueryDiagnosticBar tabId={props.tabId} />

      {addingTracks && (
        <PlaylistTrackPicker
          sourceId={props.tabId}
          onClose={() => setAddingTracks(false)}
        />
      )}
      <PresetSaveModal tabId={props.tabId} />
      <ViewSqlModal />
    </div>
  );
}
