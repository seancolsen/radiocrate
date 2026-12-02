import type { ScanPhase, ScanProgress } from "api-client";

// How the onboarding page reads a scan's progress (`collection.scan_progress`):
// how far along the whole scan is, and how long it's likely to take yet.
//
// The server counts each phase in its own units (files found, files read,
// albums looked at), so the whole scan's progress is the phases' weighted
// sum. The weights are a guess at each phase's share of a first scan's time:
// reading the files is most of it, since every new file is hashed whole and
// its tags read; finding covers reads pictures and shrinks the large ones;
// finding the files and saving what was found are quick.

/** Each phase's share of a first scan, when it looks for covers. Without
 * covers, the others share theirs. */
const WEIGHTS: Record<ScanPhase, number> = {
  finding: 0.04,
  reading: 0.76,
  covers: 0.16,
  saving: 0.04,
};

/** The phases a scan goes through, in order. */
export function scanPhases(covers: boolean): ScanPhase[] {
  return covers
    ? ["finding", "reading", "covers", "saving"]
    : ["finding", "reading", "saving"];
}

function weight(phase: ScanPhase, covers: boolean): number {
  if (!covers && phase === "covers") return 0;
  const total = covers ? 1 : 1 - WEIGHTS.covers;
  return WEIGHTS[phase] / total;
}

/** How much of its phase the scan has done, 0 to 1, or `null` when the phase
 * has no total to measure against (finding the files, saving them). */
export function phaseFraction(progress: ScanProgress): number | null {
  if (progress.total === null) return null;
  if (progress.total === 0) return 1;
  return Math.min(1, progress.done / progress.total);
}

/** How much of the whole scan is done, 0 to 1. A phase without a total counts
 * as not begun: the bar waits at its start rather than guess. */
export function scanFraction(progress: ScanProgress): number {
  if (progress.state === "done") return 1;
  const phase = progress.phase;
  if (phase === null) return 0;
  let fraction = 0;
  for (const p of scanPhases(progress.covers)) {
    if (p === phase) break;
    fraction += weight(p, progress.covers);
  }
  return (
    fraction + weight(phase, progress.covers) * (phaseFraction(progress) ?? 0)
  );
}

/** How long the scan has to go, in milliseconds, or `null` while there's
 * nothing yet to estimate it from.
 *
 * It's measured from the phase under way, which has a total: how long its
 * units have taken so far gives how long the rest will, and the phases after
 * it are taken to last as long, against it, as their weights say. Finding the
 * files has no total, so there's no estimate until the reading starts; saving
 * has none either, and is short enough to call "almost done". */
export function scanRemainingMs(progress: ScanProgress): number | null {
  if (progress.state !== "running") return null;
  const phase = progress.phase;
  const fraction = phaseFraction(progress);
  if (phase === null || fraction === null) return null;
  // Too early to say: the first few files are no measure of the rest.
  if (fraction < 0.01 && progress.phaseElapsedMs < 2000) return null;
  if (fraction === 0) return null;
  const phaseTotal = progress.phaseElapsedMs / fraction;
  const phases = scanPhases(progress.covers);
  const later = phases
    .slice(phases.indexOf(phase) + 1)
    .reduce((sum, p) => sum + weight(p, progress.covers), 0);
  const ownWeight = weight(phase, progress.covers);
  return Math.max(
    0,
    phaseTotal - progress.phaseElapsedMs + (phaseTotal * later) / ownWeight,
  );
}

/** A time left, as the page says it: "About 2 minutes left". */
export function formatRemaining(ms: number): string {
  const seconds = ms / 1000;
  if (seconds < 10) return "A few seconds left";
  if (seconds < 55) return `About ${Math.ceil(seconds / 10) * 10} seconds left`;
  if (seconds < 90) return "About a minute left";
  const minutes = Math.round(seconds / 60);
  return `About ${minutes} minutes left`;
}

/** A time taken, as a clock: "0:42", "12:05", "1:02:09". */
export function formatElapsed(ms: number): string {
  const total = Math.floor(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}
