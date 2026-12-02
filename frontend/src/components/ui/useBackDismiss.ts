import { useEffect, useRef } from "react";
import { backDismissal } from "../../state/backDismiss";

/** Lets the system "Back" (Android's back swipe, iOS Safari's edge swipe) close
 * the modal this is called from, for as long as it's mounted, by calling
 * `onClose` — the same thing its × does. See `state/backDismiss.ts`. */
export function useBackDismiss(onClose: () => void): void {
  const latest = useRef(onClose);
  useEffect(() => {
    latest.current = onClose;
  }, [onClose]);
  useEffect(() => backDismissal()?.register(() => latest.current()), []);
}
