import { afterEach, describe, expect, it, vi } from "vitest";
import { newUuid, uuidFromBytes } from "./uuid";

const V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("newUuid", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("uses crypto.randomUUID where it exists", () => {
    expect(newUuid()).toMatch(V4);
  });

  it("falls back to getRandomValues outside a secure context", () => {
    const { getRandomValues } = crypto;
    vi.stubGlobal("crypto", {
      getRandomValues: getRandomValues.bind(crypto),
    });
    const a = newUuid();
    const b = newUuid();
    expect(a).toMatch(V4);
    expect(b).toMatch(V4);
    expect(a).not.toBe(b);
  });
});

describe("uuidFromBytes", () => {
  it("sets the version and variant bits", () => {
    expect(uuidFromBytes(new Uint8Array(16).fill(0xff))).toBe(
      "ffffffff-ffff-4fff-bfff-ffffffffffff",
    );
    expect(uuidFromBytes(new Uint8Array(16))).toBe(
      "00000000-0000-4000-8000-000000000000",
    );
  });
});
