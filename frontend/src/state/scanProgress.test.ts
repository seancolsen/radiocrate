import { describe, expect, it } from "vitest";
import type { ScanProgress } from "api-client";
import {
  formatElapsed,
  formatRemaining,
  scanFraction,
  scanRemainingMs,
} from "./scanProgress";

const running = (over: Partial<ScanProgress>): ScanProgress => ({
  state: "running",
  phase: "finding",
  done: 0,
  total: null,
  covers: true,
  elapsedMs: 0,
  phaseElapsedMs: 0,
  files: null,
  newTracks: null,
  newAlbums: null,
  error: null,
  ...over,
});

describe("a scan's progress", () => {
  it("weighs the phases, waiting at a phase with no total", () => {
    expect(scanFraction(running({ phase: null }))).toBe(0);
    expect(scanFraction(running({ phase: "finding", done: 500 }))).toBe(0);
    expect(
      scanFraction(running({ phase: "reading", done: 50, total: 100 })),
    ).toBeCloseTo(0.04 + 0.38);
    expect(scanFraction(running({ phase: "saving", total: null }))).toBeCloseTo(
      0.96,
    );
    expect(scanFraction(running({ state: "done", phase: "saving" }))).toBe(1);
  });

  it("shares the covers' weight among the rest when there are none to find", () => {
    const reading = running({
      phase: "reading",
      done: 100,
      total: 100,
      covers: false,
    });
    expect(scanFraction(reading)).toBeCloseTo((0.04 + 0.76) / 0.84);
    expect(
      scanFraction(running({ phase: "saving", covers: false })),
    ).toBeCloseTo(0.8 / 0.84);
  });

  it("estimates the time left from the phase under way, and what comes after", () => {
    // Half the files read in 30 s: 30 s more of them, then covers and saving
    // for as long against the reading's 60 s as their weights say.
    const remaining = scanRemainingMs(
      running({
        phase: "reading",
        done: 500,
        total: 1000,
        phaseElapsedMs: 30_000,
      }),
    );
    expect(remaining).toBeCloseTo(30_000 + (60_000 * 0.2) / 0.76);
  });

  it("doesn't estimate before there's anything to go on", () => {
    expect(
      scanRemainingMs(running({ phase: "finding", done: 900 })),
    ).toBeNull();
    expect(
      scanRemainingMs(
        running({
          phase: "reading",
          done: 2,
          total: 1000,
          phaseElapsedMs: 300,
        }),
      ),
    ).toBeNull();
    expect(
      scanRemainingMs(running({ state: "done", phase: "saving" })),
    ).toBeNull();
  });

  it("says the time left and taken as a person would", () => {
    expect(formatRemaining(4_000)).toBe("A few seconds left");
    expect(formatRemaining(41_000)).toBe("About 50 seconds left");
    expect(formatRemaining(70_000)).toBe("About a minute left");
    expect(formatRemaining(130_000)).toBe("About 2 minutes left");
    expect(formatElapsed(42_500)).toBe("0:42");
    expect(formatElapsed(725_000)).toBe("12:05");
    expect(formatElapsed(3_729_000)).toBe("1:02:09");
  });
});
