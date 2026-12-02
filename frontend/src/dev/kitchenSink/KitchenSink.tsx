import {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type JSX,
  type ReactNode,
} from "react";
import { ScanProgressPanel, ThemePicker } from "../../components/Onboarding";
import { Icons } from "../../icons";
import type { TimelineTrack as FileTrack } from "../../audio/timeline";
import { TimelineView } from "../../audio/timelineView";
import { Waveform } from "../../audio/waveform";
import { STUB_WAVEFORM_SECS, stubWaveform } from "../waveformFixture";
import {
  defaultColumnMetadata,
  type ColumnMetadata,
} from "../../query/columns";
import type { FormField, ValueType } from "../../query/recordForm";
import type { QueryDiagnostic } from "../../query/diagnostics";
import FieldLabel from "../../components/record/FieldLabel";
import TableChip from "../../components/structure/TableChip";
import LockMark from "../../components/structure/LockMark";
import ModifiedStar from "../../components/record/ModifiedStar";
import {
  DROP_TARGET_CLASS,
  UploadProgress,
} from "../../components/record/AttachmentValue";
import EmbeddedRecord from "../../components/record/EmbeddedRecord";
import {
  FindReplacePanel,
  ReplacePreview,
} from "../../components/record/FindReplace";
import {
  compileFind,
  DEFAULT_FIND_OPTIONS,
  type FindOptions,
} from "../../record/findReplace";
import { PresetRowView } from "../../components/builder/PresetRow";
import QuerydownEditor from "../../components/builder/QuerydownEditor";
import DiagnosticMessage from "../../components/builder/DiagnosticMessage";
import { Checkbox } from "../../components/ui/Checkbox";
import { Kbd } from "../../components/ui/Kbd";
import IconButton from "../../components/ui/IconButton";
import SplitButton from "../../components/ui/SplitButton";
import {
  MENU_COLUMNS_CLASS,
  MenuItem,
  MenuToggleItem,
} from "../../components/ui/Menu";
import {
  PLAY_BUTTON_CLASS,
  PlayButtonFace,
  PlaybackError,
  TimelineTrack,
} from "../../components/NowPlaying";
import { RpcErrorBar } from "../../components/RpcErrorBanner";
import { UpdateBar } from "../../components/UpdateBanner";
import { ToastCard } from "../../components/Toast";
import {
  SearchResultRow,
  SearchScopeToggles,
} from "../../components/GlobalSearch";
import { cx } from "../../components/ui/cx";
import { AlbumRow } from "../../components/FindCoverModal";
import type { CoverSearchAlbum } from "../../stores/app/state";
import {
  NothingAffected,
  PlanReview,
} from "../../components/StructureChangeModal";
import type { StructurePlan } from "../../query/structureChange/types";
import { chordOf } from "../../commands/chord";
import type { Theme } from "../themedPage";

// The kitchen sink's page: every piece of UI that carries color, grouped by
// kind. Plain grayscale chrome is left out on purpose — this page is for
// tuning the palette, not for cataloguing components.
//
// Real components wherever they render from props alone. A few controls exist
// in the app only as class strings repeated across modals (the text buttons,
// the text input, the select), and those are copied here: their colors are
// app.css tokens, so tuning the tokens shows up here all the same, but a
// change to the class strings themselves has to be mirrored by hand.

/** The color tokens app.css defines beyond the grays, in the order the
 * swatches show them. */
const TOKENS: readonly string[] = [
  "accent",
  "danger",
  "split-active",
  "split-trigger",
  "preset",
  "pill-bg",
  "row-selected",
  "row-selected-hover",
  "now-playing",
  "timeline-rest",
  "timeline-loaded",
  "row-current",
  "field-text",
  "field-number",
  "field-uuid",
  "field-link",
  "field-records",
  "field-other",
  "field-query",
  "field-computed",
  "find-match",
  "lock",
  "menu-shadow",
  "scroll-shadow",
];

/** Re-reads on every hot update, so a swatch shows the value app.css holds
 * now. */
function subscribeToHotUpdates(onChange: () => void): () => void {
  const hot = import.meta.hot;
  if (!hot) return () => {};
  hot.on("vite:afterUpdate", onChange);
  return () => hot.off("vite:afterUpdate", onChange);
}

/** A token's value as app.css writes it for `theme`: its side of a
 * `light-dark(light, dark)`, or the whole of a value both themes share. */
function valueFor(raw: string, theme: Theme): string {
  const inner = /^light-dark\((.*)\)$/s.exec(raw)?.[1];
  if (inner === undefined) return raw;
  // The two colors part at the one comma outside any parentheses.
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === "(") depth++;
    else if (inner[i] === ")") depth--;
    else if (inner[i] === "," && depth === 0) {
      return (
        theme === "light" ? inner.slice(0, i) : inner.slice(i + 1)
      ).trim();
    }
  }
  return raw;
}

function useTokenValue(name: string, theme: Theme): string {
  return useSyncExternalStore(subscribeToHotUpdates, () =>
    valueFor(
      getComputedStyle(document.documentElement)
        .getPropertyValue(`--${name}`)
        .trim(),
      theme,
    ),
  );
}

function Swatch(props: { name: string; theme: Theme }): JSX.Element {
  const value = useTokenValue(props.name, props.theme);
  return (
    <div className="flex items-center gap-2">
      <span
        className="border-edge size-7 shrink-0 rounded border"
        style={{ background: `var(--${props.name})` }}
      />
      <div className="min-w-0 text-xs leading-4">
        <div className="text-ink font-mono">--{props.name}</div>
        <div className="text-ink-weak font-mono">{value}</div>
      </div>
    </div>
  );
}

function Section(props: { title: string; children: ReactNode }): JSX.Element {
  return (
    <section className="border-edge border-t px-4 py-3">
      <h2 className="text-ink-weak mb-2 text-xs font-semibold tracking-wide uppercase">
        {props.title}
      </h2>
      {props.children}
    </section>
  );
}

/** A row of specimens, each over its caption. */
function Row(props: { children: ReactNode }): JSX.Element {
  return (
    <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
      {props.children}
    </div>
  );
}

/** `stretch` gives the specimen its whole width, for a component that sizes
 * itself from what it's given (an embedded record). */
function Specimen(props: {
  caption: string;
  stretch?: boolean;
  children: ReactNode;
}): JSX.Element {
  return (
    <div
      className={cx("flex flex-col gap-1", {
        "items-start": !props.stretch,
      })}
    >
      {props.children}
      <span className="text-ink-weak text-[11px]">{props.caption}</span>
    </div>
  );
}

const primitive = (label: string, valueType: ValueType): FormField => ({
  kind: "primitive",
  key: label,
  label,
  column: label,
  valueType,
  instant: valueType === "timestamp",
  nullable: true,
  readOnly: false,
  unique: false,
});

/** One field of every kind a label tells apart, captioned with what makes it
 * that kind. */
const FIELDS: readonly { caption: string; field: FormField }[] = [
  { caption: "text", field: primitive("title", "text") },
  { caption: "number", field: primitive("track_number", "number") },
  { caption: "uuid", field: primitive("id", "uuid") },
  { caption: "timestamp", field: primitive("added_at", "timestamp") },
  { caption: "boolean", field: primitive("compilation", "boolean") },
  { caption: "other", field: primitive("format", "other") },
  {
    caption: "link",
    field: {
      kind: "scalarLink",
      key: "album",
      label: "album",
      column: "album",
      table: "album",
      keyColumn: "id",
      nullable: true,
    },
  },
  {
    caption: "attachment",
    field: {
      kind: "attachment",
      key: "cover",
      label: "cover",
      column: "cover",
      nullable: true,
    },
  },
  {
    caption: "records",
    field: {
      kind: "multiRecord",
      key: "#credit",
      label: "credit",
      table: "credit",
      column: "track",
      keyColumns: ["track", "artist"],
      ordered: false,
    },
  },
  {
    caption: "query",
    field: {
      kind: "contextQuery",
      key: "@query",
      label: "featured",
      queryId: "query",
      builtIn: false,
      table: "credit",
      keyColumns: ["track", "artist"],
    },
  },
  {
    caption: "computed",
    field: {
      kind: "computed",
      key: "=last_play",
      label: "last_play",
      name: "last_play",
      builtIn: true,
    },
  },
];

function Label(props: {
  field: FormField;
  menuOpen?: boolean;
  hiddenField?: boolean;
}): JSX.Element {
  return (
    <FieldLabel
      field={props.field}
      itemId={props.field.key}
      menuOpen={props.menuOpen ?? false}
      hiddenField={props.hiddenField}
      onClick={() => {}}
      onDblClick={() => {}}
      onFocus={() => {}}
      onKeyDown={() => {}}
      onContextMenu={(e) => e.preventDefault()}
    />
  );
}

function FieldLabels(): JSX.Element {
  return (
    <Section title="Record editor field labels">
      <div className="flex flex-col gap-3">
        <Row>
          {FIELDS.map(({ caption, field }) => (
            <Specimen key={field.key} caption={caption}>
              <Label field={field} />
            </Specimen>
          ))}
        </Row>
        <Row>
          {FIELDS.map(({ caption, field }) => (
            <Specimen key={field.key} caption={`${caption}, focused`}>
              <Label field={field} menuOpen />
            </Specimen>
          ))}
        </Row>
        <Row>
          {FIELDS.map(({ caption, field }) => (
            <Specimen key={field.key} caption={`${caption}, hidden`}>
              <Label field={field} hiddenField />
            </Specimen>
          ))}
        </Row>
        <Row>
          {/* One of the app's tables wears the lock; the user's own doesn't. */}
          <Specimen caption="table (Data structure), locked">
            <span className="flex items-center gap-1.5">
              <TableChip table="track" />
            </span>
          </Specimen>
          <Specimen caption="table, the user's own">
            <TableChip table="concert" />
          </Specimen>
          <Specimen caption="locked column or constraint">
            <LockMark note="RadioCrate relies on this column" />
          </Specimen>
          <Specimen caption="modified">
            <span className="relative">
              <ModifiedStar label="Modified" />
              <Label field={FIELDS[0].field} />
            </span>
          </Specimen>
          {/* A computed column whose expression won't run says why, where its
              value would be (RecordFields' ComputedRow). */}
          <Specimen caption="computed, failed">
            <span className="flex items-center gap-1">
              <Label field={FIELDS[FIELDS.length - 1].field} />
              <span className="control text-danger cursor-default">
                Column yeer not found within table album.
              </span>
            </span>
          </Specimen>
        </Row>
      </div>
    </Section>
  );
}

// The text buttons' classes, as the modals spell them (see the note at the
// top of this file).
const PRIMARY = "control bg-accent text-panel rounded-md disabled:opacity-40";
const DANGER = "control bg-danger rounded-md text-white";
const BORDERED = "control text-ink border-edge hover:bg-hover rounded-md";
const PLAIN = "control text-ink hover:bg-hover rounded-md";

function Buttons(): JSX.Element {
  const [filterOn, setFilterOn] = useState(true);
  const [sortOn, setSortOn] = useState(false);
  return (
    <Section title="Buttons">
      <div className="flex flex-col gap-3">
        <Row>
          <Specimen caption="sidebar resize handle">
            <span className="bg-accent/40 block h-[26px] w-[7px]" />
          </Specimen>
          <Specimen caption="primary">
            <button type="button" className={PRIMARY}>
              Save
            </button>
          </Specimen>
          <Specimen caption="primary, disabled">
            <button type="button" className={PRIMARY} disabled>
              Save
            </button>
          </Specimen>
          <Specimen caption="danger">
            <button type="button" className={DANGER}>
              Delete
            </button>
          </Specimen>
          <Specimen caption="bordered">
            <button type="button" className={BORDERED}>
              New query
            </button>
          </Specimen>
          <Specimen caption="plain">
            <button type="button" className={PLAIN}>
              Cancel
            </button>
          </Specimen>
        </Row>
        <Row>
          <Specimen caption="icon">
            <IconButton icon={Icons.Refresh} label="Refresh" />
          </Specimen>
          <Specimen caption="icon, active">
            <IconButton icon={Icons.SelectMultiple} label="Select" active />
          </Specimen>
          <Specimen caption="icon, pressed">
            <IconButton
              icon={Icons.SelectRange}
              label="Select a range"
              pressed
            />
          </Specimen>
          <Specimen caption="icon, danger">
            <IconButton icon={Icons.Delete} label="Delete" danger />
          </Specimen>
          <Specimen caption="icon, disabled">
            <IconButton icon={Icons.Undo} label="Undo" disabled />
          </Specimen>
          <Specimen caption="icon, changed elsewhere">
            <IconButton icon={Icons.Refresh} label="Refresh" badge />
          </Specimen>
          <Specimen caption="split, on">
            <SplitButton
              icon={Icons.Filter}
              label="Filter"
              active={filterOn}
              onMainClick={() => setFilterOn(!filterOn)}
              menu={<MenuItem label="Clear" />}
            />
          </Specimen>
          <Specimen caption="split, off">
            <SplitButton
              icon={Icons.Sort}
              label="Sort"
              active={sortOn}
              onMainClick={() => setSortOn(!sortOn)}
              menu={<MenuItem label="Clear" />}
            />
          </Specimen>
          <Specimen caption="split, problem">
            <SplitButton
              icon={Icons.Display}
              label="Display"
              active
              alert
              onMainClick={() => {}}
              menu={<MenuItem label="Clear" />}
            />
          </Specimen>
        </Row>
        <Row>
          <Specimen caption="shortcut">
            <Kbd chord={chordOf("mod+shift+P")} className="text-ink" />
          </Specimen>
          <Specimen caption="shortcut, overridden">
            <Kbd chord={chordOf("mod+alt+J")} className="text-accent" />
          </Specimen>
        </Row>
      </div>
    </Section>
  );
}

const INPUT =
  "control bg-panel border-edge text-ink placeholder:text-ink-weak focus:border-accent rounded-md outline-none";
const SELECT =
  "control bg-panel border-edge text-ink focus:border-accent h-[26px] rounded-md py-0 outline-none";

/** A display section touching most of the highlighting's palette: columns,
 * a path, a count, a function, an alias, and annotations. */
const DISPLAY =
  "$title|upper -> name $album.year $#play @{align:right color:light} $file.added @{width:[120 300] formatter:{type:relativeTime units:[days weeks]}}";

/** An embedded record's columns when the second is annotated `color:"light"`. */
const LIGHT_COLUMN: readonly ColumnMetadata[] = [
  defaultColumnMetadata(),
  { ...defaultColumnMetadata(), font_color: "light" },
];

/** A Querydown problem over the editor's own text, so it's underlined. */
const PROBLEM: QueryDiagnostic = {
  kind: "syntax",
  reason: "Unexpected end of input. Expected a value.",
  hint: null,
  origin: { kind: "custom", section: "filter" },
  source: "jazz year:",
  range: { start: 10, end: 10 },
  notes: [],
};

function Inputs(): JSX.Element {
  const [checked, setChecked] = useState(true);
  const [unchecked, setUnchecked] = useState(false);
  const [query, setQuery] = useState('jazz title:"blue" play_count:<100');
  const [broken, setBroken] = useState(PROBLEM.source);
  const [display, setDisplay] = useState(DISPLAY);
  return (
    <Section title="Inputs">
      <div className="flex flex-col gap-3">
        <Row>
          <Specimen caption="checkbox">
            <Checkbox
              label="Apply by default"
              checked={checked}
              onChange={setChecked}
            />
          </Specimen>
          <Specimen caption="checkbox">
            <Checkbox
              label="Apply by default"
              checked={unchecked}
              onChange={setUnchecked}
            />
          </Specimen>
          <Specimen caption="checkbox, disabled">
            <Checkbox
              label="Delete 6 credits"
              description="A credit can’t be kept without its track."
              checked
              disabled
              onChange={() => {}}
            />
          </Specimen>
          <Specimen caption="text">
            <input type="text" placeholder="Preset name" className={INPUT} />
          </Specimen>
          <Specimen caption="text, focused">
            <input
              type="text"
              defaultValue="Road trip"
              className={`${INPUT} border-accent`}
            />
          </Specimen>
          <Specimen caption="select">
            <select className={SELECT} defaultValue="track">
              <option value="track">track</option>
              <option value="album">album</option>
            </select>
          </Specimen>
          <Specimen caption="record value, editing">
            <textarea
              rows={1}
              defaultValue="Lemonade"
              className="control border-accent bg-panel text-ink w-48 resize-none rounded outline-none"
            />
          </Specimen>
        </Row>
        <Row>
          <div className="w-72">
            <Specimen caption="querydown">
              <QuerydownEditor
                value={query}
                onChange={setQuery}
                context={{ grammar: "conditions", baseTable: "track" }}
                label="Filter"
              />
            </Specimen>
          </div>
          <div className="w-72">
            <Specimen caption="querydown, problem">
              <QuerydownEditor
                value={broken}
                onChange={setBroken}
                context={{ grammar: "conditions", baseTable: "track" }}
                label="Broken filter"
                diagnostic={PROBLEM}
              />
            </Specimen>
          </div>
        </Row>
        <Row>
          <div className="w-[36rem]">
            <Specimen caption="querydown, highlighted">
              <QuerydownEditor
                value={display}
                onChange={setDisplay}
                label="Display"
                context={{ grammar: "display", baseTable: "track" }}
              />
            </Specimen>
          </div>
        </Row>
      </div>
    </Section>
  );
}

/** A menu's rows on a static panel: the menu's own look and columns, without
 * its positioning (`MENU_PANEL_CLASS`, less `fixed`). */
function Menus(): JSX.Element {
  const [checks, setChecks] = useState({ filter: true, sort: false });
  const [radio, setRadio] = useState<"custom" | "querydown">("custom");
  return (
    <Section title="Menus">
      <div
        className={`bg-panel border-edge ${MENU_COLUMNS_CLASS} shadow-menu w-56 rounded-md border p-1`}
      >
        <MenuItem icon={Icons.Rename} label="Rename" />
        <MenuItem icon={Icons.Duplicate} label="Duplicate" disabled />
        <MenuItem icon={Icons.Delete} label="Delete" danger />
        <MenuItem icon={Icons.Refresh} label="Refresh" badge />
        <MenuToggleItem
          kind="checkbox"
          icon={Icons.Filter}
          label="Filter"
          checked={checks.filter}
          onClick={() => setChecks({ ...checks, filter: !checks.filter })}
        />
        <MenuToggleItem
          kind="checkbox"
          icon={Icons.Sort}
          label="Sort"
          checked={checks.sort}
          onClick={() => setChecks({ ...checks, sort: !checks.sort })}
        />
        <MenuToggleItem
          kind="radio"
          icon={Icons.Custom}
          label="Builder"
          checked={radio === "custom"}
          onClick={() => setRadio("custom")}
        />
        <MenuToggleItem
          kind="radio"
          icon={Icons.Querydown}
          label="Full Querydown"
          checked={radio === "querydown"}
          onClick={() => setRadio("querydown")}
        />
      </div>
    </Section>
  );
}

const noop = () => {};

function Surfaces(): JSX.Element {
  return (
    <Section title="Presets, records and chips">
      <div className="flex flex-col gap-3">
        <Row>
          <Specimen caption="preset">
            <PresetRowView name="Vetted" expanded={false} onToggle={noop} />
          </Specimen>
          <Specimen caption="preset, expanded">
            <PresetRowView
              name="Vetted"
              isDefault
              expanded
              onToggle={noop}
              usage="in 5 queries"
            >
              <div className="text-ink px-2 pb-1.5 font-mono text-xs">
                rating.value:&gt;=4
              </div>
            </PresetRowView>
          </Specimen>
          <Specimen caption="preset, problem">
            <PresetRowView
              name="Vetted"
              expanded={false}
              problem
              onToggle={noop}
            />
          </Specimen>
          <Specimen caption="preset, unsaved">
            <PresetRowView name="" unsaved expanded={false} onToggle={noop} />
          </Specimen>
          <Specimen caption="drag chip">
            <div className="control bg-accent text-panel flex items-center gap-1 rounded-md px-2 whitespace-nowrap shadow-md">
              <Icons.Playlist className="size-[14px] shrink-0" />3 tracks
            </div>
          </Specimen>
          <Specimen caption="drag chip, field">
            <div className="control bg-accent text-panel flex items-center gap-1 rounded-md px-2 whitespace-nowrap shadow-md">
              <Icons.FieldText className="size-[14px] shrink-0" />
              title
            </div>
          </Specimen>
          <Specimen caption="drop line">
            <div className="bg-accent h-0.5 w-24 rounded-full" />
          </Specimen>
          {/* An attachment field's value (AttachmentValue): an upload under
              way, content dragged over the field, and an attachment gone. */}
          <Specimen caption="upload progress">
            <span className="flex w-40">
              <UploadProgress sent={42} total={100} />
            </span>
          </Specimen>
          <Specimen caption="attachment drop target">
            <span className={cx("flex items-center px-1", DROP_TARGET_CLASS)}>
              <span className="control text-ink-weak">No attachment</span>
            </span>
          </Specimen>
          <Specimen caption="attachment missing">
            <span className="flex items-center gap-1">
              <Icons.AttachmentMissing className="text-danger size-5 shrink-0" />
              <span className="control text-danger">Attachment missing</span>
            </span>
          </Specimen>
          <Specimen caption="row swipe band">
            <div className="bg-accent text-panel px-4 py-2 text-sm">Edit</div>
          </Specimen>
          <Specimen caption="row swipe band, queue">
            <div className="bg-accent text-panel px-4 py-2 text-sm">Queue</div>
          </Specimen>
          {/* The results grid paints these on its canvas; this is their DOM
              likeness, in the same tokens. */}
          <Specimen caption="range origin row">
            <div className="text-ink relative rounded-sm bg-[var(--row-selected)] py-1.5 pr-3 pl-4 text-sm">
              <span className="bg-accent absolute top-1 bottom-1 left-1 w-1 rounded-full" />
              Sorry
            </div>
          </Specimen>
          <Specimen caption="queued row">
            <div className="border-now-playing text-ink relative rounded-lg border-2 border-dashed px-3 py-1.5 text-sm">
              Formation
              <span className="bg-now-playing text-panel absolute -top-[8px] left-1 min-w-[14px] rounded-full px-1 text-center text-[10px] leading-[14px] font-semibold">
                2
              </span>
            </div>
          </Specimen>
        </Row>
        <Row>
          <div className="w-56">
            <Specimen caption="embedded record" stretch>
              <div className="flex">
                <EmbeddedRecord cells={["Beyoncé", "Featured"]} focusable />
              </div>
            </Specimen>
          </div>
          <div className="w-56">
            <Specimen caption="embedded record, selected" stretch>
              <div className="flex">
                <EmbeddedRecord
                  cells={["Jack White", "Featured"]}
                  focusable
                  selected
                />
              </div>
            </Specimen>
          </div>
        </Row>
        <Row>
          <div className="w-56">
            <Specimen caption="embedded record, light column" stretch>
              <div className="flex">
                <EmbeddedRecord
                  cells={["Beyoncé", "Featured"]}
                  columns={LIGHT_COLUMN}
                  focusable
                />
              </div>
            </Specimen>
          </div>
          <div className="w-56">
            <Specimen caption="light column, selected" stretch>
              <div className="flex">
                <EmbeddedRecord
                  cells={["Jack White", "Featured"]}
                  columns={LIGHT_COLUMN}
                  focusable
                  selected
                />
              </div>
            </Specimen>
          </div>
        </Row>
      </div>
    </Section>
  );
}

/** "you", case-insensitively, as a preview finds it. */
const FIND_YOU = compileFind("you", DEFAULT_FIND_OPTIONS);

/** The record editor's find and replace: the panel, with its toggles and a
 * pattern that doesn't parse, and values previewing what Replace makes of them. */
function FindAndReplace(): JSX.Element {
  const [options, setOptions] = useState<FindOptions>({
    ...DEFAULT_FIND_OPTIONS,
    wholeWord: true,
  });
  const toggle = (option: keyof FindOptions) =>
    setOptions({ ...options, [option]: !options[option] });
  const finder = FIND_YOU && "pattern" in FIND_YOU ? FIND_YOU : undefined;
  return (
    <Section title="Find and replace">
      <Row>
        <Specimen caption="panel">
          <div className="w-72">
            <FindReplacePanel
              find="you"
              replace="U"
              options={options}
              canReplace
              onFindChange={noop}
              onReplaceChange={noop}
              onToggleOption={toggle}
              onReplace={noop}
              onClose={noop}
            />
          </div>
        </Specimen>
        <Specimen caption="panel, problem">
          <div className="w-72">
            <FindReplacePanel
              find="(feat"
              replace=""
              options={{ ...DEFAULT_FIND_OPTIONS, regex: true }}
              error="Unterminated group"
              canReplace={false}
              onFindChange={noop}
              onReplaceChange={noop}
              onToggleOption={noop}
              onReplace={noop}
              onClose={noop}
            />
          </div>
        </Specimen>
        {finder && (
          <div className="w-56">
            <Specimen caption="values, previewed" stretch>
              <div className="flex flex-col">
                <ReplacePreview
                  value="Don't Hurt Yourself"
                  finder={finder}
                  replacement="U"
                  nullable
                />
                <ReplacePreview
                  value="Sorry"
                  finder={finder}
                  replacement="U"
                  nullable
                />
              </div>
            </Specimen>
          </div>
        )}
      </Row>
    </Section>
  );
}

/** The now-playing bar's colored parts, in each of their states. */
function NowPlayingParts(): JSX.Element {
  return (
    <Section title="Now playing">
      <div className="flex flex-col gap-3">
        <Row>
          <Specimen caption="play">
            <div className={PLAY_BUTTON_CLASS}>
              <PlayButtonFace playing={false} loading={false} failed={false} />
            </div>
          </Specimen>
          <Specimen caption="pause">
            <div className={PLAY_BUTTON_CLASS}>
              <PlayButtonFace playing loading={false} failed={false} />
            </div>
          </Specimen>
          {/* Padded so the ring, which sits outside the disc, isn't clipped. */}
          <Specimen caption="loading">
            <div className="p-1">
              <div className={PLAY_BUTTON_CLASS}>
                <PlayButtonFace playing loading failed={false} />
              </div>
            </div>
          </Specimen>
          <Specimen caption="retry">
            <div className={PLAY_BUTTON_CLASS}>
              <PlayButtonFace playing={false} loading={false} failed />
            </div>
          </Specimen>
        </Row>
        <Row>
          <div className="w-64">
            <Specimen caption="timeline, part downloaded" stretch>
              <div className="flex h-4 items-center">
                <TimelineTrack progress={0.3} loaded={[[0, 0.65]]} />
              </div>
            </Specimen>
          </div>
          <div className="w-64">
            <Specimen caption="failed track" stretch>
              <PlaybackError message="File not found on disk" />
            </Specimen>
          </div>
        </Row>
      </div>
    </Section>
  );
}

/** The "Find cover art" dialog's albums, one per way a search goes. No
 * picture is served here, so the found ones show the placeholder. */
const COVER_SEARCH_ALBUMS: readonly CoverSearchAlbum[] = (
  [
    ["Lemonade", "found"],
    ["Blonde", "searching"],
    ["To Pimp a Butterfly", "notFound"],
    ["Untitled", "failed"],
  ] as const
).map(([title, status]) => ({
  id: title,
  title,
  current: null,
  status,
  cover: null,
  source: status === "found" ? "folder" : null,
  error: status === "failed" ? "no album" : null,
}));

/** The "Find cover art" dialog's list: a failed search in the danger color. */
function FindCoverParts(): JSX.Element {
  return (
    <Section title="Find cover art">
      <ul className="border-edge flex w-[400px] flex-col rounded-md border py-1">
        {COVER_SEARCH_ALBUMS.map((album) => (
          <AlbumRow key={album.id} album={album} choosing={false} />
        ))}
      </ul>
    </Section>
  );
}

/** The onboarding page's colored parts: the first scan's progress, part-way
 * through reading the files, and the theme picker. */
function OnboardingParts(): JSX.Element {
  return (
    <Section title="Onboarding">
      <Row>
        <Specimen caption="first scan">
          <div className="bg-sheet border-edge w-[400px] rounded-lg border">
            <ScanProgressPanel
              progress={{
                state: "running",
                phase: "reading",
                done: 7654,
                total: 12345,
                covers: true,
                elapsedMs: 48_000,
                phaseElapsedMs: 45_000,
                files: 12345,
                newTracks: null,
                newAlbums: null,
                error: null,
              }}
            />
          </div>
        </Specimen>
        <Specimen caption="theme picker">
          <ThemePicker theme="system" onChange={() => {}} />
        </Specimen>
      </Row>
    </Section>
  );
}

/** The tracks the timeline specimen marks out on its file: one before the
 * selected one, the selected one, and a stretch after it that no track
 * covers. */
const TIMELINE_TRACKS: readonly FileTrack[] = [
  {
    id: "a",
    added: false,
    copyOf: null,
    splitFrom: null,
    title: "Uncatena",
    trackNumber: "7",
    start: null,
    end: 96,
  },
  {
    id: "b",
    added: false,
    copyOf: null,
    splitFrom: null,
    title: "Signal",
    trackNumber: "7.1",
    start: 96,
    end: 150,
  },
];

/** The timeline manager's waveform and the strip under it, as its canvas
 * view paints them: still, with the playhead part-way through the selected
 * track. */
function TimelineSpecimen(): JSX.Element {
  const mainRef = useRef<HTMLCanvasElement>(null);
  const overviewRef = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const main = mainRef.current;
    const overview = overviewRef.current;
    if (!main || !overview) return;
    const view = new TimelineView(main, overview, {
      position: () => 124,
      seek: () => {},
      pick: () => {},
      moveMarker: () => {},
      scrubbing: () => {},
      zoomed: () => {},
    });
    const waveform = new Waveform();
    waveform.append(stubWaveform(STUB_WAVEFORM_SECS));
    waveform.complete = true;
    view.setState({
      waveform,
      duration: STUB_WAVEFORM_SECS,
      tracks: TIMELINE_TRACKS,
      selected: "b",
    });
    // The canvas holds the colors it was painted with, so a hot update to
    // app.css has it read them again.
    const offHot = subscribeToHotUpdates(() => view.refreshTheme());
    return () => {
      offHot();
      view.destroy();
    };
  }, []);
  return (
    <div className="border-edge w-[420px] overflow-hidden rounded-md border">
      <canvas ref={mainRef} className="block h-32 w-full" />
      <canvas
        ref={overviewRef}
        className="border-edge block h-8 w-full border-t"
      />
    </div>
  );
}

/** The timeline manager's canvas: the selected track in the accent, another
 * track in gray, and the audio no track covers faint. */
function TimelineParts(): JSX.Element {
  return (
    <Section title="Timeline manager">
      <Row>
        <Specimen caption="waveform: a track, the selected track, uncovered audio">
          <TimelineSpecimen />
        </Specimen>
      </Row>
    </Section>
  );
}

const ARTIST_HIT = {
  kind: "artist" as const,
  id: "artist",
  name: "The Weeknd",
  detail: "14 tracks · 2 albums",
};
const TRACK_HIT = {
  kind: "track" as const,
  id: "track",
  name: "The Hills",
  detail: "The Weeknd · Beauty Behind the Madness",
};

function GlobalSearchParts(): JSX.Element {
  return (
    <Section title="Global search">
      <div className="flex flex-col gap-3">
        <Row>
          <Specimen caption="scope toggles">
            <SearchScopeToggles scope="album" onChange={noop} />
          </Specimen>
        </Row>
        <Row>
          <div className="w-96">
            <Specimen caption="result, highlighted" stretch>
              <SearchResultRow hit={TRACK_HIT} highlighted onChoose={noop} />
            </Specimen>
          </div>
          <div className="w-96">
            <Specimen caption="artist, its actions revealed" stretch>
              <SearchResultRow
                hit={ARTIST_HIT}
                highlighted={false}
                revealed
                onChoose={noop}
              />
            </Specimen>
          </div>
        </Row>
      </div>
    </Section>
  );
}

function Messages(): JSX.Element {
  return (
    <Section title="Banners and messages">
      <div className="flex flex-col gap-3">
        <UpdateBar notice="ready" onReload={() => {}} onDismiss={() => {}} />
        <UpdateBar notice="stale" onReload={() => {}} onDismiss={() => {}} />
        <RpcErrorBar
          notice={{
            method: "setting.set",
            message: "Failed to fetch",
            count: 3,
          }}
          onDismiss={() => {}}
        />
        {/* The confirmation toast (ToastHost), at its own width. */}
        <div className="flex">
          <ToastCard text="Added 3 tracks to “Road Trip”" />
        </div>
        {/* The record editor's failed-save strip (RecordEditorPanel). */}
        <div className="text-danger border-edge bg-danger/10 flex items-center gap-1 border-y py-1.5 pr-1.5 pl-2 text-xs">
          <p className="min-w-0 flex-1">
            Constraint Error: duplicate key "track-3"
          </p>
          <IconButton icon={Icons.Close} label="Dismiss error" size="sm" />
        </div>
        <DiagnosticMessage diagnostic={PROBLEM} place="Filter" />
        <p className="text-accent text-sm">This query has unsaved changes.</p>
        <p className="text-danger text-sm">The export failed: disk full.</p>
      </div>
    </Section>
  );
}

/** A column's deletion, as its review shows it: a broken computed column
 * whose removal is ticked, taking a query's use of it in turn; a query left
 * broken; what goes with the column. */
const STRUCTURE_PLAN: StructurePlan = {
  root: {
    change: {
      kind: "remove",
      target: { kind: "column", table: "track", column: "mood" },
    },
    lines: [
      {
        kind: "broken",
        dependent: {
          id: "computed:track/vibe",
          kind: "computed",
          table: "track",
          name: "vibe",
          builtIn: false,
        },
        reason: "Its definition can't do without the column track.mood.",
        pieces: [{ piece: "definition", reason: "" }],
        remedy: "remove",
        chosen: true,
        child: {
          change: {
            kind: "remove",
            target: { kind: "computedColumn", table: "track", name: "vibe" },
          },
          lines: [
            {
              kind: "updated",
              dependent: {
                id: "query:q",
                kind: "query",
                sourceId: "q",
                name: "Deep Cuts",
              },
              pieces: [{ piece: "display", before: "$vibe", after: "" }],
            },
          ],
        },
      },
      {
        kind: "broken",
        dependent: {
          id: "query:m",
          kind: "query",
          sourceId: "m",
          name: "Moody",
        },
        reason: "There's no column track.mood.",
        pieces: [{ piece: "filter", reason: "" }],
        remedy: "delete",
        chosen: false,
      },
    ],
  },
  alreadyBroken: [],
  goesWith: [
    {
      id: "field:track/mood",
      kind: "field",
      table: "track",
      field: { columnName: "mood" },
    },
  ],
  checkedCount: 9,
  effects: { operations: [], rewrites: [], pages: [], sources: [] },
};

/** The review of a rename or removal (`StructureChangeModal`): what it
 * updates, what it breaks and the remedies, and a change that reaches
 * nothing. */
function StructureChangeParts(): JSX.Element {
  return (
    <Section title="Structure change review">
      <div className="flex flex-wrap items-start gap-6">
        <div className="w-[360px]">
          <PlanReview
            plan={STRUCTURE_PLAN}
            disabled={false}
            onChoose={() => {}}
          />
          <p className="text-danger mt-3 text-sm">1 will stop working</p>
        </div>
        <div className="w-[360px]">
          <NothingAffected checked={9} />
        </div>
      </div>
    </Section>
  );
}

export default function KitchenSink(props: { theme: Theme }): JSX.Element {
  const other: Theme = props.theme === "light" ? "dark" : "light";
  return (
    <div className="bg-panel text-ink">
      <header className="flex items-baseline gap-3 px-4 pt-3 pb-2">
        <h1 className="text-base font-semibold capitalize">{props.theme}</h1>
        <a
          className="text-ink-weak text-xs underline"
          href={`?theme=${props.theme}`}
          target="_top"
        >
          alone
        </a>
        <a
          className="text-ink-weak text-xs underline"
          href={`?theme=${other}`}
          target="_top"
        >
          {other} alone
        </a>
        <a className="text-ink-weak text-xs underline" href="?" target="_top">
          side by side
        </a>
        <a
          className="text-ink-weak text-xs underline"
          href="/mockup.html"
          target="_top"
        >
          mockup
        </a>
      </header>
      <Section title="Tokens">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-2">
          {TOKENS.map((name) => (
            <Swatch key={name} name={name} theme={props.theme} />
          ))}
        </div>
      </Section>
      <FieldLabels />
      <Buttons />
      <Inputs />
      <Menus />
      <Surfaces />
      <FindAndReplace />
      <NowPlayingParts />
      <FindCoverParts />
      <OnboardingParts />
      <TimelineParts />
      <GlobalSearchParts />
      <StructureChangeParts />
      <Messages />
    </div>
  );
}
