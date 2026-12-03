import { Children, type JSX, type ReactNode } from "react";
import { Icons } from "../../icons";
import { Menu, MenuLinkItem, MenuSeparator } from "../ui/Menu";
import { useTooltip } from "../ui/Tooltip";
import { NESTED_FOCUS_CLASS, cx } from "../ui/cx";

/** Where the Querydown language is documented: every Querydown input's ⋮ menu
 * links here, and so does the filter strategy menu. */
export const QUERYDOWN_DOCS_URL = "https://querydown.org/docs/language";

/** The ⋮ set inside a Querydown editor, at its top right, opening a menu of
 * what can be done to the text — the builder's Clear and Save as preset, a
 * field query's or the record picker's Restore default — and, last, a link to
 * the Querydown syntax docs. Every Querydown editor has one, so the link is
 * always a click away from where Querydown is written.
 *
 * `children` are the rows above the link, and there may be none: an editor
 * may have nothing else to offer. `querydown` false leaves the link out, for an
 * input whose text is basic text just now, which then needs some `children`.
 *
 * It sits over the editor, so whatever holds the two is `relative`, and the
 * editor leaves it room (`trailingSpace`) — unless `inline`, for an editor
 * whose caller already lays controls over its right end (the global search's
 * spinner and clear ×), which puts this among them. */
export default function InputActionsMenu(props: {
  children?: ReactNode;
  querydown?: boolean;
  inline?: boolean;
}): JSX.Element {
  const menuTip = useTooltip({ label: "Input options" });
  const docs = props.querydown ?? true;
  // Rows left out with `cond && <Row />` are no rows.
  const rows = Children.toArray(props.children).length > 0;
  return (
    <div className={props.inline ? "flex" : "absolute top-0.5 right-0.5"}>
      <Menu
        align="end"
        width="190px"
        trigger={(api) => (
          <button
            type="button"
            {...menuTip.triggerProps}
            className={cx(
              "text-ink-weak hover:text-ink flex size-[22px] items-center justify-center rounded",
              NESTED_FOCUS_CLASS,
            )}
            onClick={() => api.toggle()}
          >
            <Icons.More className="size-4" />
          </button>
        )}
      >
        {props.children}
        {docs && rows && <MenuSeparator />}
        {docs && (
          <MenuLinkItem
            icon={Icons.Docs}
            label="Querydown syntax docs"
            href={QUERYDOWN_DOCS_URL}
          />
        )}
      </Menu>
      {menuTip.tooltip}
    </div>
  );
}
