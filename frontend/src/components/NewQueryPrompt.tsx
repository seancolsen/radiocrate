import type { JSX } from "react";
import { pluralOrRaw } from "../query/entityNames";
import { selectPageBase } from "../stores/app";
import { useApp, useAppActions } from "../stores/react";

/** What a new query shows where its rows would be, until the user touches it
 * (`QueryTab.pristine`): a "Show all tracks" button — named for the query's
 * base table — for when every row of the base is what's wanted after all.
 * Picking another base, in the wrench menu's "Base ▸", touches it too. */
export default function NewQueryPrompt(props: { tabId: string }): JSX.Element {
  const { runQuery } = useAppActions();
  const base = useApp((s) => selectPageBase(s, props.tabId));

  return (
    <div
      data-testid="new-query-prompt"
      className="bg-panel flex min-h-0 flex-1 flex-col items-center overflow-auto px-4 pt-10"
    >
      <button
        type="button"
        className="control text-ink border-edge hover:bg-hover rounded-md"
        onClick={() => runQuery(props.tabId)}
      >
        {base === "" ? "Show all results" : `Show all ${pluralOrRaw(base)}`}
      </button>
    </div>
  );
}
