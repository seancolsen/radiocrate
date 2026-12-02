import { useEffect, useLayoutEffect, useRef, useState, type JSX } from "react";
import { Modal } from "./ui/Modal";
import IconButton from "./ui/IconButton";
import LoadingRegion from "./ui/LoadingRegion";
import CustomInput from "./builder/CustomInput";
import FilterStrategyToggle from "./builder/FilterStrategyToggle";
import { Icons } from "../icons";
import { chordMatchesEvent, chordOf, chordToAria } from "../commands/chord";
import { Kbd } from "./ui/Kbd";
import { CanvasGrid } from "../grid/canvasGrid";
import { thumbnailLoader } from "../grid/thumbnails";
import type { EmbedPreview } from "../query/embedPreview";
import { differsFromDefault, recordPickerQuery } from "../query/embeddedRecord";
import { nounFor } from "../query/entityNames";
import { underDefinitions, type RecordQuery } from "../query/recordForm";
import type { ColumnMetadata } from "../query/columns";
import type { RecordResult, RecordRows } from "../query/recordData";
import { buildResultFromStringRows } from "../query/result";
import {
  convertFilterText,
  filterPlaceholder,
  filterQuerydown,
  type FilterStrategy,
} from "../query/filterStrategy";

// The modal record picker: a small query page in a dialog, letting the user
// search a table and hand one record's key value — plus the preview cells
// already loaded for it — back to whoever opened it.
//
// The search box takes basic text: words, each searched for in the table's
// text (see `query/filterStrategy.ts`). The toggle on its left switches it to
// Querydown filtering code, exactly as the toolbar's filter section takes, for
// as long as the picker is open: each picker starts out on basic text. The sort and display sections behind the two icon
// buttons take the same code and open pre-filled with whatever the caller
// hands in as `initialSort` / `initialDisplay` — in the record editor, that's
// what the user last settled on for the table, or until they have, what the
// points-based generator picked for it (see `query/embeddedRecord.ts`), so the
// results read as the embedded records they are about to become. What the user
// changes them to is handed back as they type (`onSortChange` /
// `onDisplayChange`), for the caller to keep. While either differs from its
// default (`defaultSort` / `defaultDisplay`), its input's ⋮ menu offers
// "Restore default", which puts the default back and tells the caller so with
// `null`, for it to drop what it kept.
//
// What it does *not* do is behave like the query page's search: the query runs
// as the user types rather than on a keystroke, the search box holds one line,
// and Up/Down/Enter drive the result list without the caret ever leaving the
// box — because picking a record is one continuous act of typing, not a query
// you compose and then run.
//
// The chosen record is handed back whole (key *and* preview cells), so
// whatever replaces this modal renders without another request.

/** How long typing settles before the query runs. Long enough that a word
 * typed at speed is one query rather than five, short enough to feel live. */
const DEBOUNCE_MS = 180;

/** "New record", from the search box. */
const NEW_RECORD_CHORD = chordOf("mod+Enter");

/** What the picker is told by whoever opens it. */
interface RecordPickerProps {
  /** The table being picked from: names the dialog and the search box. */
  table: string;
  /** The column identifying a record there. It is column 0 of every result
   * row, and its value is what `onPick` hands back. */
  keyColumn: string;
  /** Querydown the sort / display builders open pre-filled with. */
  initialSort: string;
  initialDisplay: string;
  /** What "Restore default" puts back in the sort / display builders: what
   * they'd open with had the user written none. Absent, it isn't offered. */
  defaultSort?: string;
  defaultDisplay?: string;
  /** The user changed the sorting or the display: the record editor keeps it
   * for the table, for the next picker opened on it. `null` is "Restore
   * default": the caller keeps nothing of its own any more. */
  onSortChange?: (text: string | null) => void;
  onDisplayChange?: (text: string | null) => void;
  /** Runs one picker query. The picker builds the query (it knows its own
   * column order); the caller decides how it reaches a database. */
  runQuery: (query: RecordQuery) => Promise<RecordResult>;
  /** The definitions the picker's queries compile under — the prelude, whose
   * computed columns and text search the user's filter, sorting and display
   * can use, and which its editors complete from. */
  definitions?: string;
  /** The user chose a record: its key value, and the preview cells already
   * loaded for it and how they're shown — so whatever replaces this modal renders
   * without a further request. */
  onPick: (
    keyValue: string,
    cells: readonly (string | null)[],
    columns?: readonly ColumnMetadata[],
  ) => void;
  /** Dismissed without picking (the X, the scrim, Escape). */
  onCancel: () => void;
  /** Offered as "New record" when the search finds nothing worth linking to,
   * carrying whatever was typed. Omit in a context that can only pick an
   * existing record — the button is then not rendered. */
  onCreate?: (seed: string | undefined) => void;
}

/** One result's preview: everything after the key column, or the key itself when
 * the display section yields nothing to show. */
function preview(
  row: readonly (string | null)[],
  columns: readonly ColumnMetadata[],
): EmbedPreview {
  const cells = row.slice(1);
  const shown = columns.slice(1);
  return cells.some(
    (cell, i) => !shown[i]?.hide && cell !== null && cell !== "",
  )
    ? { cells, columns: shown }
    : { cells: [row[0]] };
}

const NO_COLUMNS: readonly ColumnMetadata[] = [];

/** A modal letting the user search `table` and pick one record from it. */
export default function RecordPicker(props: RecordPickerProps): JSX.Element {
  // The sort and display builders start from the caller's code and are the
  // user's from then on, so the props are read once.
  const [filter, setFilter] = useState("");
  const [strategy, setStrategy] = useState<FilterStrategy>("basic_text");
  const [sort, setSort] = useState(props.initialSort);
  const [display, setDisplay] = useState(props.initialDisplay);
  /** Which of the two builders is open below the search box, if either. */
  const [section, setSection] = useState<"sort" | "display" | null>(null);

  const [results, setResults] = useState<RecordRows>([]);
  const [columns, setColumns] = useState(NO_COLUMNS);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** The highlighted result — what Enter picks, and what Up/Down move. */
  const [index, setIndex] = useState(0);

  /** Choose a record: its preview is already loaded, so whatever replaces this
   * modal appears the moment the modal does not. */
  const choose = (row: readonly (string | null)[]) => {
    const key = row[0];
    if (key == null) return;
    const picked = preview(row, columns);
    props.onPick(key, picked.cells, picked.columns);
  };

  // The latest props and results, for what runs outside a render: the search
  // after its timer and its `await`, and the grid's click callbacks. Synced
  // from an effect, never written during render.
  const latest = useRef({ props, results, choose });
  useEffect(() => {
    latest.current = { props, results, choose };
  });

  // Only the newest search may write its results: typing outruns the network,
  // and an earlier query answering late must not replace a later one's answer.
  const token = useRef(0);

  // The search runs on every change to any of the three sections, settling
  // first. The modal's own first search doesn't wait: there's nothing to settle
  // yet, and the list should be there by the time the user looks at it.
  const settled = useRef(false);
  useEffect(() => {
    const search = async () => {
      const mine = ++token.current;
      setLoading(true);
      try {
        const { table, keyColumn, runQuery, definitions } =
          latest.current.props;
        const result = await runQuery(
          underDefinitions(
            recordPickerQuery(
              table,
              [keyColumn],
              filterQuerydown(filter, strategy),
              sort,
              display,
            ),
            definitions ?? "",
          ),
        );
        if (token.current !== mine) return;
        setResults(result.rows);
        setColumns(result.columns);
        setError(null);
        setIndex(0);
      } catch (err) {
        if (token.current !== mine) return;
        setResults([]);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (token.current === mine) setLoading(false);
      }
    };
    const timer = setTimeout(
      () => {
        settled.current = true;
        void search();
      },
      settled.current ? DEBOUNCE_MS : 0,
    );
    return () => clearTimeout(timer);
  }, [filter, strategy, sort, display]);

  /** Nothing here to link to: scaffold a new record instead, carrying whatever
   * was searched for into its first text field. */
  const enterNewRecord = () => {
    const seed = filter.trim();
    props.onCreate?.(seed === "" ? undefined : seed);
  };

  /** The keys the search box gives up to the list below it, without giving up
   * the caret: Up/Down move the highlight, Enter takes it. Mod+Enter is "New
   * record" (the button wears the chord), and so is Enter when there's
   * nothing to take. */
  const onKeyDown = (e: KeyboardEvent) => {
    const count = results.length;
    if (props.onCreate && chordMatchesEvent(NEW_RECORD_CHORD, e)) {
      e.preventDefault();
      e.stopPropagation();
      enterNewRecord();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      if (count === 0) return;
      const delta = e.key === "ArrowDown" ? 1 : -1;
      setIndex((i) => Math.min(count - 1, Math.max(0, i + delta)));
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      const row = results[index];
      if (row) choose(row);
      // Only once the search has answered: "nothing" while it's still
      // running is the old answer's.
      else if (!loading && error === null && props.onCreate) enterNewRecord();
    }
  };

  const searchRef = useRef<HTMLElement>(null);
  // The caret starts in the search box: the modal exists to be typed into. It's
  // focused on mount rather than through `autofocus`, which a portal's
  // after-the-fact insertion doesn't honor. A layout effect, so focus has moved
  // before the context menu this is often opened from restores its own.
  useLayoutEffect(() => searchRef.current?.focus(), []);

  // The results, painted to a canvas — the query page's own grid engine (see
  // `canvasGrid.ts`), reused wholesale: same row metrics, same scroll/paint
  // machinery. Only the interaction differs from a result row's: a click
  // *picks* a record immediately rather than selecting it, there's no
  // double-click or context menu, and the highlighted row is driven by the
  // search box's Up/Down (`index`) rather than a click-built selection — pushed
  // in the same way a result row's selection is, so it paints with the grid's
  // own selected-row treatment.
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gridRef = useRef<CanvasGrid | undefined>(undefined);

  // Created once, with the observers that keep it sized and themed. The
  // pushes below are layout effects declared after this one, so the grid
  // exists by the time they run.
  useLayoutEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const grid = new CanvasGrid(el);
    // A column of attachments draws thumbnails, from the loader the query
    // page's grids share.
    grid.setThumbnailLoader(thumbnailLoader());
    gridRef.current = grid;
    const pickAt = (i: number) => {
      const row = latest.current.results[i];
      if (row) latest.current.choose(row);
    };
    grid.setInteraction({
      onRowClick: pickAt,
      onRowDoubleClick: pickAt,
      // No context menu here — a right-click over the results does nothing.
      onRowContextMenu: () => {},
    });

    const host = el.parentElement ?? el;
    const ro = new ResizeObserver(() => grid.resize());
    ro.observe(host);

    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onTheme = () => grid.refreshTheme();
    mq.addEventListener("change", onTheme);
    const mo = new MutationObserver(onTheme);
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    return () => {
      ro.disconnect();
      mq.removeEventListener("change", onTheme);
      mo.disconnect();
      grid.destroy();
      gridRef.current = undefined;
    };
  }, []);

  // Column 0 is the key column `choose` addresses the picked row by — the
  // query page shows this exact result column-hidden too, in spirit if not in
  // mechanism (see `buildResultFromStringRows`).
  useLayoutEffect(() => {
    gridRef.current?.setResult(
      buildResultFromStringRows(results, [0], columns),
    );
  }, [results, columns]);
  useLayoutEffect(() => {
    gridRef.current?.setSelection(new Set([index]));
    gridRef.current?.revealRow(index);
  }, [index]);

  const changeSort = (text: string) => {
    setSort(text);
    props.onSortChange?.(text);
  };
  const changeDisplay = (text: string) => {
    setDisplay(text);
    props.onDisplayChange?.(text);
  };
  const { defaultSort, defaultDisplay } = props;
  /** "Restore default" for the sort, while it differs from its default. */
  const restoreSort =
    defaultSort !== undefined && differsFromDefault(sort, defaultSort)
      ? () => {
          setSort(defaultSort);
          props.onSortChange?.(null);
        }
      : undefined;
  /** "Restore default" for the display, likewise. */
  const restoreDisplay =
    defaultDisplay !== undefined && differsFromDefault(display, defaultDisplay)
      ? () => {
          setDisplay(defaultDisplay);
          props.onDisplayChange?.(null);
        }
      : undefined;

  const changeStrategy = (next: FilterStrategy) => {
    setFilter((text) => convertFilterText(text, strategy, next));
    setStrategy(next);
    searchRef.current?.focus();
  };

  const toggleSection = (which: "sort" | "display") =>
    setSection((open) => (open === which ? null : which));

  return (
    <Modal
      title={`Pick ${nounFor(props.table, 1) ?? props.table}`}
      closeLabel="Close record picker"
      onClose={props.onCancel}
      width="560px"
      footer={
        <>
          <span className="text-ink-weak mr-auto min-w-0 flex-1 truncate text-xs">
            {results.length > 0 && (
              <>
                {results.length.toLocaleString("en-US")}{" "}
                {results.length === 1 ? "result" : "results"}
              </>
            )}
          </span>
          {props.onCreate && (
            <button
              type="button"
              aria-keyshortcuts={chordToAria(NEW_RECORD_CHORD)}
              className="control text-ink hover:bg-hover border-edge flex items-center gap-2 rounded-md"
              onClick={enterNewRecord}
            >
              New record
              <Kbd chord={NEW_RECORD_CHORD} className="text-ink-weak" />
            </button>
          )}
        </>
      }
    >
      <div className="flex items-center gap-1">
        <FilterStrategyToggle strategy={strategy} onChange={changeStrategy} />
        <div className="min-w-0 flex-1">
          <CustomInput
            singleLine
            ref={searchRef}
            value={filter}
            context={{
              grammar: "conditions",
              baseTable: props.table,
              definitions: props.definitions,
            }}
            hint={filterPlaceholder(strategy)}
            plain={strategy === "basic_text"}
            onInput={setFilter}
            onClear={() => setFilter("")}
            onKeyDown={onKeyDown}
          />
        </div>
        <IconButton
          icon={Icons.Sort}
          label="Sort"
          active={section === "sort"}
          onClick={() => toggleSection("sort")}
        />
        <IconButton
          icon={Icons.Display}
          label="Display"
          active={section === "display"}
          onClick={() => toggleSection("display")}
        />
      </div>

      {/* The sort and display builders, the toolbar's in miniature: the same
          Querydown input, over the code the generator chose for this table. */}
      {section === "sort" && (
        <div className="mt-2">
          <CustomInput
            value={sort}
            context={{
              grammar: "sorting",
              baseTable: props.table,
              definitions: props.definitions,
            }}
            hint="Sort"
            onInput={changeSort}
            onClear={() => changeSort("")}
            onRestoreDefault={restoreSort}
          />
        </div>
      )}
      {section === "display" && (
        <div className="mt-2">
          <CustomInput
            value={display}
            context={{
              grammar: "display",
              baseTable: props.table,
              definitions: props.definitions,
            }}
            hint="Display"
            onInput={changeDisplay}
            onClear={() => changeDisplay("")}
            onRestoreDefault={restoreDisplay}
          />
        </div>
      )}

      <LoadingRegion loading={loading} className="mt-3">
        <div className="relative h-[min(300px,40vh)] min-h-[80px]">
          <canvas
            ref={canvasRef}
            data-testid="picker-results"
            className="block h-full w-full"
          />
          {/* The canvas already paints "No results" over a genuinely empty
              result; a query error gets its own message, since the grid has no
              notion of one. */}
          {error && (
            <p className="text-danger pointer-events-none absolute inset-x-0 top-0 px-1 py-2 text-xs">
              {error}
            </p>
          )}
        </div>
      </LoadingRegion>
    </Modal>
  );
}
