import { useEffect, useState, type JSX } from "react";
import type { AppVersion } from "api-client";
import {
  useApp,
  useAppActions,
  useUpdate,
  useUpdateActions,
} from "../stores/react";
import { clientBuildId } from "../stores/update";
import { DEV_BUILD_ID, isClientStale } from "../state/updatePolicy";
import { Icons } from "../icons";
import { Modal } from "./ui/Modal";

/** One label/value row of the version table. */
function Row(props: { label: string; value: string }): JSX.Element {
  return (
    <>
      <dt className="text-ink-weak text-sm">{props.label}</dt>
      <dd className="text-ink font-mono text-xs break-all">{props.value}</dd>
    </>
  );
}

/** What the panel says about the two build ids — the whole point of showing
 * them. Kept as its own component so the wording for "no answer yet" and for a
 * dev server (which has no embedded client to compare against, so staleness is
 * unanswerable rather than false) sit next to each other. */
function VersionVerdict(props: {
  clientBuildId: string;
  version: AppVersion | undefined;
  checking: boolean;
}): JSX.Element {
  if (!props.version) {
    return (
      <p className="text-ink-weak mt-3 text-sm">
        {props.checking ? "Checking…" : "Couldn’t reach the server."}
      </p>
    );
  }
  if (props.version.buildId !== DEV_BUILD_ID) {
    if (isClientStale(props.clientBuildId, props.version.buildId)) {
      return (
        <p className="text-danger mt-3 text-sm font-medium">
          This client didn’t come from the server that’s running. Reload to get
          the current one.
        </p>
      );
    }
    return (
      <p className="text-ink-weak mt-3 text-sm">This client is up to date.</p>
    );
  }
  return (
    <p className="text-ink-weak mt-3 text-sm">
      Development server — it serves no embedded client, so there is nothing to
      compare against.
    </p>
  );
}

/** The About dialog: which client this is, which binary is serving it, and
 * whether those two agree — the first thing to look at when a client seems
 * stuck on an old build. Takes its values as props (rather than reading the
 * update controller) so the visual harness can pin them; {@link AboutModal} is
 * the wired version.
 *
 * "Reload fresh copy" is the escape hatch: it drops the service worker and its
 * caches and reloads. The name is deliberate — it touches nothing on the server
 * and no user data, and a name like "Reset app data" would stop anyone from
 * pressing it. It still confirms, because it stops playback and drops unsaved
 * record edits, and a click here can be exploratory. */
export function AboutDialog(props: {
  clientBuildId: string;
  version: AppVersion | undefined;
  checking?: boolean;
  onCheck: () => void;
  onReloadFresh: () => void;
  /** Opens the Logging page. It lives here rather than in the Settings menu
   * because it's for people chasing a problem, not for everyday use. */
  onOpenLog: () => void;
  onClose: () => void;
}): JSX.Element {
  const [confirming, setConfirming] = useState(false);

  return (
    <Modal
      title="About RadioCrate"
      onClose={() => props.onClose()}
      width="420px"
      footer={
        confirming ? (
          <>
            {/* Backs out of the reload, not out of the dialog — which the ×
                is for — so it stands apart, at the far left. */}
            <button
              type="button"
              className="control text-ink hover:bg-hover mr-auto rounded-md"
              onClick={() => setConfirming(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="control bg-accent text-panel rounded-md"
              onClick={() => props.onReloadFresh()}
            >
              Reload fresh copy
            </button>
          </>
        ) : (
          <>
            {/* For people chasing a problem: kept apart, at the far left. */}
            <button
              type="button"
              className="control text-ink hover:bg-hover mr-auto inline-flex items-center gap-1.5 rounded-md"
              onClick={() => props.onOpenLog()}
            >
              <Icons.Log className="size-4" aria-hidden />
              Logging
            </button>
            <button
              type="button"
              className="control text-ink hover:bg-hover rounded-md"
              onClick={() => setConfirming(true)}
            >
              Reload fresh copy
            </button>
            <button
              type="button"
              disabled={props.checking ?? false}
              className="control text-ink hover:bg-hover rounded-md disabled:opacity-40"
              onClick={() => props.onCheck()}
            >
              Check for updates
            </button>
          </>
        )
      }
    >
      <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-1">
        <Row
          label="Server version"
          value={props.version?.serverVersion ?? "—"}
        />
        <Row label="Server build" value={props.version?.buildId ?? "—"} />
        <Row label="This client" value={props.clientBuildId} />
      </dl>
      <VersionVerdict
        clientBuildId={props.clientBuildId}
        version={props.version}
        checking={props.checking ?? false}
      />
      {confirming && (
        <p className="text-ink mt-4 text-sm">
          Download the app again from the server?{" "}
          <span className="text-ink-weak">
            Nothing on the server changes, and no settings or open tabs are lost
            — but playback stops and unsaved record edits are discarded.
          </span>
        </p>
      )}
    </Modal>
  );
}

/** The About dialog wired to the update controller and the store's open flag —
 * raised by the Settings menu and by the `app.check_for_updates` command.
 *
 * Opening it runs a check, so the ids on screen are the current answer rather
 * than whatever the last foreground check left behind; the button re-runs the
 * same thing on demand. */
function AboutModalBody(): JSX.Element {
  const version = useUpdate((s) => s.version);
  const updateActions = useUpdateActions();
  const appActions = useAppActions();
  // Starts `true`: the dialog runs its check immediately on mount (see the
  // effect below), so there's never a moment where `checking` is `false` and
  // the mount check hasn't happened yet. Kept `true` (never flipped back
  // *within* the mount effect's own synchronous body — only in the `.then`
  // below, and in `check`'s event-handler use) so nothing here calls
  // `setState` synchronously inside an effect.
  const [checking, setChecking] = useState(true);

  const check = async () => {
    setChecking(true);
    try {
      await updateActions.checkForUpdate();
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    // Checks once, on mount. Calls the action directly rather than through
    // `check()`
    // (which sets `checking` back to `true` synchronously — redundant here
    // since the initializer above already did, and it would otherwise read
    // as a synchronous `setState` inside an effect body).
    void updateActions.checkForUpdate().finally(() => setChecking(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <AboutDialog
      clientBuildId={clientBuildId()}
      version={version}
      checking={checking}
      onCheck={() => void check()}
      onReloadFresh={() => void updateActions.resetAppData()}
      onOpenLog={() => {
        appActions.closeAbout();
        appActions.openLogTab();
      }}
      onClose={() => appActions.closeAbout()}
    />
  );
}

/** The About dialog's mount point: an app-wide overlay, like the command
 * palette. */
export default function AboutModal(): JSX.Element | null {
  const aboutOpen = useApp((s) => s.aboutOpen);
  return aboutOpen ? <AboutModalBody /> : null;
}
