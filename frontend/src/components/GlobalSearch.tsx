import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { chordMatchesEvent } from "../commands/chord";
import { Icons, type IconComponent } from "../icons";
import { pluralOrRaw } from "../query/entityNames";
import { filterPlaceholder } from "../query/filterStrategy";
import {
  KIND_HEADINGS,
  SEARCH_SCOPES,
  kindsIn,
  offersQuerydown,
  searchPageSize,
  searchesFor,
  type SearchHit,
  type SearchKind,
  type SearchScope,
} from "../query/globalSearch";
import {
  actionLabel,
  searchActions,
  type RecordActionId,
} from "../record/actions";
import {
  listedSearchHits,
  selectPreludeText,
  type GlobalSearchSection,
} from "../stores/app";
import { selectBinding } from "../stores/commands";
import { useApp, useAppActions, useCommands } from "../stores/react";
import FilterStrategyToggle from "./builder/FilterStrategyToggle";
import QuerydownEditor from "./builder/QuerydownEditor";
import InputActionsMenu from "./builder/InputActionsMenu";
import IconButton from "./ui/IconButton";
import Pager from "./ui/Pager";
import { cx } from "./ui/cx";
import { useBackDismiss } from "./ui/useBackDismiss";
import { useFocusTrap } from "./ui/useFocusTrap";

// The global search: a dialog at the top of the viewport for finding an artist,
// an album or a track by its name, and going straight to it. What it searches
// and how is `query/globalSearch.ts`; what's typed, what it found and which
// result is highlighted live in the app store (`globalSearch`), which runs the
// searches.
//
// Like the command palette, the caret stays in the search box: Up and Down
// move the highlight through the results, every kind's in turn, and Enter
// takes the highlighted one, running the action the global search offers on
// its record (`searchActions` in `record/actions.ts`): an album opens onto
// its tracks. A result with more than one action — a track plays or queues, an
// artist shows their albums or their tracks — slides its row aside to show
// them instead, as a swipe would, and focus moves onto them: Left and Right go
// between them, Enter takes one, and Escape (or Up, Down, or typing) slides
// the row back and returns to the search box.
//
// With one kind showing, the strategy toggle left of the box offers Querydown
// in place of basic text, as a query page's filter does: the box becomes a
// code editor, and the search compiles under the prelude (see
// `query/globalSearch.ts`). Each kind's results can be opened as a query in a
// tab of their own, finding the same records.

/** The icon each kind of result wears. */
const KIND_ICONS: Record<SearchKind, IconComponent> = {
  artist: Icons.Artist,
  album: Icons.Album,
  track: Icons.Track,
};

/** How far a result's row slides aside for each of its actions. */
const ACTION_WIDTH = 112;

/** The scope toggles under the search box: "All", "Artist", "Album",
 * "Track", one of them on, as a radio group, each kind wearing its results'
 * icon. Arrow keys move between them, as in any radio group. A click leaves
 * the caret where it was, in the search box. */
export function SearchScopeToggles(props: {
  scope: SearchScope;
  onChange: (scope: SearchScope) => void;
}): JSX.Element {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (e: ReactKeyboardEvent, index: number) => {
    const step =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? 1
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? -1
          : 0;
    if (step === 0) return;
    e.preventDefault();
    e.stopPropagation();
    const n = SEARCH_SCOPES.length;
    const next = (index + step + n) % n;
    props.onChange(SEARCH_SCOPES[next].scope);
    refs.current[next]?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label="Show"
      className="border-edge flex w-fit rounded-md border p-0.5"
    >
      {SEARCH_SCOPES.map(({ scope, label }, i) => {
        const on = scope === props.scope;
        const Icon = scope === "all" ? null : KIND_ICONS[scope];
        return (
          <button
            key={scope}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            className={cx(
              "flex items-center gap-1.5 rounded px-2.5 py-0.5 text-sm",
              {
                "bg-split-active text-ink": on,
                "text-ink-weak hover:text-ink": !on,
              },
            )}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => props.onChange(scope)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            {Icon && <Icon aria-hidden="true" className="size-4 shrink-0" />}
            {label}
          </button>
        );
      })}
    </div>
  );
}

/** One result: its kind's icon, its name, and a line more about it. The
 * highlighted one is filled, and shows at its end what taking it does: its
 * action's icon, or, with several, that the row slides aside to show them.
 *
 * A result with several actions has them underneath its row, which `revealed`
 * slides the row aside to show. They're out of reach (`inert`) while it's
 * covering them. */
export function SearchResultRow(props: {
  id?: string;
  hit: SearchHit;
  highlighted: boolean;
  revealed?: boolean;
  onChoose: () => void;
  onHover?: () => void;
  onAction?: (action: RecordActionId) => void;
}): JSX.Element {
  const { hit } = props;
  const Icon = KIND_ICONS[hit.kind];
  const actions = searchActions(hit.kind);
  const ways = actions.length > 1 ? actions : [];
  const Hint =
    actions.length === 1
      ? Icons[actions[0].icon]
      : ways.length > 0
        ? Icons.PagePrevious
        : null;
  const revealWidth = ways.length * ACTION_WIDTH;
  const revealed = props.revealed === true && ways.length > 0;
  const waysRef = useRef<HTMLDivElement>(null);

  // As they're revealed, the actions take focus, so the keyboard can reach
  // them. (Not a row that's revealed from the start, which nothing did.)
  const wasRevealed = useRef(revealed);
  useLayoutEffect(() => {
    if (revealed && !wasRevealed.current) {
      waysRef.current?.querySelector("button")?.focus();
    }
    wasRevealed.current = revealed;
  }, [revealed]);

  const onWaysKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    e.stopPropagation();
    const buttons = [
      ...(waysRef.current?.querySelectorAll("button") ?? []),
    ] as HTMLButtonElement[];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === "ArrowRight" ? at + 1 : at - 1;
    buttons[Math.max(0, Math.min(buttons.length - 1, next))]?.focus();
  };

  return (
    <div
      id={props.id}
      role="option"
      aria-selected={props.highlighted}
      aria-expanded={ways.length > 0 ? revealed : undefined}
      className="relative overflow-hidden rounded"
    >
      {ways.length > 0 && (
        <div
          ref={waysRef}
          inert={!revealed}
          className="absolute inset-y-0 right-0 flex"
          style={{ width: revealWidth }}
          onKeyDown={onWaysKeyDown}
        >
          {ways.map((action) => {
            const WayIcon = Icons[action.icon];
            return (
              <button
                key={action.id}
                type="button"
                className={cx(
                  "bg-split-active border-panel flex flex-1 items-center justify-center gap-1.5 border-l text-sm hover:brightness-110 focus-visible:outline-2 focus-visible:-outline-offset-2",
                  action.danger ? "text-danger" : "text-ink",
                )}
                onClick={() => props.onAction?.(action.id)}
              >
                <WayIcon aria-hidden="true" className="size-4 shrink-0" />
                {actionLabel(action, hit.kind, false)}
              </button>
            );
          })}
        </div>
      )}
      <div
        className="bg-panel relative flex h-11 cursor-pointer items-center gap-2.5 rounded px-2.5 transition-[margin] duration-200 ease-out motion-reduce:transition-none"
        // Its far edge slides back over the actions, rather than the whole row
        // moving, so the record's name stays in view while they show.
        style={{ marginRight: revealed ? revealWidth : 0 }}
        // The caret stays in the search box.
        onMouseDown={(e) => e.preventDefault()}
        // Pointer *movement* moves the highlight, so a pointer resting over a
        // row can't fight the arrow keys.
        onMouseMove={() => props.onHover?.()}
        onClick={() => props.onChoose()}
      >
        {/* The fill under the content, on the slid row's own surface. */}
        <div
          aria-hidden="true"
          className={cx("absolute inset-0 rounded", {
            "bg-hover": props.highlighted,
          })}
        />
        <Icon className="text-ink-weak relative size-5 shrink-0" />
        <div className="relative min-w-0 flex-1">
          <div className="text-ink truncate text-sm">{hit.name}</div>
          {hit.detail !== "" && (
            <div className="text-ink-weak truncate text-xs">{hit.detail}</div>
          )}
        </div>
        {props.highlighted && !revealed && Hint && (
          <Hint
            aria-hidden="true"
            className="text-ink-weak relative size-4 shrink-0"
          />
        )}
      </div>
    </div>
  );
}

/** One kind's results within the list: under a heading with its pager, with
 * all three kinds showing; on their own, with the pager below them. */
function ResultSection(props: {
  kind: SearchKind;
  section: GlobalSearchSection;
  scope: SearchScope;
  /** The index, among every result listed, of this section's first. */
  offset: number;
  highlight: number;
  revealed: string | null;
  idPrefix: string;
}): JSX.Element | null {
  const { kind, section, scope } = props;
  const actions = useAppActions();
  const all = scope === "all";
  const pager = (
    <Pager
      page={section.page}
      pageSize={searchPageSize(scope)}
      total={section.total}
      onPage={(page) => actions.setGlobalSearchPage(kind, page)}
    />
  );
  // The same search, as a query of its own: every result, on one page.
  const openInTab = section.hits.length > 0 && (
    <IconButton
      icon={Icons.OpenInTab}
      label={`Open ${pluralOrRaw(kind)} in new tab`}
      size="sm"
      onClick={() => actions.openGlobalSearchInTab(kind)}
    />
  );
  // With every kind showing, one with nothing to show steps aside.
  if (all && section.hits.length === 0 && section.error === null) return null;
  return (
    <div role="group" aria-label={KIND_HEADINGS[kind]} className="pb-1">
      {all && (
        <div className="flex h-7 items-center gap-2 px-2.5">
          <h3 className="text-ink-weak min-w-0 flex-1 truncate text-xs font-semibold">
            {KIND_HEADINGS[kind]}
          </h3>
          {pager}
          {openInTab}
        </div>
      )}
      {section.error !== null && (
        <p className="text-danger px-2.5 py-1 text-xs">{section.error}</p>
      )}
      {section.hits.map((hit, i) => {
        const index = props.offset + i;
        return (
          <SearchResultRow
            key={hit.id}
            id={`${props.idPrefix}-${index}`}
            hit={hit}
            highlighted={index === props.highlight}
            revealed={props.revealed === hit.id}
            onHover={() => actions.setGlobalSearchHighlight(index)}
            onChoose={() => actions.chooseGlobalSearchHit(hit)}
            onAction={(action) => actions.chooseGlobalSearchHit(hit, action)}
          />
        );
      })}
      {!all && (
        <div className="flex items-center justify-end gap-1 px-1 pt-1">
          {pager}
          {openInTab}
        </div>
      )}
    </div>
  );
}

/** The dialog itself, mounted on each open so the search box takes the caret
 * each time. */
function GlobalSearchDialog(): JSX.Element {
  const actions = useAppActions();
  const search = useApp((s) => s.globalSearch);
  const scope = useApp((s) => s.globalSearchScope);
  const prelude = useApp((s) => selectPreludeText(s));
  const openChord = useCommands((s) => selectBinding(s, "search.open"));
  const hits = useMemo(() => listedSearchHits(search, scope), [search, scope]);
  const idPrefix = useId();
  /** The search box: the `<input>`, or with Querydown, the code editor's
   * editable element. */
  const inputRef = useRef<HTMLElement | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);
  // Android's back swipe closes it, as it would leave a page.
  useBackDismiss(actions.closeGlobalSearch);

  const text = search?.text ?? "";
  const strategy = search?.strategy ?? "basic_text";
  const querydown = strategy === "querydown";

  // The box takes the caret as the dialog opens, and again as it turns into
  // the other kind of box.
  useLayoutEffect(() => inputRef.current?.focus(), [querydown]);

  const revealed = search?.revealed ?? null;
  const highlight =
    hits.length === 0 ? -1 : Math.min(search?.highlight ?? 0, hits.length - 1);

  // The highlighted result stays in view as the arrow keys move it.
  useEffect(() => {
    if (highlight < 0) return;
    document
      .getElementById(`${idPrefix}-${highlight}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [highlight, hits, idPrefix]);

  /** Slides a revealed result's row back, and the caret back into the box. */
  const conceal = () => {
    actions.revealGlobalSearchHit(null);
    inputRef.current?.focus();
  };

  const clear = () => {
    actions.setGlobalSearchText("");
    inputRef.current?.focus();
  };

  /** The dialog's keys, from wherever in it they're pressed (`inBox`: in the
   * search box). A key it acts on has its default prevented. */
  const onKey = (e: KeyboardEvent, inBox: boolean) => {
    // The open shortcut closes it again.
    if (openChord && chordMatchesEvent(openChord, e)) {
      e.preventDefault();
      actions.closeGlobalSearch();
      return;
    }
    switch (e.key) {
      case "Escape":
        e.preventDefault();
        if (revealed !== null) conceal();
        else actions.closeGlobalSearch();
        return;
      case "ArrowDown":
      case "ArrowUp":
        e.preventDefault();
        if (!inBox) inputRef.current?.focus();
        actions.moveGlobalSearchHighlight(e.key === "ArrowDown" ? 1 : -1);
        return;
      case "Enter": {
        // A focused button (an action, a scope) takes its own Enter.
        if (!inBox) return;
        e.preventDefault();
        const hit = hits[highlight];
        if (hit) actions.chooseGlobalSearchHit(hit);
        return;
      }
    }
    // Typing goes into the box, from wherever focus has got to.
    if (!inBox && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (revealed !== null) actions.revealGlobalSearchHit(null);
      inputRef.current?.focus();
    }
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // Already taken: by the code editor (its completions, or `onKey` through
    // the editor's own handler), or by a control of its own.
    if (e.defaultPrevented) return;
    // A menu raised in the dialog (the strategy toggle's) keeps its keys.
    if (e.target instanceof Element && e.target.closest('[role="menu"]')) {
      return;
    }
    onKey(e.nativeEvent, e.target === inputRef.current);
  };

  const kinds = kindsIn(scope);
  const sections = search?.sections;
  const searched = searchesFor(text);
  const settled =
    sections !== undefined &&
    kinds.every((k) => {
      const status = sections[k].status;
      return status === "ready" || status === "error";
    });
  const loading =
    searched &&
    sections !== undefined &&
    kinds.some((k) => sections[k].status === "loading");
  const nothing =
    searched &&
    settled &&
    hits.length === 0 &&
    kinds.every((k) => sections[k].error === null);

  let offset = 0;
  return (
    <div
      className="fixed inset-0 z-[110] flex items-start justify-center px-4 pt-4 sm:pt-12"
      onKeyDown={onKeyDown}
    >
      <div
        className="absolute inset-0 bg-black/40"
        aria-hidden="true"
        onClick={() => actions.closeGlobalSearch()}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Search"
        tabIndex={-1}
        data-testid="global-search"
        className="bg-panel border-edge relative z-10 flex max-h-[calc(100dvh-2rem)] w-[560px] max-w-full flex-col rounded-lg border p-2 shadow-2xl outline-none sm:max-h-[calc(100dvh-6rem)]"
      >
        <div className="flex items-center gap-1">
          {offersQuerydown(scope) && (
            <FilterStrategyToggle
              strategy={strategy}
              onChange={actions.setGlobalSearchStrategy}
            />
          )}
          <div className="relative min-w-0 flex-1">
            {querydown ? (
              <QuerydownEditor
                ref={(el) => {
                  inputRef.current = el;
                }}
                singleLine
                value={text}
                onChange={actions.setGlobalSearchText}
                context={{
                  grammar: "conditions",
                  baseTable: scope,
                  definitions: prelude,
                }}
                label={`Search ${pluralOrRaw(scope)} with Querydown`}
                placeholder={filterPlaceholder("querydown")}
                trailingSpace="wide"
                onKeyDown={(e) => onKey(e, true)}
              />
            ) : (
              <>
                <Icons.Search
                  aria-hidden="true"
                  className="text-ink-weak pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2"
                />
                <input
                  ref={(el) => {
                    inputRef.current = el;
                  }}
                  type="text"
                  role="combobox"
                  aria-label="Search artists, albums and tracks"
                  aria-expanded={hits.length > 0}
                  aria-controls={`${idPrefix}-list`}
                  aria-activedescendant={
                    highlight >= 0 ? `${idPrefix}-${highlight}` : undefined
                  }
                  aria-autocomplete="list"
                  autoComplete="off"
                  spellCheck={false}
                  enterKeyHint="search"
                  placeholder="Artist, album or track"
                  className="control bg-panel border-edge text-ink placeholder:text-ink-weak focus:border-accent w-full rounded-md pr-12 pl-8 outline-none"
                  value={text}
                  onChange={(e) =>
                    actions.setGlobalSearchText(e.currentTarget.value)
                  }
                />
              </>
            )}
            <div className="absolute inset-y-0 right-1 flex items-center gap-0.5">
              {loading && (
                // Faded in only once a search has taken a moment, so a quick
                // one doesn't flash it.
                <Icons.Spinner
                  aria-hidden="true"
                  className="text-ink-weak size-4 transition-opacity delay-300 duration-150 starting:opacity-0"
                />
              )}
              {text !== "" && (
                <IconButton
                  icon={Icons.Clear}
                  label="Clear search"
                  size="sm"
                  tabIndex={-1}
                  onClick={clear}
                />
              )}
              {querydown && <InputActionsMenu inline />}
            </div>
          </div>
          <IconButton
            icon={Icons.Close}
            label="Close search"
            onClick={() => actions.closeGlobalSearch()}
          />
        </div>
        <div className="mt-2 flex justify-center">
          <SearchScopeToggles
            scope={scope}
            onChange={actions.setGlobalSearchScope}
          />
        </div>
        <div
          id={`${idPrefix}-list`}
          role="listbox"
          aria-label="Results"
          aria-busy={loading}
          className="mt-2 min-h-0 overflow-x-hidden overflow-y-auto"
        >
          {sections !== undefined &&
            searched &&
            kinds.map((kind) => {
              const section = sections[kind];
              const start = offset;
              offset += section.hits.length;
              return (
                <ResultSection
                  key={kind}
                  kind={kind}
                  section={section}
                  scope={scope}
                  offset={start}
                  highlight={highlight}
                  revealed={revealed}
                  idPrefix={idPrefix}
                />
              );
            })}
        </div>
        {!searched && (
          <p className="text-ink-weak px-2.5 py-3 text-sm">
            {querydown
              ? `Find ${pluralOrRaw(scope)} by Querydown conditions.`
              : "Find an artist, album or track by its name."}
          </p>
        )}
        {nothing && (
          <p className="text-ink-weak px-2.5 py-3 text-sm">No matches</p>
        )}
      </div>
    </div>
  );
}

/** Mounts the global search while it's open. */
export default function GlobalSearch(): JSX.Element | null {
  const open = useApp((s) => s.globalSearch !== null);
  if (!open) return null;
  return createPortal(<GlobalSearchDialog />, document.body);
}
