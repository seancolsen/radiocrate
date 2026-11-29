// Per-column value formatters.
//
// A column's metadata may carry a `formatter` blob selecting a typed transform
// that reshapes each cell's display text. Cell values arrive as plain strings
// (stringified Arrow values), so every formatter parses the string it is given
// and returns `null` when it can't — the caller then falls back to the raw value.
//
// A timestamp arrives as its stored text, UTC civil time; the `timestamp` and
// `relativeTime` formatters show it in the viewer's local time, and so does a
// timestamp column with no formatter (`LOCAL_TIMESTAMP`). See
// specs/2026-11-utc-timestamps/decision.md.
//
// DEVIATION FROM RUST: the reference uses the `jiff` crate for `Timestamp` /
// `RelativeTime`. Per the plan (§3.3) we add no date library and use the built-in
// `Date` plus hand-rolled elapsed math. Consequences:
//   - `Timestamp` supports a reduced `strftime` (the specifiers RadioCrate's
//     queries actually use: %Y %m %d %H %M %S %y %j %% and lowercase am/pm-free),
//     not jiff's full grammar.
//   - `RelativeTime` months/years use average lengths (30.44 / 365.25 days)
//     rather than jiff's calendar-aware spans, so long spans can differ by a day
//     near month boundaries. `whole_app.png` only needs number/duration fidelity.

import type { AnnotationValue } from "querydown-js";
import type { ColumnMetadata, Suffix } from "./columns";
import { localFields, localMs, utcMs, type Civil } from "./timestamps";

/** A unit available to the `relativeTime` formatter. */
export type RelativeUnit =
  "minutes" | "hours" | "days" | "weeks" | "months" | "years";

/** The user-facing `decimalPlaces` spec: a plain number, or a one/two-element
 * list of `[min]` / `[min, max]` fraction digits. */
export type DecimalPlaces = number | number[];

/** A typed value formatter, parsed from a column's `formatter` metadata blob.
 * The `type` discriminant selects the variant; each carries its own config. */
export type Formatter =
  | { type: "number"; decimalPlaces: DecimalPlaces }
  | { type: "timestamp"; format: string }
  | { type: "duration" }
  | { type: "relativeTime"; units: RelativeUnit[] }
  | { type: "none" }
  | ThumbnailFormatter;

/** How a thumbnail fits its box: `contain` shows the whole picture, centred;
 * `cover` fills the box and crops what overflows. */
export type ThumbnailFit = "contain" | "cover";

/** Where a thumbnail's box goes: in a slot at the row's left or right edge,
 * spanning the row's height, or `inline`, as a cell among the others. */
export type ThumbnailPlace = "left" | "right" | "inline";

/** The `thumbnail` formatter: a column of attachment ids drawn as their
 * thumbnails (`specs/2026-11-attachment-fields` §11.3). `size` is the side of
 * the box, in CSS px. */
export interface ThumbnailFormatter {
  type: "thumbnail";
  size: number;
  fit: ThumbnailFit;
  place: ThumbnailPlace;
}

/** The side of a thumbnail's box when the annotation gives none, or one out of
 * range. */
export const DEFAULT_THUMBNAIL_SIZE = 40;
/** The smallest and largest sides a thumbnail's box may be given. */
export const MIN_THUMBNAIL_SIZE = 16;
export const MAX_THUMBNAIL_SIZE = 512;

/** What a column whose values come from attachment fields shows when its
 * annotation names no formatter: thumbnails, with every default. */
export const DEFAULT_THUMBNAIL: ThumbnailFormatter = {
  type: "thumbnail",
  size: DEFAULT_THUMBNAIL_SIZE,
  fit: "contain",
  place: "left",
};

/** The column's thumbnail formatter, when its cells are drawn as thumbnails:
 * a scalar column whose formatter is `thumbnail`. A list stays text until
 * lists of thumbnails are drawn. */
export function thumbnailFormatterOf(column: {
  meta: { formatter: Formatter | undefined };
  isList: boolean;
}): ThumbnailFormatter | undefined {
  const f = column.meta.formatter;
  return f?.type === "thumbnail" && !column.isList ? f : undefined;
}

export const RELATIVE_UNITS: readonly RelativeUnit[] = [
  "minutes",
  "hours",
  "days",
  "weeks",
  "months",
  "years",
];

/** Parses a `formatter` metadata blob into a {@link Formatter}, or `undefined`
 * when it's malformed or of an unknown type. Mirrors serde's `tag = "type",
 * rename_all = "camelCase"`: `Number.decimalPlaces` and `RelativeTime.units`
 * default when absent; `Timestamp.format` is required. The bare string `none`
 * is the `none` formatter: the raw value, with no default formatting. A
 * `thumbnail`'s keys fall back to their defaults when absent or out of
 * range. */
export function parseFormatter(
  blob: AnnotationValue | undefined,
): Formatter | undefined {
  if (blob === "none") return { type: "none" };
  if (blob == null || typeof blob !== "object" || Array.isArray(blob)) {
    return undefined;
  }
  const o = blob as Record<string, AnnotationValue>;
  switch (o.type) {
    case "number":
      return {
        type: "number",
        decimalPlaces: parseDecimalPlaces(o.decimalPlaces),
      };
    case "duration":
      return { type: "duration" };
    case "timestamp":
      if (typeof o.format !== "string") return undefined;
      return { type: "timestamp", format: o.format };
    case "relativeTime":
      return { type: "relativeTime", units: parseUnits(o.units) };
    case "thumbnail":
      return {
        type: "thumbnail",
        size: parseThumbnailSize(o.size),
        fit: o.fit === "cover" ? "cover" : "contain",
        place: o.place === "right" || o.place === "inline" ? o.place : "left",
      };
    default:
      return undefined;
  }
}

function parseThumbnailSize(v: AnnotationValue | undefined): number {
  return typeof v === "number" &&
    v >= MIN_THUMBNAIL_SIZE &&
    v <= MAX_THUMBNAIL_SIZE
    ? v
    : DEFAULT_THUMBNAIL_SIZE;
}

function parseDecimalPlaces(v: AnnotationValue | undefined): DecimalPlaces {
  if (typeof v === "number") return v;
  if (Array.isArray(v))
    return v.filter((x): x is number => typeof x === "number");
  return [];
}

function parseUnits(v: AnnotationValue | undefined): RelativeUnit[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is RelativeUnit =>
    RELATIVE_UNITS.includes(x as RelativeUnit),
  );
}

/** Formats `value` for display, or returns `null` when it can't be parsed (the
 * caller then renders the raw value unchanged). `nowMs` is the moment a
 * `relativeTime` cell counts back from. */
export function formatValue(
  f: Formatter,
  value: string,
  nowMs: number = Date.now(),
): string | null {
  switch (f.type) {
    case "number": {
      const [min, max] = resolveDecimals(f.decimalPlaces);
      return formatNumber(value, min, max);
    }
    case "duration":
      return formatDuration(value);
    case "timestamp":
      return formatTimestamp(value, f.format);
    case "relativeTime":
      return formatRelative(value, f.units, nowMs);
    // Neither reshapes the text: `none` shows the raw value, and a thumbnail's
    // text, wherever it's shown as text, is the attachment's id.
    case "none":
    case "thumbnail":
      return value;
  }
}

/** How a stored timestamp shows when its column names no formatter: in the
 * viewer's local time, spelled as it's stored. */
export const LOCAL_TIMESTAMP: Formatter = {
  type: "timestamp",
  format: "%Y-%m-%d %H:%M:%S",
};

/** Applies the column's formatter and prefix/suffix to one raw cell value. A
 * null value has nothing to dress, so it reads as nothing at all. `fallback`
 * is the formatter for a column that names none — {@link LOCAL_TIMESTAMP} for
 * a timestamp column — which `formatter:none` turns down. */
export function displayText(
  meta: ColumnMetadata,
  value: string | null,
  nowMs?: number,
  fallback?: Formatter,
): string {
  if (value === null) return "";
  const formatter = meta.formatter ?? fallback;
  const formatted = formatter
    ? (formatValue(formatter, value, nowMs) ?? value)
    : value;
  return `${meta.prefix}${formatted}${suffixFor(meta.suffix, formatted)}`;
}

/** The text to follow `formatted`, a value as it reads on screen. Of a singular
 * and a plural, the singular is for a value that reads as exactly one: `1.00`
 * and `0` both take the plural, as they do in English, and so does text that
 * isn't a number at all. */
function suffixFor(suffix: Suffix, formatted: string): string {
  if (typeof suffix === "string") return suffix;
  const [singular, plural] = suffix;
  return /^[+-]?1$/.test(formatted.trim()) ? singular : plural;
}

/** Resolves a {@link DecimalPlaces} spec into a `[min, max]` pair, swapping if
 * min > max. */
function resolveDecimals(spec: DecimalPlaces): [number, number] {
  let min: number;
  let max: number;
  if (typeof spec === "number") {
    min = spec;
    max = spec;
  } else if (spec.length === 0) {
    min = 0;
    max = 0;
  } else if (spec.length === 1) {
    min = spec[0];
    max = spec[0];
  } else {
    min = spec[0];
    max = spec[1];
  }
  if (min > max) [min, max] = [max, min];
  return [min, max];
}

/** Formats a number to at most `max` and at least `min` fraction digits, trimming
 * trailing zeros in between. No thousands grouping. */
function formatNumber(value: string, min: number, max: number): string | null {
  const trimmed = value.trim();
  // `Number("")` is 0, not NaN — guard the empty string like Rust's parse.
  if (trimmed === "") return null;
  const n = Number(trimmed);
  if (Number.isNaN(n)) return null;
  let s = n.toFixed(max);
  // `s` now has exactly `max` fraction digits. Trim trailing zeros down to `min`.
  if (max > min) {
    const dot = s.indexOf(".");
    if (dot !== -1) {
      const minLen = min === 0 ? dot : dot + 1 + min;
      while (s.length > minLen && s.endsWith("0")) s = s.slice(0, -1);
      if (s.endsWith(".")) s = s.slice(0, -1);
    }
  }
  return s;
}

/** An interval cell as `api/query.ts` renders it: an optional day part (months
 * are not a fixed number of seconds, so an interval carrying one is not a
 * duration), then `HH:MM:SS[.fff]`. */
const INTERVAL_RE = /^(?:(-?\d+) days? )?(-?)(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$/;

/** Seconds in a duration cell, which reaches here in either of two forms: the
 * bare number a `REAL`/`DOUBLE` column gives, or the `HH:MM:SS` text an
 * `INTERVAL` column does (`file.duration` and the `track.*_position` columns are
 * intervals — see migration 0003). `null` when it is neither. */
function durationSeconds(value: string): number | null {
  const numeric = Number(value);
  if (!Number.isNaN(numeric)) return numeric;

  const m = INTERVAL_RE.exec(value);
  if (!m) return null;
  // The day and time parts carry their own signs, as DuckDB prints them
  // (`2 days -00:01:30`).
  const time = Number(m[3]) * 3600 + Number(m[4]) * 60 + Number(m[5]);
  return Number(m[1] ?? 0) * 86_400 + (m[2] === "-" ? -time : time);
}

/** Formats a duration cell as `M:SS` (see {@link formatSeconds}). */
function formatDuration(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const secs = durationSeconds(trimmed);
  return secs === null ? null : formatSeconds(secs);
}

/** Formats a count of seconds as `M:SS` (minutes unpadded, seconds
 * zero-padded), rounded to the nearest second. */
export function formatSeconds(secs: number): string {
  const total = Math.round(secs);
  const sign = total < 0 ? "-" : "";
  const abs = Math.abs(total);
  const minutes = Math.floor(abs / 60);
  const seconds = abs % 60;
  return `${sign}${minutes}:${String(seconds).padStart(2, "0")}`;
}

const DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Reads a cell value as a moment, for display: a zone-less datetime is a
 * stored timestamp, UTC civil time (specs/2026-11-utc-timestamps/decision.md);
 * integer epoch seconds are an instant; a bare date is a calendar date. Returns
 * the instant and the civil fields the viewer sees it as — local time, except
 * for a date, which is never shifted. Mirrors the fallback chain of
 * `format_timestamp` / `parse_zoned`. */
function parseMoment(value: string): { ms: number; civil: Civil } | null {
  const v = value.trim();
  const dt = DATETIME_RE.exec(v);
  if (dt) {
    const ms = utcMs({
      year: +dt[1],
      month: +dt[2],
      day: +dt[3],
      hour: +dt[4],
      minute: +dt[5],
      second: +dt[6],
    });
    return Number.isNaN(ms) ? null : { ms, civil: localFields(ms) };
  }
  const d = DATE_RE.exec(v);
  if (d) {
    const civil = {
      year: +d[1],
      month: +d[2],
      day: +d[3],
      hour: 0,
      minute: 0,
      second: 0,
    };
    // A relative time counts from the date's local midnight.
    const ms = localMs(civil);
    return Number.isNaN(ms) ? null : { ms, civil };
  }
  if (/^-?\d+$/.test(v)) {
    const ms = Number(v) * 1000;
    if (!Number.isNaN(new Date(ms).getTime())) {
      return { ms, civil: localFields(ms) };
    }
  }
  return null;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** A reduced `strftime`: supports the specifiers RadioCrate's queries use. */
function strftime(c: Civil, format: string): string {
  return format.replace(/%(.)/g, (_m, spec: string) => {
    switch (spec) {
      case "Y":
        return String(c.year);
      case "y":
        return pad2(c.year % 100);
      case "m":
        return pad2(c.month);
      case "d":
        return pad2(c.day);
      case "H":
        return pad2(c.hour);
      case "M":
        return pad2(c.minute);
      case "S":
        return pad2(c.second);
      case "%":
        return "%";
      default:
        return `%${spec}`;
    }
  });
}

function formatTimestamp(value: string, format: string): string | null {
  const moment = parseMoment(value);
  return moment && strftime(moment.civil, format);
}

const MS: Record<RelativeUnit, number> = {
  minutes: 60_000,
  hours: 3_600_000,
  days: 86_400_000,
  weeks: 604_800_000,
  months: 2_629_800_000, // 30.44 days (average — see file-level deviation note)
  years: 31_557_600_000, // 365.25 days
};

const RANK: Record<RelativeUnit, number> = {
  minutes: 0,
  hours: 1,
  days: 2,
  weeks: 3,
  months: 4,
  years: 5,
};

const NOUN: Record<RelativeUnit, string> = {
  minutes: "minute",
  hours: "hour",
  days: "day",
  weeks: "week",
  months: "month",
  years: "year",
};

function formatRelative(
  value: string,
  units: RelativeUnit[],
  nowMs: number,
): string | null {
  const moment = parseMoment(value);
  return moment && relativeBetween(moment.ms, nowMs, units);
}

/** The signed whole number of `unit`s elapsed from `then` to `now` (truncated
 * toward zero). Positive when `then` is in the past. */
function elapsedIn(thenMs: number, nowMs: number, unit: RelativeUnit): number {
  return Math.trunc((nowMs - thenMs) / MS[unit]);
}

/** Renders the elapsed time between `then` and `now` using the largest of the
 * requested `units` that yields a non-zero integer; falls back to the smallest
 * unit (a `0`). Exported for unit tests (mirrors `relative_between`). */
export function relativeBetween(
  thenMs: number,
  nowMs: number,
  units: RelativeUnit[],
): string | null {
  const source = units.length === 0 ? RELATIVE_UNITS : units;
  // Largest unit first, deduped.
  const order = [...new Set(source)].sort((a, b) => RANK[b] - RANK[a]);
  const smallest = order[order.length - 1];
  if (smallest === undefined) return null;

  let chosen: [RelativeUnit, number] | undefined;
  for (const unit of order) {
    const n = elapsedIn(thenMs, nowMs, unit);
    if (Math.abs(n) >= 1) {
      chosen = [unit, n];
      break;
    }
  }
  const [unit, n] = chosen ?? [smallest, elapsedIn(thenMs, nowMs, smallest)];

  const count = Math.abs(n);
  const noun = count === 1 ? NOUN[unit] : `${NOUN[unit]}s`;
  return n < 0 ? `in ${count} ${noun}` : `${count} ${noun} ago`;
}
