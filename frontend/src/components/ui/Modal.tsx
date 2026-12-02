import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { JSX, ReactNode } from "react";
import { Icons } from "../../icons";
import { cx } from "./cx";
import IconButton from "./IconButton";
import { useBackDismiss } from "./useBackDismiss";
import { useFocusTrap } from "./useFocusTrap";

/** A centered modal dialog over a dimming scrim: a title row, with the ×
 * that closes it at its far right, over `children`, over the `footer`. Closes
 * on the ×, on a scrim click, and on an Escape nothing inside it has already
 * used (as a Querydown editor does, closing its completion popup), and on the
 * system "Back" (`useBackDismiss`), Android's back swipe. Tab is kept
 * within it (`useFocusTrap`). Rendered through a portal so it escapes the
 * toolbar's stacking/overflow context.
 *
 * It never grows past the viewport. The title row and the footer always show;
 * `children` scroll between them when there's more than fits, shaded at the
 * edge where more is scrolled out of view.
 *
 * The × is the way out, so a dialog has no Close or Cancel button that does
 * what it does. A Cancel that does something else (backs out of a step inside
 * the dialog, say) goes at the far left of the footer, apart from the buttons
 * that go ahead. */
export function Modal(props: {
  /** What the dialog is, in its title row. It names the dialog, too. */
  title: ReactNode;
  /** A line under the title, a little quieter. */
  subtitle?: ReactNode;
  /** The ×'s name: "Close" unless the dialog wants a more specific one. */
  closeLabel?: string;
  onClose: () => void;
  children: ReactNode;
  /** The row under the body, always on screen: the dialog's buttons. Laid
   * out as a row, right-aligned; a part that wants the left edge takes
   * `mr-auto`. */
  footer?: ReactNode;
  width?: string;
}): JSX.Element {
  const { onClose, children, width } = props;
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef);
  useBackDismiss(onClose);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
      <div
        className="absolute inset-0 bg-black/40"
        aria-hidden="true"
        onClick={() => onClose()}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="bg-panel border-edge relative z-10 flex max-h-full max-w-full flex-col rounded-lg border shadow-2xl outline-none"
        style={{ width: width ?? "320px" }}
      >
        <div className="flex shrink-0 items-start gap-2 px-4 pt-4 pb-3">
          <div className="min-w-0 flex-1">
            <h2
              id={titleId}
              className="text-ink flex min-h-[26px] items-center text-base font-semibold break-words"
            >
              {props.title}
            </h2>
            {props.subtitle !== undefined && (
              <p className="text-ink-weak text-sm">{props.subtitle}</p>
            )}
          </div>
          <IconButton
            icon={Icons.Close}
            label={props.closeLabel ?? "Close"}
            onClick={() => onClose()}
          />
        </div>
        <ModalBody last={props.footer === undefined}>{children}</ModalBody>
        {props.footer !== undefined && (
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 px-4 pt-4 pb-4">
            {props.footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

/** The dialog's body: what scrolls when the dialog is as tall as the viewport
 * lets it be, with a shade along the top while some of it is scrolled up out
 * of view, and along the bottom while some is still below. `last` is a body
 * with no footer under it, which keeps the dialog's padding below itself. */
function ModalBody(props: { last: boolean; children: ReactNode }): JSX.Element {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ above: false, below: false });

  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const content = contentRef.current;
    if (!scroller || !content) return;
    const measure = () => {
      const { scrollTop, scrollHeight, clientHeight } = scroller;
      // A pixel's slack: zoomed layouts scroll to fractional offsets that
      // never quite reach the end.
      const above = scrollTop > 1;
      const below = scrollTop + clientHeight < scrollHeight - 1;
      setMore((m) =>
        m.above === above && m.below === below ? m : { above, below },
      );
    };
    measure();
    scroller.addEventListener("scroll", measure, { passive: true });
    // The body's content changes size as it loads or a section opens, and
    // the scroller as the window does.
    const ro = new ResizeObserver(measure);
    ro.observe(scroller);
    ro.observe(content);
    return () => {
      scroller.removeEventListener("scroll", measure);
      ro.disconnect();
    };
  }, []);

  return (
    <div className="relative flex min-h-0 flex-col">
      <div
        ref={scrollerRef}
        data-testid="modal-body"
        className="min-h-0 overflow-y-auto overscroll-contain"
      >
        <div ref={contentRef} className={cx("px-4", props.last && "pb-4")}>
          {props.children}
        </div>
      </div>
      <ScrollShade edge="top" shown={more.above} />
      <ScrollShade edge="bottom" shown={more.below} />
    </div>
  );
}

/** The shade along one edge of a scrolled body, with a hairline at the edge
 * itself: where it meets the title row or the footer. */
function ScrollShade(props: {
  edge: "top" | "bottom";
  shown: boolean;
}): JSX.Element {
  const top = props.edge === "top";
  return (
    <div
      aria-hidden="true"
      className={cx(
        "from-scroll-shadow border-edge pointer-events-none absolute inset-x-0 h-3 to-transparent transition-opacity duration-150",
        top
          ? "top-0 border-t bg-linear-to-b"
          : "bottom-0 border-b bg-linear-to-t",
        props.shown ? "opacity-100" : "opacity-0",
      )}
    />
  );
}
