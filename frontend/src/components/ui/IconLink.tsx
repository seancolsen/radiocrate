import type { JSX } from "react";
import type { IconComponent } from "../../icons";
import { useTooltip } from "./Tooltip";
import { cx } from "./cx";

/** A link that looks and names itself as an `IconButton` does: a frameless
 * icon, gray until hovered, with a tooltip that is also its `aria-label`. For
 * an action that is a navigation the browser should do itself — a download,
 * or a page opened in a tab of its own — which a `<button>` can't be.
 *
 * `tabIndex={-1}` marks it a control *on* another item, as for `IconButton`. */
export default function IconLink(props: {
  icon: IconComponent;
  /** The link's name: its tooltip and its `aria-label`. */
  label: string;
  href: string;
  /** Downloads what the link points at rather than showing it. */
  download?: boolean;
  /** Opens it in a new tab. */
  newTab?: boolean;
  size?: "sm" | "md";
  tabIndex?: number;
}): JSX.Element {
  const Icon = props.icon;
  const { triggerProps, tooltip } = useTooltip({ label: props.label });
  return (
    <>
      <a
        {...triggerProps}
        href={props.href}
        download={props.download ? "" : undefined}
        target={props.newTab ? "_blank" : undefined}
        rel={props.newTab ? "noopener noreferrer" : undefined}
        tabIndex={props.tabIndex}
        className={cx(
          "text-ink-weak hover:text-ink flex shrink-0 items-center justify-center rounded",
          props.size === "sm" ? "size-5" : "size-[26px]",
        )}
        onMouseDown={(e) => props.tabIndex === -1 && e.preventDefault()}
      >
        <Icon className="size-4" />
      </a>
      {tooltip}
    </>
  );
}
