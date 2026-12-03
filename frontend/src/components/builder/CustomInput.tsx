import { forwardRef } from "react";
import { Icons } from "../../icons";
import type { QueryDiagnostic } from "../../query/diagnostics";
import type { QuerydownContext } from "../../editor/querydownEditor";
import { MenuItem } from "../ui/Menu";
import InputActionsMenu from "./InputActionsMenu";
import QuerydownEditor from "./QuerydownEditor";

/** An auto-growing monospace Querydown editor — the toolbar's builder
 * sections, and the record picker's search / sort / display boxes — with a
 * trailing ⋮ menu (Clear / Save as preset / Restore default, then the
 * Querydown syntax docs). Basic text has no docs to link to, so a `plain`
 * input shows the menu only while there's something else in it to offer. The editor grows to its text's
 * height (at least one line). Clear is offered while the input is non-empty.
 * "Save as preset" is offered only to a caller that has somewhere to save to
 * (`onSaveAsPreset`) while there's text, and is disabled until a base table is
 * chosen (`canSave`). "Restore default" is offered whenever the caller hands
 * in `onRestoreDefault` — the record picker's sort and display, while they
 * differ from their defaults — even with the input emptied. The ref forwards
 * to the element that takes the caret, so a caller (a `query.focus_*`
 * command's builder) can focus it — see `useBuilderFocus`. `diagnostic` is
 * the problem the error strip shows, when it's in this input's text: it's
 * bordered in red and the spot underlined. `context` is what the text is to
 * the compiler (see `QuerydownEditor`). */
const CustomInput = forwardRef<
  HTMLElement,
  {
    value: string;
    context: QuerydownContext;
    hint: string;
    onInput: (text: string) => void;
    onClear: () => void;
    /** Absent for an input that belongs to no query — the record picker's,
     * which live and die with one modal — which drops the entry from the ⋮
     * menu. */
    onSaveAsPreset?: () => void;
    canSave?: boolean;
    diagnostic?: QueryDiagnostic | null;
    /** Keeps the input to one line, as an `<input>` would: it can't hold a
     * newline at all — what the record picker's search box needs. */
    singleLine?: boolean;
    onKeyDown?: (e: KeyboardEvent) => void;
    /** The text isn't Querydown (see `QuerydownEditor`'s `plain`). */
    plain?: boolean;
    /** Puts the text back to its default. Given only while it differs from
     * it, which is what offers the ⋮ menu's "Restore default". */
    onRestoreDefault?: () => void;
  }
>(function CustomInput(props, ref) {
  const hasText = props.value.trim() !== "";
  const hasRows = hasText || props.onRestoreDefault !== undefined;
  const querydown = !(props.plain ?? false);
  const hasActions = hasRows || querydown;

  return (
    <div className="relative w-full">
      <QuerydownEditor
        ref={ref}
        value={props.value}
        onChange={props.onInput}
        context={props.context}
        placeholder={props.hint}
        singleLine={props.singleLine}
        plain={props.plain}
        trailingSpace={hasActions}
        diagnostic={props.diagnostic}
        onKeyDown={props.onKeyDown}
      />
      {hasActions && (
        <InputActionsMenu querydown={querydown}>
          {hasRows && (
            <>
              {hasText && (
                <MenuItem
                  icon={Icons.Clear}
                  label="Clear"
                  onClick={() => props.onClear()}
                />
              )}
              {hasText && props.onSaveAsPreset && (
                <MenuItem
                  icon={Icons.Save}
                  label="Save as preset"
                  disabled={!props.canSave}
                  onClick={() => props.onSaveAsPreset?.()}
                />
              )}
              {props.onRestoreDefault && (
                <MenuItem
                  icon={Icons.Revert}
                  label="Restore default"
                  onClick={() => props.onRestoreDefault?.()}
                />
              )}
            </>
          )}
        </InputActionsMenu>
      )}
    </div>
  );
});

export default CustomInput;
