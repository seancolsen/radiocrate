// Per-column display metadata.
//
// Querydown lets the user attach arbitrary metadata to each result column. The
// compiler surfaces this as one `AnnotationValue` (or `null`) per output column
// (already a JS object — no JSON.parse). Here we normalize each blob into a
// resolved {@link ColumnMetadata} with every field concrete, so rendering never
// has to think about defaults.

import type { AnnotationSchema } from "querydown-codemirror";
import type { AnnotationValue } from "querydown-js";
import {
  DEFAULT_THUMBNAIL,
  DEFAULT_THUMBNAIL_SIZE,
  MAX_THUMBNAIL_SIZE,
  MIN_THUMBNAIL_SIZE,
  parseFormatter,
  RELATIVE_UNITS,
  type Formatter,
} from "./format";

/** Default column min width, in pixels, when none is specified. */
const DEFAULT_MIN_WIDTH = 0;
/** Default column max width, in pixels, when none is specified. */
const DEFAULT_MAX_WIDTH = 500;

/** Whether a column's text uses the normal or a de-emphasized ("light") color. */
export type FontColor = "default" | "light";
/** Column text size. */
export type FontSize = "normal" | "small";
/** Horizontal alignment of a column's text within its cell. */
export type TextAlign = "left" | "right" | "center";
/** Which end of a value too long for its cell gives way to the ellipsis:
 * `end` keeps its beginning, `start` its end (a file path's file name). */
export type Truncate = "end" | "start";
/** Text after a column's values: the same for all of them, or `[singular,
 * plural]`, chosen by the value (see `displayText`). */
export type Suffix = string | readonly [string, string];

/** Fully-resolved display metadata for a single result column. Every field has a
 * concrete value (defaults already applied), so rendering can use it directly. */
export interface ColumnMetadata {
  hide: boolean;
  min_width: number;
  max_width: number;
  font_color: FontColor;
  font_size: FontSize;
  text_align: TextAlign;
  truncate: Truncate;
  prefix: string;
  suffix: Suffix;
  formatter: Formatter | undefined;
}

export function defaultColumnMetadata(): ColumnMetadata {
  return {
    hide: false,
    min_width: DEFAULT_MIN_WIDTH,
    max_width: DEFAULT_MAX_WIDTH,
    font_color: "default",
    font_size: "normal",
    text_align: "left",
    truncate: "end",
    prefix: "",
    suffix: "",
    formatter: undefined,
  };
}

/** Reads a field as a string, or `undefined` when it is absent or not a string. */
function asString(v: AnnotationValue | undefined): string | undefined {
  return typeof v === "string" ? v : undefined;
}

/** Resolves the `width` spec into a `[min, max]` pair: a plain number sets both
 * bounds equal; `[min]` keeps the default max; `[min, max]` sets both (extra
 * elements ignored); an empty list or absent falls back to the defaults. If the
 * resulting min exceeds the max, the two are swapped. */
function resolveWidth(spec: AnnotationValue | undefined): [number, number] {
  let min: number;
  let max: number;
  if (typeof spec === "number") {
    min = spec;
    max = spec;
  } else if (Array.isArray(spec)) {
    const nums = spec.filter((x): x is number => typeof x === "number");
    if (nums.length === 0) {
      min = DEFAULT_MIN_WIDTH;
      max = DEFAULT_MAX_WIDTH;
    } else if (nums.length === 1) {
      min = nums[0];
      max = DEFAULT_MAX_WIDTH;
    } else {
      min = nums[0];
      max = nums[1];
    }
  } else {
    min = DEFAULT_MIN_WIDTH;
    max = DEFAULT_MAX_WIDTH;
  }
  if (min > max) [min, max] = [max, min];
  return [min, max];
}

/** Resolves the `suffix` spec: a string, or a list of exactly two strings (the
 * singular and the plural). Anything else is no suffix at all. */
function resolveSuffix(spec: AnnotationValue | undefined): Suffix {
  if (typeof spec === "string") return spec;
  if (Array.isArray(spec) && spec.length === 2) {
    const [singular, plural] = spec;
    if (typeof singular === "string" && typeof plural === "string") {
      return [singular, plural];
    }
  }
  return "";
}

function resolveFontColor(v: string | undefined): FontColor {
  return v === "light" ? "light" : "default";
}

function resolveFontSize(v: string | undefined): FontSize {
  return v === "small" ? "small" : "normal";
}

function resolveTextAlign(v: string | undefined): TextAlign {
  if (v === "right") return "right";
  if (v === "center") return "center";
  return "left";
}

/** Normalizes one column's annotation blob (or its absence) into resolved
 * settings. A `null` blob, or any blob that isn't a JSON object, yields all
 * defaults. A malformed `formatter` sub-blob yields `undefined` without
 * discarding the rest of the metadata. Ports `ColumnMetadata::from_meta`. */
export function columnMetadataFromAnnotation(
  meta: AnnotationValue | null,
): ColumnMetadata {
  return resolveColumnMetadata(meta, false);
}

/** {@link columnMetadataFromAnnotation}, for a column that may come from
 * attachment fields. `attachment` says its values come from attachment fields
 * only (`attachmentColumns` in `query/attachments.ts`): with no `formatter`
 * key, its formatter is then {@link DEFAULT_THUMBNAIL}, so whoever draws the
 * column never has to tell a default from an annotation (spec §11.2). */
export function resolveColumnMetadata(
  meta: AnnotationValue | null,
  attachment: boolean,
): ColumnMetadata {
  if (meta === null || typeof meta !== "object" || Array.isArray(meta)) {
    const defaults = defaultColumnMetadata();
    return attachment
      ? { ...defaults, formatter: DEFAULT_THUMBNAIL }
      : defaults;
  }
  const raw = meta;
  const [minWidth, maxWidth] = resolveWidth(raw.width);
  return {
    hide: asString(raw.hide) === "yes",
    min_width: minWidth,
    max_width: maxWidth,
    font_color: resolveFontColor(asString(raw.color)),
    font_size: resolveFontSize(asString(raw.size)),
    text_align: resolveTextAlign(asString(raw.align)),
    truncate: asString(raw.truncate) === "start" ? "start" : "end",
    prefix: asString(raw.prefix) ?? "",
    suffix: resolveSuffix(raw.suffix),
    formatter:
      attachment && raw.formatter === undefined
        ? DEFAULT_THUMBNAIL
        : parseFormatter(raw.formatter),
  };
}

/** A width, or `[min max]` fraction digits: one number, or a list of one or
 * two. */
const NUMBER_OR_RANGE: AnnotationSchema[] = [
  { type: "number" },
  { type: "array", items: { type: "number" } },
];

/** The annotations RadioCrate reads (above, and `parseFormatter`), as a JSON
 * Schema — what the Querydown editors complete an `@{…}`'s keys and values
 * from. Its descriptions show beside the options. Keep it in step with what's
 * read: a key or value missing here is one the editor never offers. */
export const ANNOTATION_SCHEMA: AnnotationSchema = {
  type: "object",
  properties: {
    width: {
      anyOf: NUMBER_OR_RANGE,
      description: `The column's width in pixels: a number fixes it, \`[min]\` or \`[min max]\` bounds it. Unset, it's [${DEFAULT_MIN_WIDTH} ${DEFAULT_MAX_WIDTH}].`,
    },
    align: {
      enum: ["left", "center", "right"],
      description: "Where the column's text sits in its cells.",
    },
    color: {
      enum: ["default", "light"],
      description: "The text color: `light` de-emphasizes the column.",
    },
    size: {
      enum: ["normal", "small"],
      description: "The text size.",
    },
    truncate: {
      enum: ["end", "start"],
      description:
        "Which end of a value too long for its cell gives way to the ellipsis: `start` keeps the end in view, as a file path's file name. Unset, `end`.",
    },
    prefix: {
      type: "string",
      description: "Text shown before each value that isn't null.",
    },
    suffix: {
      anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }],
      description:
        "Text shown after each value that isn't null: `[singular plural]` picks by the value, so `[' play' ' plays']` reads `1 play` and `2 plays`.",
    },
    formatter: {
      description:
        "Reshapes each value's text, or draws it as something else. Chosen by its `type`; `none` shows the value as it's stored, with no formatting at all.",
      anyOf: [
        {
          type: "object",
          properties: {
            type: {
              description: "Which formatter.",
              anyOf: [
                { const: "number", description: "Rounds a number." },
                {
                  const: "duration",
                  description: "A count of seconds, as M:SS.",
                },
                {
                  const: "timestamp",
                  description: "A date or time, by `format`.",
                },
                {
                  const: "relativeTime",
                  description: "How long ago a time was, e.g. 3 days.",
                },
                {
                  const: "thumbnail",
                  description:
                    "Attachments, drawn as their thumbnails. The default for an attachment field.",
                },
              ],
            },
            decimalPlaces: {
              anyOf: NUMBER_OR_RANGE,
              description:
                "For `number`: the digits after the point, exactly, or `[min max]` (trailing zeros past `min` dropped). Unset, none.",
            },
            format: {
              type: "string",
              description:
                "For `timestamp`: the pattern, with %Y %y %m %d %H %M %S standing for the parts, and %% for a %.",
            },
            units: {
              type: "array",
              items: { enum: RELATIVE_UNITS },
              description:
                "For `relativeTime`: the units it may count in; the largest that reaches 1 is used. Unset, all of them.",
            },
            size: {
              type: "number",
              description: `For \`thumbnail\`: the side of the box the picture fits, in pixels, from ${MIN_THUMBNAIL_SIZE} to ${MAX_THUMBNAIL_SIZE}. Unset, ${DEFAULT_THUMBNAIL_SIZE}.`,
            },
            fit: {
              enum: ["contain", "cover"],
              description:
                "For `thumbnail`: `contain` shows the whole picture in the box, `cover` fills the box and crops what overflows. Unset, `contain`.",
            },
            place: {
              enum: ["left", "right", "inline"],
              description:
                "For `thumbnail`: `left` or `right` puts the box at that edge of the row, as tall as the row; `inline` keeps it among the other columns. Unset, `left`.",
            },
          },
        },
        {
          const: "none",
          description:
            "The value as it's stored: no formatting, and no thumbnails for an attachment field.",
        },
      ],
    },
    hide: {
      enum: ["yes"],
      description:
        "`yes` hides the column, while its values stay in the result.",
    },
  },
};
