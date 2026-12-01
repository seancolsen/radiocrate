import type { JSX } from "react";
import { ratingLabel } from "../query/ratings";
import { selectRatings, selectRatingsLoading } from "../stores/app";
import { useApp, useAppActions } from "../stores/react";
import { Modal } from "./ui/Modal";

/** How many tracks the dialog rates, as it says it. */
function tracksLabel(n: number): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? "track" : "tracks"}`;
}

/** The "Rate…" dialog, raised by a track's "Rate" action wherever it's
 * offered: the rating vocabulary, lowest value first, one button each.
 * Clicking one gives every track the dialog is on that rating and closes it;
 * Escape, a click outside, or the × closes it rating nothing.
 *
 * The vocabulary loads the first time the dialog opens (`requestRate`), so it
 * can still be on its way. */
export default function RateModal(): JSX.Element | null {
  const pending = useApp((s) => s.pendingRate);
  const { cancelRate } = useAppActions();
  if (!pending) return null;
  return (
    <Modal
      title="Rate"
      subtitle={tracksLabel(pending.records.length)}
      onClose={cancelRate}
      width="320px"
    >
      <RatingList />
    </Modal>
  );
}

function RatingList(): JSX.Element {
  const ratings = useApp(selectRatings);
  const loading = useApp(selectRatingsLoading);
  const { confirmRate } = useAppActions();
  if (ratings.length === 0) {
    return (
      <p className="text-ink-weak px-3 py-1 text-sm">
        {loading ? "Loading…" : "No ratings"}
      </p>
    );
  }
  return (
    <div
      role="group"
      aria-label="Ratings"
      className="border-edge flex flex-col rounded-md border py-1"
    >
      {ratings.map((rating) => (
        <button
          key={rating.id}
          type="button"
          className="text-ink hover:bg-hover focus-visible:bg-hover flex h-[30px] items-center px-3 text-left text-sm outline-none"
          onClick={() => confirmRate(rating.id)}
        >
          <span className="min-w-0 truncate">{ratingLabel(rating)}</span>
        </button>
      ))}
    </div>
  );
}
