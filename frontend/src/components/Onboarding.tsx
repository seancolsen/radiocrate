import { useEffect, useState, type JSX, type ReactNode } from "react";
import type { AppCollection, ScanPhase, ScanProgress } from "api-client";
import { Icons, type IconComponent } from "../icons";
import {
  formatElapsed,
  formatRemaining,
  scanFraction,
  scanPhases,
  scanRemainingMs,
} from "../state/scanProgress";
import type { ThemePref } from "../stores/app";
import {
  useApp,
  useAppActions,
  useUpdate,
  useUpdateActions,
} from "../stores/react";
import { Checkbox } from "./ui/Checkbox";
import { cx } from "./ui/cx";

// The page a new collection opens to, in place of the app: a welcome, where
// the collection and its library live, and the first scan, which it starts and
// follows to the end. See `stores/app/onboarding.ts`.

const THEME_OPTIONS: { pref: ThemePref; label: string; icon: IconComponent }[] =
  [
    { pref: "light", label: "Light", icon: Icons.LightMode },
    { pref: "dark", label: "Dark", icon: Icons.DarkMode },
    { pref: "system", label: "System", icon: Icons.SystemTheme },
  ];

const PRIMARY_BUTTON =
  "control bg-accent text-panel flex w-full items-center justify-center gap-2 rounded-md py-1.5 font-medium hover:brightness-110 disabled:opacity-40";

function count(n: number): string {
  return n.toLocaleString("en-US");
}

function plural(n: number, one: string, many: string): string {
  return `${count(n)} ${n === 1 ? one : many}`;
}

/** Light, dark or the system's: a row of three, the theme in force pressed. */
export function ThemePicker(props: {
  theme: ThemePref;
  onChange: (theme: ThemePref) => void;
}): JSX.Element {
  return (
    <div
      role="radiogroup"
      aria-label="Theme"
      className="border-edge flex rounded-md border p-0.5"
    >
      {THEME_OPTIONS.map(({ pref, label, icon: Icon }) => (
        <button
          key={pref}
          type="button"
          role="radio"
          aria-checked={props.theme === pref}
          className={cx(
            "flex items-center gap-1.5 rounded px-2 py-0.5 text-sm",
            props.theme === pref
              ? "bg-hover text-ink"
              : "text-ink-weak hover:text-ink",
          )}
          onClick={() => props.onChange(pref)}
        >
          <Icon className="size-4" />
          {label}
        </button>
      ))}
    </div>
  );
}

/** One of the places the page names: a folder on the server, and a word on
 * how to change it. */
function Place(props: {
  icon: IconComponent;
  title: string;
  path: string;
  children: ReactNode;
}): JSX.Element {
  const Icon = props.icon;
  return (
    <div className="flex gap-3">
      <Icon className="text-ink-weak mt-0.5 size-5 shrink-0" />
      <div className="flex min-w-0 flex-col gap-1">
        <h2 className="text-ink text-sm font-medium">{props.title}</h2>
        <p
          className="text-ink bg-panel border-edge rounded border px-2 py-1 font-mono text-xs break-all"
          data-testid={`onboarding-${props.title.toLowerCase().replace(/\W+/g, "-")}`}
        >
          {props.path}
        </p>
        <p className="text-ink-weak text-xs">{props.children}</p>
      </div>
    </div>
  );
}

function Code(props: { children: ReactNode }): JSX.Element {
  return (
    <code className="bg-hover text-ink rounded px-1 font-mono whitespace-nowrap">
      {props.children}
    </code>
  );
}

/** Before the scan: where things are, the one choice, and the button. */
function ScanSetup(props: {
  collection: AppCollection;
  findCovers: boolean;
  onFindCovers: (find: boolean) => void;
  onScan: () => void;
}): JSX.Element {
  return (
    <>
      <div className="flex flex-col gap-4 p-5">
        <Place
          icon={Icons.Folder}
          title="Music collection"
          path={props.collection.path}
        >
          The folder RadioCrate scans for audio files. The scan only reads them.
          To use a different folder, restart RadioCrate with its path.
        </Place>
        <Place
          icon={Icons.Schema}
          title="Library data"
          path={props.collection.dbDir}
        >
          RadioCrate creates this folder for its database, album covers and
          attachments. To keep them somewhere else, restart RadioCrate with{" "}
          <Code>--db-dir &lt;folder&gt;</Code>.
        </Place>
      </div>
      <div className="border-edge flex flex-col gap-4 border-t p-5">
        <Checkbox
          checked={props.findCovers}
          label="Find album covers"
          description="Look for each album's cover in its folder and in its tracks' tags."
          onChange={props.onFindCovers}
        />
        <button type="button" className={PRIMARY_BUTTON} onClick={props.onScan}>
          <Icons.AudioFile className="size-4" />
          Scan collection
        </button>
      </div>
    </>
  );
}

const PHASE_LABELS: Record<ScanPhase, string> = {
  finding: "Finding audio files",
  reading: "Reading files",
  covers: "Finding album covers",
  saving: "Saving your library",
};

/** What a phase has done, as its row says it. */
function phaseDetail(
  phase: ScanPhase,
  progress: ScanProgress,
  status: "done" | "current" | "pending",
): string | null {
  if (status === "pending") return null;
  if (status === "done") {
    if (phase === "finding" && progress.files !== null)
      return `${count(progress.files)} found`;
    if (phase === "reading" && progress.files !== null)
      return `${count(progress.files)} read`;
    return null;
  }
  switch (phase) {
    case "finding":
      return `${count(progress.done)} so far`;
    case "reading":
    case "covers":
      return progress.total === null
        ? null
        : `${count(progress.done)} of ${count(progress.total)}`;
    case "saving":
      return null;
  }
}

function StepIcon(props: {
  status: "done" | "current" | "pending";
}): JSX.Element {
  switch (props.status) {
    case "done":
      return (
        <span className="bg-accent text-panel flex size-5 items-center justify-center rounded-full">
          <Icons.Check className="size-3.5" />
        </span>
      );
    case "current":
      return (
        <span className="text-accent flex size-5 items-center justify-center">
          <Icons.Spinner className="size-4" />
        </span>
      );
    case "pending":
      return (
        <span className="flex size-5 items-center justify-center">
          <span className="border-edge size-3 rounded-full border-2" />
        </span>
      );
  }
}

/** The scan under way: a bar for the whole of it, how long it has to go, and
 * a row for each phase. `progress` is null while the scan is being asked for. */
export function ScanProgressPanel(props: {
  progress: ScanProgress | null;
}): JSX.Element {
  const progress = props.progress;
  const fraction = progress ? scanFraction(progress) : 0;
  const remaining = progress ? scanRemainingMs(progress) : null;
  const percent = Math.floor(fraction * 100);
  const phases = scanPhases(progress?.covers ?? true);
  const current = progress?.phase ?? null;
  const currentIndex = current === null ? -1 : phases.indexOf(current);
  const estimate =
    progress?.phase === "saving"
      ? "Almost done"
      : remaining === null
        ? "Estimating time left…"
        : formatRemaining(remaining);
  return (
    <div className="flex flex-col gap-5 p-5">
      <div className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-4">
          <h2 className="text-ink font-medium">Scanning your collection</h2>
          <span className="text-ink-weak font-mono text-xs tabular-nums">
            {formatElapsed(progress?.elapsedMs ?? 0)}
          </span>
        </div>
        <div
          role="progressbar"
          aria-label="Scan progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-valuetext={`${percent}%, ${estimate}`}
          className="bg-edge h-2 overflow-hidden rounded-full"
        >
          <div
            className="bg-accent h-full rounded-full transition-[width] duration-500 ease-linear"
            style={{ width: `${fraction * 100}%` }}
          />
        </div>
        <div className="text-ink-weak flex justify-between gap-4 text-xs tabular-nums">
          <span>{percent}%</span>
          <span>{estimate}</span>
        </div>
      </div>
      <ol className="flex flex-col gap-2.5">
        {phases.map((phase, i) => {
          const status =
            i < currentIndex
              ? "done"
              : i === currentIndex
                ? "current"
                : "pending";
          const detail = progress ? phaseDetail(phase, progress, status) : null;
          return (
            <li key={phase} className="flex items-center gap-3 text-sm">
              <StepIcon status={status} />
              <span
                className={cx(
                  "flex-1",
                  status === "pending" ? "text-ink-weak" : "text-ink",
                )}
              >
                {PHASE_LABELS[phase]}
              </span>
              {detail !== null && (
                <span className="text-ink-weak text-xs tabular-nums">
                  {detail}
                </span>
              )}
            </li>
          );
        })}
      </ol>
      <p className="text-ink-weak text-xs">
        You can leave this page open in the background. The scan carries on if
        you close it, and this page picks it up again when you come back.
      </p>
    </div>
  );
}

/** The scan's over: what it found, and the way into the app. */
function ScanDone(props: {
  progress: ScanProgress;
  collection: AppCollection;
  onOpen: () => void;
}): JSX.Element {
  const tracks = props.progress.newTracks ?? 0;
  const albums = props.progress.newAlbums ?? 0;
  const took = formatElapsed(props.progress.elapsedMs);
  return (
    <div className="flex flex-col items-center gap-4 p-6 text-center">
      <span className="bg-accent text-panel flex size-10 items-center justify-center rounded-full">
        <Icons.Check className="size-6" />
      </span>
      <div className="flex flex-col gap-1">
        <h2 className="text-ink text-lg font-medium">
          {tracks === 0 ? "No music found" : "Your library is ready"}
        </h2>
        <p className="text-ink-weak text-sm">
          {tracks === 0 ? (
            <>
              The scan found no audio files in{" "}
              <span className="font-mono break-all">
                {props.collection.path}
              </span>
              . To scan another folder, restart RadioCrate with its path.
            </>
          ) : (
            `${plural(tracks, "track", "tracks")} in ${plural(albums, "album", "albums")}, scanned in ${took}.`
          )}
        </p>
      </div>
      <button
        type="button"
        className={cx(PRIMARY_BUTTON, "max-w-64")}
        onClick={props.onOpen}
      >
        Open your library
      </button>
    </div>
  );
}

function ScanFailed(props: {
  error: string;
  onRetry: () => void;
}): JSX.Element {
  return (
    <div className="flex flex-col gap-4 p-5">
      <div className="flex flex-col gap-1">
        <h2 className="text-danger font-medium">The scan didn't finish</h2>
        <p className="text-ink-weak text-sm">
          The server&apos;s log may say more.
        </p>
      </div>
      <p className="text-ink bg-panel border-edge rounded border px-2 py-1 font-mono text-xs break-words">
        {props.error}
      </p>
      <button type="button" className={PRIMARY_BUTTON} onClick={props.onRetry}>
        Try again
      </button>
    </div>
  );
}

/** The onboarding page's column: the welcome, the scan, and the theme. */
export function OnboardingPage(props: {
  collection: AppCollection;
}): JSX.Element {
  const theme = useApp((s) => s.theme);
  const scan = useApp((s) => s.firstScan);
  const version = useUpdate((s) => s.version);
  const actions = useAppActions();
  const updateActions = useUpdateActions();
  const [findCovers, setFindCovers] = useState(true);

  useEffect(() => {
    // For the version, which `app.version` answers.
    void updateActions.checkForUpdate();
  }, [updateActions]);

  const progress = scan.progress;
  let body: JSX.Element;
  if (progress?.state === "done") {
    body = (
      <ScanDone
        progress={progress}
        collection={props.collection}
        onOpen={() => actions.finishOnboarding()}
      />
    );
  } else if (scan.starting || progress?.state === "running") {
    body = <ScanProgressPanel progress={progress} />;
  } else if (scan.error !== null) {
    body = (
      <ScanFailed
        error={scan.error}
        onRetry={() => void actions.startFirstScan(findCovers)}
      />
    );
  } else {
    body = (
      <ScanSetup
        collection={props.collection}
        findCovers={findCovers}
        onFindCovers={setFindCovers}
        onScan={() => void actions.startFirstScan(findCovers)}
      />
    );
  }

  return (
    <main className="mx-auto flex min-h-full w-full max-w-lg flex-col gap-8 px-4 py-10 sm:py-16">
      <header className="flex shrink-0 flex-col items-center gap-3 text-center">
        <img src="/icons/logo.svg" alt="" className="size-24" />
        <div className="flex flex-col gap-1">
          <h1 className="text-ink text-2xl font-semibold">
            Welcome to RadioCrate
          </h1>
          <p className="text-ink-weak text-xs" data-testid="onboarding-version">
            {version ? `Version ${version.serverVersion}` : " "}
          </p>
        </div>
        <p className="text-ink max-w-md text-sm">
          Let&rsquo;s bring in your music. RadioCrate scans your collection once
          to build a library you can search, sort and play, and you can scan it
          again from Settings whenever it changes.
        </p>
      </header>

      <section
        aria-label="First scan"
        className="bg-sheet border-edge shrink-0 overflow-hidden rounded-lg border"
      >
        {body}
      </section>

      <footer className="mt-auto flex flex-wrap items-center justify-center gap-3">
        <span className="text-ink-weak text-sm">Theme</span>
        <ThemePicker
          theme={theme}
          onChange={(pref) => actions.setTheme(pref)}
        />
      </footer>
    </main>
  );
}

/** The onboarding page, whole: shown instead of the app while the server's
 * collection has never been scanned. */
export default function Onboarding(props: {
  collection: AppCollection;
}): JSX.Element {
  return (
    <div
      className="bg-panel fixed inset-0 overflow-y-auto"
      style={{
        paddingTop: "env(safe-area-inset-top)",
        paddingRight: "env(safe-area-inset-right)",
        paddingBottom: "env(safe-area-inset-bottom)",
        paddingLeft: "env(safe-area-inset-left)",
      }}
    >
      <OnboardingPage collection={props.collection} />
    </div>
  );
}
