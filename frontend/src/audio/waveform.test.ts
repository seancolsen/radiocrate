import { describe, expect, it } from "vitest";
import { Waveform } from "./waveform";

/** An answer as the server sends one: the header, then `pairs` as
 * (lowest, highest) in 127ths of full scale. */
function answer(rate: number, pairs: readonly (readonly [number, number])[]) {
  const bytes = new Uint8Array(8 + pairs.length * 2);
  bytes.set([0x52, 0x43, 0x57, 0x31]);
  new DataView(bytes.buffer).setUint32(4, rate, true);
  pairs.forEach(([low, high], i) => {
    bytes[8 + i * 2] = low & 0xff;
    bytes[8 + i * 2 + 1] = high & 0xff;
  });
  return bytes;
}

describe("Waveform", () => {
  it("reads the rate and the pairs", () => {
    const waveform = new Waveform();
    waveform.append(
      answer(2, [
        [-127, 127],
        [-64, 32],
      ]),
    );
    expect(waveform.rate).toBe(2);
    expect(waveform.seconds).toBe(1);
    expect(waveform.extremes(0, 0.5)).toEqual({ low: -1, high: 1 });
    expect(waveform.extremes(0.5, 1)).toEqual({
      low: -64 / 127,
      high: 32 / 127,
    });
    expect(waveform.peak).toBe(1);
  });

  it("takes its bytes however they're cut up", () => {
    const pairs = Array.from(
      { length: 50 },
      (_, i) => [-(i % 100), (i * 2) % 100] as const,
    );
    const whole = answer(10, pairs);
    const all = new Waveform();
    all.append(whole);
    // One byte at a time: the header and every pair arrive in pieces.
    const dribbled = new Waveform();
    for (const byte of whole) dribbled.append(Uint8Array.of(byte));
    for (let i = 0; i < 50; i++) {
      expect(dribbled.extremes(i / 10, (i + 1) / 10)).toEqual(
        all.extremes(i / 10, (i + 1) / 10),
      );
    }
    expect(dribbled.seconds).toBe(5);
  });

  it("finds the extremes of a long stretch through its coarser copies", () => {
    // 10,000 pairs, quiet but for one spike down and one up.
    const pairs = Array.from({ length: 10_000 }, (_, i) =>
      i === 1234
        ? ([-100, 5] as const)
        : i === 8765
          ? ([-5, 90] as const)
          : ([-5, 5] as const),
    );
    const waveform = new Waveform();
    waveform.append(answer(100, pairs));
    expect(waveform.extremes(0, 100)).toEqual({
      low: -100 / 127,
      high: 90 / 127,
    });
    expect(waveform.extremes(12.34, 12.35)).toEqual({
      low: -100 / 127,
      high: 5 / 127,
    });
    expect(waveform.extremes(12.35, 87.65)).toEqual({
      low: -5 / 127,
      high: 5 / 127,
    });
    expect(waveform.extremes(12.35, 87.66)).toEqual({
      low: -5 / 127,
      high: 90 / 127,
    });
  });

  it("agrees with a plain scan wherever a stretch starts and ends", () => {
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
    const pairs = Array.from({ length: 2000 }, () => {
      const high = next() % 128;
      return [0 - (next() % 128), high] as const;
    });
    const waveform = new Waveform();
    // In two pieces, so the coarser copies are extended rather than built once.
    const bytes = answer(1, pairs);
    waveform.append(bytes.slice(0, 1501));
    waveform.append(bytes.slice(1501));
    for (let trial = 0; trial < 200; trial++) {
      const from = next() % 2000;
      const to = from + 1 + (next() % (2000 - from));
      let low = 127;
      let high = -127;
      for (let i = from; i < to; i++) {
        low = Math.min(low, pairs[i]![0]);
        high = Math.max(high, pairs[i]![1]);
      }
      expect(waveform.extremes(from, to)).toEqual({
        low: low / 127,
        high: high / 127,
      });
    }
  });

  it("has nothing to say of what hasn't arrived", () => {
    const waveform = new Waveform();
    expect(waveform.extremes(0, 1)).toBeUndefined();
    waveform.append(answer(1, [[-10, 10]]));
    expect(waveform.extremes(1, 2)).toBeUndefined();
    expect(waveform.extremes(0, 2)).toEqual({ low: -10 / 127, high: 10 / 127 });
  });

  it("gives a stretch finer than its own the pair it falls in", () => {
    const waveform = new Waveform();
    waveform.append(
      answer(1, [
        [-10, 10],
        [-20, 20],
      ]),
    );
    expect(waveform.extremes(1.2, 1.3)).toEqual({
      low: -20 / 127,
      high: 20 / 127,
    });
  });

  it("refuses bytes that aren't a waveform", () => {
    const waveform = new Waveform();
    expect(() =>
      waveform.append(new TextEncoder().encode("<html>Sign in</html>")),
    ).toThrow("The server didn't send a waveform");
  });
});
