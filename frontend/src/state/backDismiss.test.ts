import { describe, expect, it, vi } from "vitest";
import { createBackDismissal, type HistoryPort } from "./backDismiss";

/** A history that counts entries above the page's own, with the microtask
 * queue and the `popstate`s it would see held until `flush`/`pop`. */
function fakeHistory() {
  let depth = 0;
  let tasks: (() => void)[] = [];
  let pops: (() => void) | undefined;
  /** Traversals asked for, whose `popstate` hasn't been delivered. */
  const pending: number[] = [];
  const port: HistoryPort = {
    push: () => {
      depth++;
    },
    back: (n) => pending.push(n),
    onPop: (listener) => {
      pops = listener;
    },
    schedule: (task) => tasks.push(task),
  };
  return {
    port,
    depth: () => depth,
    flush() {
      while (tasks.length > 0) {
        const now = tasks;
        tasks = [];
        now.forEach((t) => t());
      }
    },
    /** Delivers the traversals asked for. */
    land() {
      while (pending.length > 0) {
        depth -= pending.shift()!;
        pops?.();
        this.flush();
      }
    },
    /** The user's "Back". */
    back() {
      depth--;
      pops?.();
      this.flush();
    },
  };
}

describe("back dismissal", () => {
  it("pushes an entry per open modal, and Back closes the top one", () => {
    const h = fakeHistory();
    const bd = createBackDismissal(h.port);
    const closeA = vi.fn();
    const closeB = vi.fn();
    const offA = bd.register(closeA);
    const offB = bd.register(closeB);
    h.flush();
    expect(h.depth()).toBe(2);

    // B closes on Back, as its component unmounts.
    closeB.mockImplementation(() => offB());
    h.back();
    expect(closeB).toHaveBeenCalledTimes(1);
    expect(closeA).not.toHaveBeenCalled();
    expect(h.depth()).toBe(1);

    closeA.mockImplementation(() => offA());
    h.back();
    expect(closeA).toHaveBeenCalledTimes(1);
    expect(h.depth()).toBe(0);
  });

  it("takes a modal's entry back off when it closes another way", () => {
    const h = fakeHistory();
    const bd = createBackDismissal(h.port);
    const close = vi.fn();
    const off = bd.register(close);
    h.flush();
    expect(h.depth()).toBe(1);
    off();
    h.flush();
    h.land();
    expect(h.depth()).toBe(0);
    expect(close).not.toHaveBeenCalled();
  });

  it("nets a close-and-reopen in one task out to nothing", () => {
    const h = fakeHistory();
    const bd = createBackDismissal(h.port);
    const off = bd.register(() => {});
    h.flush();
    const push = vi.spyOn(h.port, "push");
    const back = vi.spyOn(h.port, "back");
    // StrictMode's unmount and remount.
    off();
    bd.register(() => {});
    h.flush();
    expect(push).not.toHaveBeenCalled();
    expect(back).not.toHaveBeenCalled();
    expect(h.depth()).toBe(1);
  });

  it("waits for its own traversal to land before pushing again", () => {
    const h = fakeHistory();
    const bd = createBackDismissal(h.port);
    const off = bd.register(() => {});
    h.flush();
    off();
    h.flush();
    // A new modal opens before the traversal has landed.
    const close = vi.fn();
    bd.register(close);
    h.flush();
    expect(h.depth()).toBe(1);
    h.land();
    expect(h.depth()).toBe(1);
    expect(close).not.toHaveBeenCalled();
  });

  it("gives a modal that stays open its entry back", () => {
    const h = fakeHistory();
    const bd = createBackDismissal(h.port);
    const close = vi.fn();
    bd.register(close);
    h.flush();
    h.back();
    expect(close).toHaveBeenCalledTimes(1);
    expect(h.depth()).toBe(1);
  });

  it("leaves a Back with no modal open alone", () => {
    const h = fakeHistory();
    createBackDismissal(h.port);
    const push = vi.spyOn(h.port, "push");
    h.back();
    expect(push).not.toHaveBeenCalled();
  });
});
