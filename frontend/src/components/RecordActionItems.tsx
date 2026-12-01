import { useMemo, type JSX } from "react";
import { Icons } from "../icons";
import {
  actionCommand,
  actionLabel,
  type ActionListing,
  type ActionSituation,
  type OfferedAction,
} from "../record/actions";
import { useApp, useAppActions } from "../stores/react";
import { MenuItem, MenuSeparator } from "./ui/Menu";

/** The menu entries for the actions offered on some records
 * (`record/actions.ts`): the custom actions, then a separator, then the common
 * ones. Every menu offering actions renders this, so the same records are
 * always offered the same actions, in the same order, under the same names.
 *
 * `separated` puts a separator above the entries too, for a menu with entries
 * of its own above them. */
export default function RecordActionItems(props: {
  listing: ActionListing;
  separated?: boolean;
}): JSX.Element | null {
  const { listing } = props;
  const handlers = useAppActions();
  const queue = useApp((s) => s.queuedTracks);
  const situation = useMemo<ActionSituation>(
    () => ({ queued: queue.map((track) => track.id) }),
    [queue],
  );
  const entries = (offered: readonly OfferedAction[]) =>
    offered.flatMap(({ action, target }) => {
      const key = `${action.id}:${target.table}`;
      const label = actionLabel(action, target.table, listing.qualified);
      if (action.variants) {
        return action
          .variants(target, situation)
          .map((variant) => (
            <MenuItem
              key={`${key}:${variant.key}`}
              icon={Icons[variant.icon]}
              label={variant.label ?? label}
              command={actionCommand(variant.command, action, target)}
              danger={action.danger}
              onClick={() => variant.run(target, handlers)}
            />
          ));
      }
      return [
        <MenuItem
          key={key}
          icon={Icons[action.icon]}
          label={label}
          command={actionCommand(action.command, action, target)}
          danger={action.danger}
          onClick={() => action.run(target, handlers)}
        />,
      ];
    });
  const custom = entries(listing.custom);
  const common = entries(listing.common);
  if (custom.length === 0 && common.length === 0) return null;
  return (
    <>
      {props.separated && <MenuSeparator />}
      {custom}
      {custom.length > 0 && common.length > 0 && <MenuSeparator />}
      {common}
    </>
  );
}
