import { useMemo, useState, type JSX } from "react";
import { TREE_PAD } from "../gestures/useTreeDrag";
import { Icons } from "../icons";
import { buildTree, pruneTree, visibleRows } from "../query/explorerTree";
import { useApp, useAppActions, useStores } from "../stores/react";
import FolderRow from "./FolderRow";
import SourceRow from "./SourceRow";
import TreeNameField from "./TreeNameField";
import { Modal } from "./ui/Modal";
import { cx } from "./ui/cx";

/** What the explorer's rows are handed for the drag and rename gestures, which
 * the dialog's tree has none of. */
const STILL_ROW = {
  renaming: false,
  dragging: false,
  dropTarget: false,
  onBeginRename: () => {},
  onCommitRename: () => {},
  onCancelRename: () => {},
  onPointerDown: () => {},
  onContextMenu: (e: { preventDefault: () => void }) => e.preventDefault(),
};

/** How many tracks the dialog adds, as it says it. */
function tracksLabel(n: number): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? "track" : "tracks"}`;
}

/** The "Add to playlist…" dialog, raised from a result row's menu (or the
 * multi-select toolbar's): the sources tree, showing only playlists — and only
 * the folders with a playlist somewhere below them. Clicking a playlist adds
 * the tracks to its end and closes the dialog; Escape, a click outside, or
 * the × closes it adding nothing. "New playlist", above them, asks for a name
 * in its own row, then saves a playlist of the tracks at the top level.
 *
 * On a playlist's page, the playlist the tracks were chosen from is left out:
 * the spec has no flow for adding a playlist's tracks to itself. */
export default function AddToPlaylistModal(): JSX.Element | null {
  const pending = useApp((s) => s.pendingAddToPlaylist);
  const { cancelAddToPlaylist } = useAppActions();
  if (!pending) return null;
  return (
    <Modal
      title="Add to playlist"
      subtitle={tracksLabel(pending.trackIds.length)}
      onClose={cancelAddToPlaylist}
      width="320px"
    >
      <AddToPlaylistBody fromTabId={pending.fromTabId} />
    </Modal>
  );
}

/** The dialog's contents, its own component because its folders' expansion
 * is seeded once, as it opens, from the explorer's — and kept to itself from
 * then on, so expanding a folder here doesn't expand it in the explorer. */
function AddToPlaylistBody(props: { fromTabId: string }): JSX.Element {
  const stores = useStores();
  const sources = useApp((s) => s.sources.data);
  const folders = useApp((s) => s.folders.data);
  const { confirmAddToPlaylist } = useAppActions();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => stores.app.store.getState().expandedFolders,
  );

  const { fromTabId } = props;
  const tree = useMemo(
    () =>
      pruneTree(
        buildTree(sources, folders),
        // A playlist's tab id is its source id.
        (source) => source.kind === "playlist" && source.id !== fromTabId,
      ),
    [sources, folders, fromTabId],
  );
  const rows = useMemo(() => visibleRows(tree, expanded), [tree, expanded]);

  const toggle = (id: string) =>
    setExpanded((open) => {
      const next = new Set(open);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <div className="border-edge max-h-[60vh] overflow-y-auto rounded-md border py-1">
      <NewPlaylistRow />
      <div role="tree" aria-label="Playlists">
        {rows.map((row) => {
          const { node } = row;
          return node.kind === "source" ? (
            <SourceRow
              key={`source:${node.id}`}
              id={node.id}
              kind={node.source.kind}
              open={false}
              active={false}
              name={node.name}
              depth={row.depth}
              {...STILL_ROW}
              onOpen={() => confirmAddToPlaylist(node.id)}
            />
          ) : (
            <FolderRow
              key={`folder:${node.id}`}
              name={node.name}
              depth={row.depth}
              expanded={row.expanded}
              {...STILL_ROW}
              onToggle={() => toggle(node.id)}
            />
          );
        })}
        {rows.length === 0 && (
          <div className="text-ink-weak flex h-[26px] items-center px-3 text-sm">
            No playlists
          </div>
        )}
      </div>
    </div>
  );
}

/** "New playlist": a row that becomes a name field when chosen. Enter (or
 * leaving the field) with a name saves the playlist and closes the dialog;
 * Escape, or no name, puts the row back. */
function NewPlaylistRow(): JSX.Element {
  const { confirmAddToNewPlaylist } = useAppActions();
  const [naming, setNaming] = useState(false);
  const rowClass =
    "flex w-full items-center py-1 pr-2 text-left outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent";
  const icon = <Icons.Add className="text-ink-weak size-[14px] shrink-0" />;
  if (naming) {
    return (
      <div className={rowClass} style={{ paddingLeft: TREE_PAD }}>
        <span className="size-4 shrink-0" aria-hidden="true" />
        {icon}
        <TreeNameField
          label="New playlist name"
          name=""
          onCommit={(name) => {
            if (name.trim() === "") setNaming(false);
            else confirmAddToNewPlaylist(name);
          }}
          onCancel={() => setNaming(false)}
        />
      </div>
    );
  }
  return (
    <button
      type="button"
      className={cx(rowClass, "hover:bg-hover cursor-default")}
      style={{ paddingLeft: TREE_PAD }}
      onClick={() => setNaming(true)}
    >
      <span className="size-4 shrink-0" aria-hidden="true" />
      {icon}
      <span className="text-ink ml-1 truncate text-sm">New playlist</span>
    </button>
  );
}
