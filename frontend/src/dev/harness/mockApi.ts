import type { AppVersion, DmlResult } from "api-client";
import {
  PRESETS_FIXTURE,
  SOURCES_FIXTURE,
  TABLE_SUMMARIES_FIXTURE,
} from "../fixtures";
import { STUB_WAVEFORM_SECS, stubWaveform } from "../waveformFixture";

// The harness's stand-in backend: a `fetch` patch answering the endpoints the
// app talks to, from the canned fixtures. It's installed by the harness
// entry alone — nothing in `main.tsx`'s import graph reaches this file — so the
// real app is untouched and the visual specs need no route mocking of their own.

/** One DML operation as the record form sends it (the fields the echo below
 * reads back). */
interface DmlOp {
  operation: "insert" | "update" | "delete";
  id: string;
  table: string;
  where?: Record<string, unknown>;
  values?: Record<string, unknown>;
}

/** The build the stub server claims to be — a fixed answer for `app.version`,
 * matching the ids the About story pins (`stories.tsx`). */
export const STUB_VERSION: AppVersion = {
  buildId: "9f21c0e",
  serverVersion: "0.4.2 (9f21c0e)",
};

/** How the stub answers a `dml` call for the story being rendered: by echoing
 * the write back as the database would, or by failing with this message. */
let dmlError: string | null = null;

/** Make every subsequent save fail with `message` — what the save-error story
 * needs, and the one backend answer a story gets to choose. */
export function failDml(message: string): void {
  dmlError = message;
}

/** The row an operation returns: what it wrote, plus the identity it wrote it
 * under (an insert's id is the database's to issue). */
function echoDml(operations: DmlOp[]): DmlResult {
  return Object.fromEntries(
    operations
      .filter((op) => op.operation !== "delete")
      .map((op) => [
        op.id,
        { id: `saved-${op.id}`, ...op.where, ...op.values },
      ]),
  ) as DmlResult;
}

/** Every call the page has made, on `window.__rpcCalls`: a spec can't see them
 * go over the network, since the stub answers before anything gets that far. */
declare global {
  interface Window {
    __rpcCalls?: { method: string; params: unknown }[];
  }
}

/** The result for one JSON-RPC method, or a thrown message for a failed call. */
function rpcResult(method: string, params: unknown): unknown {
  (window.__rpcCalls ??= []).push({ method, params });
  switch (method) {
    case "source.list":
      return SOURCES_FIXTURE;
    case "preset.list":
      return PRESETS_FIXTURE;
    // No folders: the stories about the tree install their own (`stories.tsx`).
    case "folder.list":
      return [];
    // No persisted overrides, so every command shows its built-in default and
    // every setting its built-in value.
    case "keybinding.list":
    case "setting.list":
    case "metadata.field.list":
    case "metadata.table.list":
    case "metadata.computed_column.list":
    case "metadata.custom_comparison.list":
      return [];
    case "table.summarize":
      return TABLE_SUMMARIES_FIXTURE;
    // Constant, never the real `__BUILD_ID__`: a story that showed the build
    // this checkout happens to be would rewrite its baseline on every commit.
    case "app.version":
      return STUB_VERSION;
    case "dml": {
      if (dmlError !== null) throw new Error(dmlError);
      return echoDml((params as { operations: DmlOp[] }).operations);
    }
    // Every write (`source.rename`, `keybinding.set`, …) succeeds and is
    // forgotten: the harness renders one state, it doesn't persist one.
    default:
      return null;
  }
}

/** Points the app's two endpoints at the fixtures for the rest of the page's
 * life. `/api/query` — the SQL runner behind introspection and every compiled
 * query — answers empty: stories seed the results they show directly, and a
 * story that needs a schema installs one through the store. */
export function installMockApi(): void {
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof Request
          ? input.url
          : input.href;
    if (url.includes("/api/rpc")) {
      const body = JSON.parse(String(init?.body)) as {
        method: string;
        params: unknown;
        id: number;
      };
      let envelope: unknown;
      try {
        envelope = {
          jsonrpc: "2.0",
          result: rpcResult(body.method, body.params),
          id: body.id,
        };
      } catch (err) {
        envelope = {
          jsonrpc: "2.0",
          error: { code: 1, message: (err as Error).message },
          id: body.id,
        };
      }
      return new Response(JSON.stringify(envelope), {
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/api/query")) return new Response("");
    if (/\/api\/tracks\/[^/]+\/waveform/.test(url)) {
      return new Response(stubWaveform(STUB_WAVEFORM_SECS));
    }
    return real(input, init);
  };
}
