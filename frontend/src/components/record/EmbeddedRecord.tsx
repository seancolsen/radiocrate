import {
  useMemo,
  useRef,
  type JSX,
  type MouseEvent,
  type PointerEvent,
} from "react";
import type { ColumnMetadata } from "../../query/columns";
import { cellThumbnail, laidOutCells } from "../../query/embedPreview";
import { computeFieldLayout } from "../../query/fieldLayout";
import { displayText } from "../../query/format";
import { COL_GAP } from "../../query/rowGeometry";
import { cx } from "../ui/cx";
import { useElementWidth } from "../ui/useElementWidth";
import { useMinuteClock } from "../ui/useMinuteClock";
import AttachmentThumbnail from "./AttachmentThumbnail";
import ModifiedStar from "./ModifiedStar";

// The embedded record: a preview of one row, inside the form.
//
// It's the query result row's DOM cousin — same field-layout algorithm, same
// surface treatment (gradient, hover, selected fill), same column annotations —
// with the deviations the spec calls for: the widget is bordered and rounded to a
// semicircle at each end, its text runs a size smaller, and every line is the one
// height, so a single line comes to the standard control height (see `control` in
// `app.css`) whatever its columns' sizes. Its cells are positioned rather than
// flowed, exactly as the canvas positions them, so a preview reads like the row it
// previews.
//
// Which columns it shows is decided in `query/embeddedRecord.ts`; this component
// only receives their values, and the annotations they came with.
//
// A column of attachments (one drawn as thumbnails, `cellThumbnail`) shows
// each record's thumbnail, as a result row does, but a line high whatever size
// its annotation asks for, so the widget keeps its height. One placed `left`
// or `right` leads or ends the cells rather than taking a slot at the row's
// edge (`laidOutCells`).

/** Horizontal padding inside the widget. Wider than a result row's, so text
 * clears the rounded ends rather than running into them. */
const PAD_X = 12;
/** Height of one line of cells. */
const LINE_H = 16;
/** Vertical padding inside the widget. */
const PAD_Y = 4;
/** Border width, in the height calculations below. */
const BORDER = 1;
/** The radius that makes a single-line widget a perfect semicircle at each end:
 * half its border-box height. It stays fixed as content wraps, so a taller
 * widget keeps flat sides between the same two rounded ends. */
const RADIUS = (LINE_H + PAD_Y * 2 + BORDER * 2) / 2;

/** How far into a cell `width` wide a line-high thumbnail sits, placed as
 * the column's text would be. */
function thumbnailOffset(
  align: "left" | "right" | "center",
  width: number,
): number {
  const room = Math.max(0, width - LINE_H);
  return align === "right" ? room : align === "center" ? room / 2 : 0;
}

/** A preview of one record: its cells laid out like a result row.
 *
 * `cells` is empty while the preview is still loading (or for a record being
 * created), which leaves an empty widget of the right size — the shape of the
 * list is visible before its contents arrive. */
export default function EmbeddedRecord(props: {
  cells: readonly (string | null)[];
  /** How each of `cells` is shown, by the annotations of the query it came from.
   * Absent, every column has the defaults a result column would. */
  columns?: readonly ColumnMetadata[];
  /** Whether this widget is a selected member of a multi-record field. */
  selected?: boolean;
  /** Whether the user can focus it (only multi-record members can). */
  focusable?: boolean;
  /** A record being added but not yet saved, which has no values to preview. */
  isNew?: boolean;
  /** The record's own preview text (or key) — shown as an unsaved-changes star
   * pinned to this widget's top-left corner, in place of an `aria-label`. Left
   * `undefined` to show no star: a record's own modification never shows on a
   * widget that's still `isNew` (there's nothing to compare it against yet). */
  modifiedLabel?: string;
  itemId?: string;
  onClick?: (e: MouseEvent<HTMLDivElement>) => void;
  onDblClick?: () => void;
  onFocus?: () => void;
  onContextMenu?: (e: MouseEvent<HTMLDivElement>) => void;
  /** A press that may pick the record up, to drag it to a new place. Given, the
   * widget keeps the browser's own long-press callout away. */
  onPointerDown?: (e: PointerEvent<HTMLDivElement>) => void;
}): JSX.Element {
  // The available width decides the layout, so it's measured rather than
  // assumed: the sidebar is resizable and the widget is nested arbitrarily deep.
  // Measured before the first paint, so it already has the real width.
  // `clientWidth`: the widget has a border but no padding, and the layout wants
  // whole pixels.
  const ref = useRef<HTMLDivElement>(null);
  const width = useElementWidth(ref, "client");

  const { cells, columns } = props;
  const shown = useMemo(
    () => laidOutCells({ cells, columns }),
    [cells, columns],
  );
  const layout = useMemo(
    () =>
      computeFieldLayout(
        shown.map(({ meta }) =>
          cellThumbnail(meta)
            ? { min: LINE_H, max: LINE_H }
            : { min: meta.min_width, max: meta.max_width },
        ),
        Math.max(0, width - PAD_X * 2),
        COL_GAP,
      ),
    [shown, width],
  );
  // Only a `relativeTime` cell's text changes with the time.
  const now = useMinuteClock(
    shown.some(({ meta }) => meta.formatter?.type === "relativeTime"),
  );
  const height =
    Math.max(1, layout.lineCount) * LINE_H + PAD_Y * 2 + BORDER * 2;

  return (
    <div
      ref={ref}
      className={cx(
        "rc-embedded text-ink focus:outline-accent relative min-w-0 flex-1 cursor-default text-xs outline-none select-none focus:outline-2 focus:outline-offset-0",
        props.onPointerDown && "[-webkit-touch-callout:none]",
      )}
      style={{ height: `${height}px`, borderRadius: `${RADIUS}px` }}
      data-selected={props.selected ? "true" : undefined}
      data-form-item={props.focusable ? "" : undefined}
      data-selectable={props.focusable ? "" : undefined}
      data-item-id={props.itemId}
      tabIndex={props.focusable ? 0 : undefined}
      onClick={(e) => props.onClick?.(e)}
      onDoubleClick={() => props.onDblClick?.()}
      onFocus={() => props.onFocus?.()}
      onContextMenu={(e) => props.onContextMenu?.(e)}
      onPointerDown={props.onPointerDown}
    >
      {props.modifiedLabel ? (
        <ModifiedStar label={props.modifiedLabel} />
      ) : null}
      {props.isNew && (
        <span
          className="absolute inset-0 flex items-center justify-center italic"
          style={{ lineHeight: `${LINE_H}px` }}
        >
          New
        </span>
      )}
      {shown.map(({ index, value, meta }, position) => {
        const placement = layout.placements[position];
        const thumbnail = cellThumbnail(meta);
        if (thumbnail) {
          // A NULL draws nothing, its place kept.
          if (value === null) return null;
          const left =
            PAD_X +
            placement.x +
            thumbnailOffset(meta.text_align, placement.width);
          return (
            <AttachmentThumbnail
              key={index}
              id={value}
              size={LINE_H}
              fit={thumbnail.fit}
              className="absolute"
              style={{
                left: `${left}px`,
                top: `${PAD_Y + placement.line * LINE_H}px`,
              }}
            />
          );
        }
        return (
          <span
            key={index}
            className={cx(
              "absolute truncate",
              meta.font_size === "small" && "text-[10px]",
              meta.font_color === "light" && "text-ink-weak",
            )}
            style={{
              left: `${PAD_X + placement.x}px`,
              top: `${PAD_Y + placement.line * LINE_H}px`,
              width: `${placement.width}px`,
              lineHeight: `${LINE_H}px`,
              textAlign: meta.text_align,
              // A value cut off at its start: laid out right to left, the
              // ellipsis lands on the left, and the text itself, isolated,
              // still reads left to right.
              direction: meta.truncate === "start" ? "rtl" : undefined,
            }}
          >
            {meta.truncate === "start" ? (
              <bdi>{displayText(meta, value, now)}</bdi>
            ) : (
              displayText(meta, value, now)
            )}
          </span>
        );
      })}
    </div>
  );
}
