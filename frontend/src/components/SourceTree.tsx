import {
  useMemo,
  useRef,
  useState,
  type JSX,
  type MouseEvent,
  type RefObject,
} from "react";
import { TREE_INDENT, TREE_PAD, useTreeDrag } from "../gestures/useTreeDrag";
import { Icons } from "../icons";
import {
  buildTree,
  visibleRows,
  type TreeItemRef,
} from "../query/explorerTree";
import { useApp, useAppActions } from "../stores/react";
import FolderRow from "./FolderRow";
import SourceOptions from "./SourceOptions";
import SourceRow from "./SourceRow";
import TreeNameField from "./TreeNameField";
import { ContextMenu } from "./ui/ContextMenu";
import { MenuItem } from "./ui/Menu";
import { usePersistentSidebar } from "./ui/usePersistentSidebar";

/** A folder's context menu. */
function FolderMenu(props: { id: string }): JSX.Element {
  const actions = useAppActions();
  const item = { kind: "folder", id: props.id } as const;
  return (
    <>
      <MenuItem
        icon={Icons.Query}
        label="Add query"
        onClick={() => actions.addQuery(props.id)}
      />
      <MenuItem
        icon={Icons.Playlist}
        label="Add playlist"
        onClick={() => actions.addPlaylist(props.id)}
      />
      <MenuItem
        icon={Icons.NewFolder}
        label="Add folder"
        onClick={() => actions.newFolder(props.id)}
      />
      <MenuItem
        icon={Icons.Rename}
        label="Rename folder"
        onClick={() => actions.beginTreeRename(item)}
      />
      <MenuItem
        icon={Icons.Delete}
        label="Delete folder"
        danger
        onClick={() => actions.deleteFolder(props.id)}
      />
    </>
  );
}

/** The saved sources, as the tree of folders the user arranges them in: the
 * rows (folders expanded or not), drag-to-rearrange across
 * them, and each item's context menu (a right-click, or a touch held on it and
 * let go).
 *
 * `scrollRef` is the element the rows scroll in, which a drag scrolls when it
 * nears the top or bottom. */
export default function SourceTree(props: {
  scrollRef: RefObject<HTMLElement | null>;
}): JSX.Element {
  const sources = useApp((s) => s.sources.data);
  const folders = useApp((s) => s.folders.data);
  const expanded = useApp((s) => s.expandedFolders);
  const tabs = useApp((s) => s.tabs);
  const activeTabId = useApp((s) => s.activeTabId);
  const openIds = useMemo(() => new Set(tabs.map((t) => t.id)), [tabs]);
  const renaming = useApp((s) => s.renamingTreeItem);
  const newQuery = useApp((s) => s.newTreeQuery);
  // The playlist result rows being dragged would be dropped on, if any.
  const rowDropTarget = useApp((s) => s.rowDrag?.over ?? null);
  const actions = useAppActions();
  const persistent = usePersistentSidebar();

  const tree = useMemo(() => buildTree(sources, folders), [sources, folders]);
  const rows = useMemo(() => visibleRows(tree, expanded), [tree, expanded]);

  const [menu, setMenu] = useState<{
    item: TreeItemRef;
    x: number;
    y: number;
  } | null>(null);

  const listRef = useRef<HTMLDivElement>(null);
  const dnd = useTreeDrag({
    listRef,
    scrollRef: props.scrollRef,
    tree,
    rows,
    onDrop: actions.moveTreeItem,
    onHold: (item, x, y) => setMenu({ item, x, y }),
  });
  const drag = dnd.drag;
  const target = drag?.target ?? null;

  // The name field for a query being added goes where it will be saved: at the
  // top of its folder, just under the folder's own row.
  const newQueryRow = (depth: number) => (
    <NewQueryRow
      key="new-query"
      depth={depth}
      onCommit={(name) => {
        actions.commitNewTreeQuery(name);
        // A drawer would cover the page just opened.
        if (!persistent && name.trim() !== "") actions.setSidebarOpen(false);
      }}
      onCancel={actions.cancelNewTreeQuery}
    />
  );

  return (
    <div ref={listRef} role="tree" aria-label="Sources" className="relative">
      {newQuery?.folder === null && newQueryRow(0)}
      {rows.flatMap((row) => {
        const { node } = row;
        const dragging =
          drag?.item.kind === node.kind && drag.item.id === node.id;
        const item = { kind: node.kind, id: node.id };
        const rename = {
          renaming: renaming?.kind === node.kind && renaming.id === node.id,
          onBeginRename: () => actions.beginTreeRename(item),
          onCommitRename: (name: string) =>
            actions.commitTreeRename(item, name),
          onCancelRename: actions.cancelTreeRename,
        };
        const onContextMenu = (e: MouseEvent<HTMLElement>) => {
          e.preventDefault();
          // A touch resting on the row is picking it up; its menu comes
          // with the release (`onHold`), if the row isn't moved.
          if (dnd.pressing()) return;
          setMenu({ item, x: e.clientX, y: e.clientY });
        };
        if (node.kind === "source") {
          return (
            <SourceRow
              key={`source:${node.id}`}
              id={node.id}
              kind={node.source.kind}
              name={node.name}
              depth={row.depth}
              open={openIds.has(node.id)}
              active={node.id === activeTabId}
              dragging={dragging}
              dropTarget={rowDropTarget === node.id}
              {...rename}
              onPointerDown={(e) => dnd.onPointerDown(e, item)}
              onContextMenu={onContextMenu}
              onOpen={() => {
                if (dnd.ignoreClick()) return;
                actions.openTab(node.source);
                // A drawer would cover the page just opened.
                if (!persistent) actions.setSidebarOpen(false);
              }}
            />
          );
        }
        const folderRow = (
          <FolderRow
            key={`folder:${node.id}`}
            name={node.name}
            depth={row.depth}
            expanded={row.expanded}
            dragging={dragging}
            {...rename}
            dropTarget={target?.kind === "into" && target.folder === node.id}
            onToggle={() => {
              if (!dnd.ignoreClick()) {
                actions.toggleFolderExpanded(node.id);
              }
            }}
            onPointerDown={(e) => dnd.onPointerDown(e, item)}
            onContextMenu={onContextMenu}
          />
        );
        return newQuery?.folder === node.id && row.expanded
          ? [folderRow, newQueryRow(row.depth + 1)]
          : [folderRow];
      })}

      {target?.kind === "between" && (
        <div
          aria-hidden="true"
          className="bg-accent pointer-events-none absolute right-1 h-0.5 -translate-y-1/2 rounded-full"
          style={{
            top: drag?.lineTop,
            left: TREE_PAD + target.depth * TREE_INDENT,
          }}
        />
      )}

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          {menu.item.kind === "folder" ? (
            <FolderMenu id={menu.item.id} />
          ) : (
            <SourceOptions
              id={menu.item.id}
              onRename={() => actions.beginTreeRename(menu.item)}
            />
          )}
        </ContextMenu>
      )}
    </div>
  );
}

/** The row of a query being added ("Add query"), before it exists: its icon
 * and a field for its name, `depth` folders deep. Enter (or leaving the field)
 * with a name saves the query and opens it; Escape, or no name, abandons it. */
function NewQueryRow(props: {
  depth: number;
  onCommit: (name: string) => void;
  onCancel: () => void;
}): JSX.Element {
  return (
    <div
      role="treeitem"
      aria-label="New query"
      aria-level={props.depth + 1}
      className="relative flex w-full items-center py-1 pr-2"
      style={{ paddingLeft: TREE_PAD + props.depth * TREE_INDENT }}
    >
      <span className="size-4 shrink-0" aria-hidden="true" />
      <Icons.Query className="text-ink-weak size-[14px] shrink-0" />
      <TreeNameField
        label="New query name"
        name=""
        onCommit={props.onCommit}
        onCancel={props.onCancel}
      />
    </div>
  );
}
