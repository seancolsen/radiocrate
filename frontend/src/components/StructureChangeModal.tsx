import { useState, type JSX, type ReactNode } from "react";
import { Icons } from "../icons";
import {
  ALREADY_BROKEN_TEXT,
  applyingLabel,
  brokenLeftText,
  brokenText,
  changeVerb,
  checkingText,
  dependentName,
  dereferencedNote,
  GOES_WITH_TEXT,
  nothingAffectedText,
  pieceName,
  reasonText,
  remedyLabel,
  structureChangeLead,
  structureChangeTitle,
  updatedText,
} from "../query/structureChange/text";
import type {
  BrokenLine,
  DependentInfo,
  PlanLine,
  PlanNode,
  StructurePlan,
  UpdatedLine,
} from "../query/structureChange/types";
import { tableSummary } from "../query/structure";
import type { StructureChangeState } from "../stores/app";
import { useApp, useAppActions } from "../stores/react";
import { Checkbox } from "./ui/Checkbox";
import { cx } from "./ui/cx";
import { Modal } from "./ui/Modal";
import ExpansionToggle from "./record/ExpansionToggle";

/** The icon a dependent's line wears: what kind of record it is. */
function DependentIcon(props: {
  dependent: DependentInfo;
  className: string;
}): JSX.Element {
  const { dependent, className } = props;
  switch (dependent.kind) {
    case "query":
      return <Icons.Query className={className} />;
    case "playlist":
      return <Icons.Playlist className={className} />;
    case "page":
      return dependent.pageKind === "playlist" ? (
        <Icons.Playlist className={className} />
      ) : (
        <Icons.Query className={className} />
      );
    case "preset":
      return <Icons.Presets className={className} />;
    case "computed":
      return <Icons.FieldComputed className={className} />;
    case "comparison":
      return <Icons.CustomComparison className={className} />;
    case "setting":
      return dependent.setting === "defaultTextSearch" ? (
        <Icons.TextSearch className={className} />
      ) : dependent.setting === "linkedRecordComparison" ? (
        <Icons.LinkedComparison className={className} />
      ) : (
        <Icons.RecordPicker className={className} />
      );
    case "field":
      return <Icons.Fields className={className} />;
    case "contextual":
      return <Icons.FieldQuery className={className} />;
    case "prelude":
      return <Icons.Querydown className={className} />;
  }
}

/** A dependent's icon and name, as each line starts. */
function DependentLabel(props: {
  dependent: DependentInfo;
  className?: string;
}): JSX.Element {
  return (
    <span className={cx("flex min-w-0 items-start gap-1.5", props.className)}>
      <DependentIcon
        dependent={props.dependent}
        className="mt-0.5 size-4 shrink-0"
      />
      <span className="min-w-0 break-words">
        {dependentName(props.dependent)}
      </span>
    </span>
  );
}

/** Each piece a line rewrites, before and after. */
function PieceDiffs(props: { pieces: UpdatedLine["pieces"] }): JSX.Element {
  return (
    <dl className="mt-1 ml-[42px] flex flex-col gap-1.5 text-xs">
      {props.pieces.map((piece) => (
        <div key={piece.piece}>
          <dt className="text-ink-weak">{pieceName(piece.piece)}</dt>
          <dd className="bg-sheet border-edge mt-0.5 rounded border px-1.5 py-1 font-mono break-words whitespace-pre-wrap">
            <span className="text-ink-weak line-through">{piece.before}</span>
            <span className="text-ink-weak" aria-hidden="true">
              {" → "}
            </span>
            <span className="sr-only"> becomes </span>
            <span className="text-ink">{piece.after}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** A line's first rows: the disclosure of the pieces it rewrites (or its
 * space, when it rewrites none), the dependent, and what's said of it. */
function LineHead(props: {
  dependent: DependentInfo;
  /** The pieces rewritten, which the disclosure shows. */
  pieces: UpdatedLine["pieces"] | undefined;
  open: boolean;
  onToggle: () => void;
  className: string;
  children: ReactNode;
}): JSX.Element {
  const has = props.pieces !== undefined && props.pieces.length > 0;
  return (
    <div className="flex items-start gap-1">
      <span className="mt-0.5">
        <ExpansionToggle
          expandable={has}
          expanded={props.open}
          label={`changes to ${dependentName(props.dependent)}`}
          onToggle={() => props.onToggle()}
        />
      </span>
      <div className={cx("min-w-0 flex-1 text-sm", props.className)}>
        <DependentLabel dependent={props.dependent} />
        <div className="ml-[22px] text-xs break-words">{props.children}</div>
      </div>
    </div>
  );
}

/** A record the change rewrites: what it is, which of its pieces change, and
 * behind the disclosure, each piece before and after. */
function UpdatedItem(props: { line: UpdatedLine }): JSX.Element {
  const { line } = props;
  const [open, setOpen] = useState(false);
  return (
    <li>
      <LineHead
        dependent={line.dependent}
        pieces={line.pieces}
        open={open}
        onToggle={() => setOpen((was) => !was)}
        className="text-ink"
      >
        <p className="text-ink-weak">{updatedText(line.pieces)}</p>
      </LineHead>
      {open && <PieceDiffs pieces={line.pieces} />}
    </li>
  );
}

/** A record the change breaks: why, and, where something can be done about
 * it, the checkbox that does it, with what that does in turn nested under it
 * once it's ticked. A record whose broken pieces are reset keeps the rest,
 * which the change may rewrite: those show as an updated line's do. */
function BrokenItem(props: {
  line: BrokenLine;
  disabled: boolean;
  onChoose: (id: string, on: boolean) => void;
}): JSX.Element {
  const { line, disabled, onChoose } = props;
  const [open, setOpen] = useState(false);
  const remedy = remedyLabel(line);
  const updated = line.chosen ? line.updated : undefined;
  return (
    <li>
      <LineHead
        dependent={line.dependent}
        pieces={updated}
        open={open}
        onToggle={() => setOpen((was) => !was)}
        className="text-danger"
      >
        <p>{brokenText(line)}</p>
        {remedy !== null && (
          <div className="text-ink mt-1.5">
            <Checkbox
              small
              label={remedy}
              checked={line.chosen}
              disabled={disabled}
              onChange={(on) => onChoose(line.dependent.id, on)}
            />
          </div>
        )}
        {updated !== undefined && updated.length > 0 && (
          <p className="text-ink-weak mt-1">{updatedText(updated)}</p>
        )}
      </LineHead>
      {open && updated !== undefined && <PieceDiffs pieces={updated} />}
      {line.chosen && line.child && (
        <div className="ml-5">
          <PlanLines
            node={line.child}
            nested
            disabled={disabled}
            onChoose={onChoose}
          />
        </div>
      )}
    </li>
  );
}

function LineItem(props: {
  line: PlanLine;
  disabled: boolean;
  onChoose: (id: string, on: boolean) => void;
}): JSX.Element {
  const { line } = props;
  switch (line.kind) {
    case "updated":
      return <UpdatedItem line={line} />;
    case "broken":
      return <BrokenItem {...props} line={line} />;
    case "dereferenced":
      return (
        <li>
          <LineHead
            dependent={line.dependent}
            pieces={undefined}
            open={false}
            onToggle={() => {}}
            className="text-ink-weak"
          >
            <p>{dereferencedNote(line.sections)}</p>
          </LineHead>
        </li>
      );
  }
}

/** The lines of one step of a plan, broken ones first; nested under the line
 * whose remedy brought them about. */
export function PlanLines(props: {
  node: PlanNode;
  nested?: boolean;
  disabled: boolean;
  onChoose: (id: string, on: boolean) => void;
}): JSX.Element | null {
  const { node, nested, disabled, onChoose } = props;
  if (node.lines.length === 0) return null;
  return (
    <ul
      className={cx("mt-2 flex flex-col gap-2.5", {
        "border-edge ml-2 border-l pl-4": nested,
      })}
    >
      {node.lines.map((line) => (
        <LineItem
          key={`${line.kind}:${line.dependent.id}`}
          line={line}
          disabled={disabled}
          onChoose={onChoose}
        />
      ))}
    </ul>
  );
}

/** What a plan that reaches nothing says, unmistakably. */
export function NothingAffected(props: { checked: number }): JSX.Element {
  return (
    <p className="text-ink mt-3 flex items-start gap-2 text-sm">
      <Icons.Check className="text-accent mt-0.5 size-4 shrink-0" />
      <span>{nothingAffectedText(props.checked)}</span>
    </p>
  );
}

/** Everything a plan says: what it reaches, and the notes under that. */
export function PlanReview(props: {
  plan: StructurePlan;
  disabled: boolean;
  onChoose: (id: string, on: boolean) => void;
}): JSX.Element {
  const { plan, disabled, onChoose } = props;
  return (
    <>
      {plan.root.lines.length === 0 ? (
        <NothingAffected checked={plan.checkedCount} />
      ) : (
        <PlanLines node={plan.root} disabled={disabled} onChoose={onChoose} />
      )}
      {plan.goesWith.length > 0 && (
        <div className="mt-3 text-sm">
          <p className="text-ink-weak">{GOES_WITH_TEXT}</p>
          <ul className="mt-1 flex flex-col gap-1">
            {plan.goesWith.map((dependent) => (
              <li key={dependent.id} className="text-ink">
                <DependentLabel dependent={dependent} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {plan.alreadyBroken.length > 0 && (
        <div className="text-ink-weak mt-3 text-xs">
          <p>{ALREADY_BROKEN_TEXT}</p>
          <ul className="mt-1 flex flex-col gap-1">
            {plan.alreadyBroken.map((item) => (
              <li
                key={`${item.dependent.id}:${item.piece}`}
                title={reasonText(item.reason)}
              >
                <DependentLabel dependent={item.dependent} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/** The review's body, for the change pending. */
function StructureChangeModalBody(props: {
  pending: StructureChangeState;
}): JSX.Element {
  const { pending } = props;
  const {
    cancelStructureChange,
    confirmStructureChange,
    setStructureChangeChoice,
  } = useAppActions();
  const { change, plan, status, error } = pending;
  // A table's records, which the page's statistics may yet bring.
  const deleted =
    change.kind === "remove" && change.target.kind === "table"
      ? change.target.table
      : null;
  const recordCount = useApp((s) =>
    deleted === null
      ? null
      : (tableSummary(s.tableSummaries.data, deleted)?.rowCount ?? null),
  );
  const checking = status === "checking";
  const applying = status === "applying";
  const left = plan && !applying ? brokenLeftText(plan) : null;
  return (
    <Modal
      title={structureChangeTitle(change)}
      onClose={() => cancelStructureChange()}
      width="400px"
      footer={
        <>
          {applying && (
            <span className="text-ink-weak mr-auto flex items-center gap-2 text-sm">
              <Icons.Spinner className="size-4" />
              {applyingLabel(change)}
            </span>
          )}
          {left !== null && (
            <span className="text-danger mr-auto text-sm">{left}</span>
          )}
          <button
            type="button"
            className={cx(
              "control rounded-md disabled:opacity-40",
              change.kind === "remove"
                ? "bg-danger text-white"
                : "bg-accent text-panel",
            )}
            disabled={status !== "ready"}
            onClick={() => void confirmStructureChange()}
          >
            {changeVerb(change)}
          </button>
        </>
      }
    >
      <p className="text-ink text-sm">
        {structureChangeLead(change, recordCount)}
      </p>
      {checking && (
        <p className="text-ink-weak mt-3 flex items-center gap-2 text-sm">
          <Icons.Spinner className="size-4" />
          {checkingText(pending.progress)}
        </p>
      )}
      {plan !== null && (
        <PlanReview
          plan={plan}
          disabled={applying}
          onChoose={(id, on) => setStructureChangeChoice(id, on)}
        />
      )}
      {error !== null && (
        <p role="alert" className="text-danger mt-3 text-sm break-words">
          {error}
        </p>
      )}
    </Modal>
  );
}

/** The review of a rename or removal of a table, a column, a computed column
 * or a custom comparison (`requestStructureChange`): what in saved Querydown
 * the change updates, what it breaks, and, for what it breaks, what the user
 * can have deleted or reset along with it. Confirming makes the change and
 * all of that in one request; cancelling (×, scrim, or Esc) drops it, though
 * not while it's being made. Rendered once, at the app's root. */
export default function StructureChangeModal(): JSX.Element | null {
  const pending = useApp((s) => s.structureChange);
  return pending ? <StructureChangeModalBody pending={pending} /> : null;
}
