// The shape of an audio file, as the timeline manager draws it: a lowest and
// a highest sample for each short stretch of the file, as the server works
// them out (`backend/src/waveform.rs`, which documents the format).
//
// The server sends the pairs as it decodes the file, so this fills in from the
// start while it's being drawn from. Drawing an hour of audio across a few
// hundred pixels would mean reading thousands of pairs for every pixel, on
// every frame while the view scrolls; so coarser copies are kept alongside,
// each pair of one covering {@link LEVEL_FACTOR} of the level below, and a
// column is read from the coarsest level that's still finer than it.

/** What an answer starts with. */
const MAGIC = "RCW1";
const HEADER_BYTES = 8;

/** How many pairs of one level a pair of the next level up covers. */
const LEVEL_FACTOR = 8;

/** One resolution of the waveform. */
interface Level {
  low: Int8Array;
  high: Int8Array;
  /** How many pairs are filled in. */
  length: number;
}

function grown(array: Int8Array, capacity: number): Int8Array {
  if (array.length >= capacity) return array;
  const bigger = new Int8Array(Math.max(capacity, array.length * 2, 1024));
  bigger.set(array);
  return bigger;
}

/** The lowest and highest sample over a stretch, as fractions of full scale
 * (−1..1). */
export interface Extremes {
  low: number;
  high: number;
}

/** A waveform, filled in as its bytes arrive. */
export class Waveform {
  /** Pairs per second of audio; zero until the header has arrived. */
  rate = 0;
  /** The loudest sample so far, as a fraction of full scale: what the
   * drawing is scaled to, so a quiet recording still fills the height. */
  peak = 0;
  /** Whether every byte has arrived. */
  complete = false;
  private readonly levels: Level[] = [
    { low: new Int8Array(0), high: new Int8Array(0), length: 0 },
  ];
  /** Header bytes held until all eight have arrived. */
  private header: number[] = [];
  /** The first byte of a pair whose second hasn't arrived yet. */
  private pending: number | undefined;

  /** How many seconds of the file have arrived. */
  get seconds(): number {
    return this.rate > 0 ? this.levels[0]!.length / this.rate : 0;
  }

  /** Takes the next bytes of the answer. Throws when they aren't a waveform. */
  append(bytes: Uint8Array): void {
    let at = 0;
    while (this.header.length < HEADER_BYTES && at < bytes.length) {
      this.header.push(bytes[at++]!);
      if (this.header.length === HEADER_BYTES) this.readHeader();
    }
    if (at >= bytes.length) return;
    const base = this.levels[0]!;
    const incoming = bytes.length - at + (this.pending === undefined ? 0 : 1);
    const pairs = incoming >> 1;
    base.low = grown(base.low, base.length + pairs);
    base.high = grown(base.high, base.length + pairs);
    let peak = Math.round(this.peak * 127);
    const take = (low: number, high: number) => {
      // Bytes are unsigned; the samples they hold aren't.
      const l = (low << 24) >> 24;
      const h = (high << 24) >> 24;
      base.low[base.length] = l;
      base.high[base.length] = h;
      base.length++;
      peak = Math.max(peak, Math.abs(l), Math.abs(h));
    };
    if (this.pending !== undefined && at < bytes.length) {
      take(this.pending, bytes[at++]!);
      this.pending = undefined;
    }
    for (; at + 1 < bytes.length; at += 2) take(bytes[at]!, bytes[at + 1]!);
    if (at < bytes.length) this.pending = bytes[at];
    this.peak = Math.min(peak / 127, 1);
    this.coarsen();
  }

  private readHeader(): void {
    const magic = String.fromCharCode(...this.header.slice(0, 4));
    if (magic !== MAGIC) throw new Error("The server didn't send a waveform");
    const [a, b, c, d] = this.header.slice(4);
    this.rate = (a! | (b! << 8) | (c! << 16) | (d! << 24)) >>> 0;
    if (this.rate === 0) throw new Error("The waveform has no resolution");
  }

  /** Brings each coarser level up to date with the one below it. */
  private coarsen(): void {
    for (let i = 0; ; i++) {
      const below = this.levels[i]!;
      const whole = Math.floor(below.length / LEVEL_FACTOR);
      if (whole === 0) return;
      let level = this.levels[i + 1];
      if (!level) {
        level = { low: new Int8Array(0), high: new Int8Array(0), length: 0 };
        this.levels.push(level);
      }
      if (level.length === whole) return;
      level.low = grown(level.low, whole);
      level.high = grown(level.high, whole);
      for (let j = level.length; j < whole; j++) {
        let low = 127;
        let high = -127;
        const from = j * LEVEL_FACTOR;
        for (let k = from; k < from + LEVEL_FACTOR; k++) {
          if (below.low[k]! < low) low = below.low[k]!;
          if (below.high[k]! > high) high = below.high[k]!;
        }
        level.low[j] = low;
        level.high[j] = high;
      }
      level.length = whole;
    }
  }

  /** The extremes of the audio from `from` to `to` seconds into the file, or
   * `undefined` for a stretch none of which has arrived (or that lies outside
   * the file). */
  extremes(from: number, to: number): Extremes | undefined {
    if (this.rate === 0) return undefined;
    const base = this.levels[0]!;
    const first = Math.max(Math.floor(from * this.rate), 0);
    // At least one pair, for a stretch finer than the waveform is.
    const last = Math.min(
      Math.max(Math.ceil(to * this.rate), first + 1),
      base.length,
    );
    if (first >= last) return undefined;
    let low = 127;
    let high = -127;
    const scan = (level: Level, a: number, b: number) => {
      for (let i = a; i < b; i++) {
        if (level.low[i]! < low) low = level.low[i]!;
        if (level.high[i]! > high) high = level.high[i]!;
      }
    };
    // The coarsest level with a whole pair inside the stretch covers its
    // middle; the levels below it cover what's left at each end.
    const cover = (index: number, a: number, b: number) => {
      const level = this.levels[index]!;
      const above = this.levels[index + 1];
      if (!above || b - a < LEVEL_FACTOR * 2) {
        scan(level, a, b);
        return;
      }
      const inner = Math.ceil(a / LEVEL_FACTOR);
      const outer = Math.min(Math.floor(b / LEVEL_FACTOR), above.length);
      if (inner >= outer) {
        scan(level, a, b);
        return;
      }
      scan(level, a, inner * LEVEL_FACTOR);
      cover(index + 1, inner, outer);
      scan(level, outer * LEVEL_FACTOR, b);
    };
    cover(0, first, last);
    return { low: low / 127, high: high / 127 };
  }
}

/** Fetches the waveform at `url` into `waveform`, calling `onProgress` as
 * each piece lands. Resolves once it has all arrived; rejects when the server
 * refuses it, the connection drops, or `signal` aborts it. */
export async function loadWaveform(
  url: string,
  waveform: Waveform,
  onProgress: () => void,
  signal: AbortSignal,
): Promise<void> {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    const reason = (await response.text()).trim();
    throw new Error(
      reason !== "" && reason.length <= 120
        ? `The waveform couldn't be loaded: ${reason}`
        : `The waveform couldn't be loaded (HTTP ${response.status})`,
    );
  }
  const reader = response.body?.getReader();
  if (!reader) {
    waveform.append(new Uint8Array(await response.arrayBuffer()));
  } else {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      waveform.append(value);
      onProgress();
    }
  }
  waveform.complete = true;
  onProgress();
}
