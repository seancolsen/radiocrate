// A stand-in for the server's answer to `/api/tracks/{id}/waveform`, for the
// pages that draw a waveform with no backend behind them: the component
// harness (through its `fetch` stub) and the kitchen sink.

/** How long the audio file behind every stubbed waveform is. */
export const STUB_WAVEFORM_SECS = 255;

/** A waveform as the server sends one (`backend/src/waveform.rs`), of
 * `seconds` of something shaped like a song: a quiet lead-in, verses and
 * louder choruses, a beat running through them, and a fade at the end. Made
 * the same way every time, so a snapshot of it holds still. */
export function stubWaveform(seconds: number): Uint8Array<ArrayBuffer> {
  const rate = 200;
  const pairs = Math.round(seconds * rate);
  const bytes = new Uint8Array(8 + pairs * 2);
  bytes.set([0x52, 0x43, 0x57, 0x31, rate, 0, 0, 0]); // "RCW1", then the rate
  // A small linear congruential generator: `Math.random` isn't repeatable.
  let seed = 0x2f6e2b1;
  const noise = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };
  for (let i = 0; i < pairs; i++) {
    const t = i / rate;
    const part = t / seconds;
    const leadIn = Math.min(t / 6, 1);
    const fade = Math.min((seconds - t) / 12, 1);
    const section = Math.floor(part * 8) % 2 === 0 ? 0.55 : 0.9;
    const beat = 0.75 + 0.25 * Math.abs(Math.sin(Math.PI * t * 2));
    const level = leadIn * fade * section * beat;
    const high = Math.round(127 * level * (0.55 + 0.45 * noise()));
    const low = -Math.round(127 * level * (0.55 + 0.45 * noise()));
    bytes[8 + i * 2] = low & 0xff;
    bytes[8 + i * 2 + 1] = high & 0xff;
  }
  return bytes;
}
