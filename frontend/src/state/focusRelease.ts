/** Letting go of keyboard focus on purpose, so nothing hands it straight back.
 *
 * Some commands give the keyboard to something that can't hold DOM focus — the
 * result rows are a canvas, reached by the global key pass once no element
 * claims the keys — so they release focus by blurring whatever has it. A modal
 * surface closing at the same moment (the command palette that ran the
 * command) would otherwise put focus back where it was before it opened
 * (`useFocusTrap`), undoing the release. A released focus stays released until
 * something takes focus again. */

let released = false;
let listening = false;

const onFocusIn = () => {
  released = false;
  listening = false;
  document.removeEventListener("focusin", onFocusIn, true);
};

/** Blurs whatever holds focus, and marks the focus as released until the next
 * element takes it. */
export function releaseFocus(): void {
  if (typeof document === "undefined") return;
  if (document.activeElement instanceof HTMLElement) {
    document.activeElement.blur();
  }
  released = true;
  if (!listening) {
    listening = true;
    document.addEventListener("focusin", onFocusIn, true);
  }
}

/** Whether focus was released on purpose and nothing has taken it since. */
export function focusReleased(): boolean {
  return released;
}
