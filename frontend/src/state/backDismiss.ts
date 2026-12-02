/** Closing modals with the system "Back": Android's back swipe or button, iOS
 * Safari's edge swipe, a mouse's back button. Each of those pops the browser's
 * history, so while modals are open the history holds one entry of ours for
 * each of them, at the page's own URL. "Back" pops one, and the modal on top
 * closes, instead of the app being left. A modal closed any other way (its ×,
 * Escape, the scrim) takes its entry back off the history, so the history
 * never fills up with entries that do nothing.
 *
 * The bookkeeping is batched to the end of the task (`schedule`): a modal
 * that closes as another opens, or StrictMode's mount-unmount-mount, nets out
 * to no traversal at all. And while a traversal of ours is under way, nothing
 * is pushed, since a push then could be swept up in it. */

/** What the manager does to the browser's history (injected, so it's testable
 * without one). */
export interface HistoryPort {
  /** Adds an entry at the current URL. */
  push(): void;
  /** Goes back `n` entries; a `popstate` follows, later. */
  back(n: number): void;
  /** Calls `listener` on every `popstate`. */
  onPop(listener: () => void): void;
  /** Runs `task` once the current task is done. */
  schedule(task: () => void): void;
}

export interface BackDismissal {
  /** Registers an open modal, which "Back" closes through `close` (and which,
   * if it opened over others, closes before them). Returns its unregistration,
   * for when it closes. */
  register(close: () => void): () => void;
}

export function createBackDismissal(port: HistoryPort): BackDismissal {
  /** The open modals, the last on top. */
  const stack: { close: () => void }[] = [];
  /** How many of our entries the history holds above the page's own. */
  let pushed = 0;
  /** A traversal of ours under way, whose `popstate` hasn't come yet. */
  let unwinding = false;
  let scheduled = false;

  const reconcile = () => {
    scheduled = false;
    if (unwinding) return;
    if (pushed > stack.length) {
      const n = pushed - stack.length;
      pushed = stack.length;
      unwinding = true;
      port.back(n);
    } else {
      for (; pushed < stack.length; pushed++) port.push();
    }
  };
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    port.schedule(reconcile);
  };

  port.onPop(() => {
    if (unwinding) {
      // Ours, landing. Anything that changed while it was under way is
      // caught up with now.
      unwinding = false;
      schedule();
      return;
    }
    // Not one of ours to answer (a "Back" with no modal open, or a forward
    // onto an entry a modal left behind).
    if (pushed === 0) return;
    pushed--;
    stack[stack.length - 1]?.close();
    // A modal that didn't close after all gets its entry back.
    schedule();
  });

  return {
    register(close) {
      const entry = { close };
      stack.push(entry);
      schedule();
      return () => {
        const at = stack.indexOf(entry);
        if (at !== -1) stack.splice(at, 1);
        schedule();
      };
    },
  };
}

let shared: BackDismissal | undefined;

/** The page's one manager, over `window.history`; `undefined` where there's no
 * window. */
export function backDismissal(): BackDismissal | undefined {
  if (typeof window === "undefined") return undefined;
  shared ??= createBackDismissal({
    push: () => window.history.pushState({ radiocrateModal: true }, ""),
    back: (n) => window.history.go(-n),
    onPop: (listener) => window.addEventListener("popstate", listener),
    schedule: (task) => queueMicrotask(task),
  });
  return shared;
}
