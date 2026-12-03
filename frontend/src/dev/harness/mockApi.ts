import { tableFromJSON, tableToIPC } from "apache-arrow";
import type { AppVersion, AttachmentRow, DmlResult } from "api-client";
import { ATTACHMENTS_FIXTURE } from "../recordFixture";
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
  serverVersion: "0.4.2 (9f21c0e 2026-11-28)",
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
    case "preset.built_in_default.list":
      return [];
    case "table.summarize":
      return TABLE_SUMMARIES_FIXTURE;
    // Constant, never the real `__BUILD_ID__`: a story that showed the build
    // this checkout happens to be would rewrite its baseline on every commit.
    case "app.version":
      return STUB_VERSION;
    // A collection that has been scanned, so the app shows rather than the
    // onboarding page. The onboarding stories set their state themselves.
    case "app.collection":
      return { path: "/music", dbDir: "/music/.radiocrate", scanned: true };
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

/** How the stub answers an upload (`AppEnv.uploadAttachment`, which the
 * harness hands its stores in place of the real one): with the fixture's
 * cover, at once; or held at `progress`, forever, for the story about the
 * upload under way; or refused with `error`. */
let uploadStub:
  | { kind: "answer" }
  | { kind: "hold"; progress: number }
  | { kind: "refuse"; error: string } = { kind: "answer" };

/** Makes every subsequent upload hang at `progress` (0–1) of the way. */
export function holdUploads(progress: number): void {
  uploadStub = { kind: "hold", progress };
}

/** Makes every subsequent upload fail with `error`. */
export function refuseUploads(error: string): void {
  uploadStub = { kind: "refuse", error };
}

/** The harness's upload: no request, just the answer the story asked for. */
export function stubUploadAttachment(
  content: Blob,
  onProgress: (sent: number, total: number) => void,
  signal: AbortSignal,
): Promise<AttachmentRow> {
  const stub = uploadStub;
  return new Promise((resolve, reject) => {
    signal.addEventListener("abort", () =>
      reject(new DOMException("The upload was cancelled.", "AbortError")),
    );
    if (stub.kind === "refuse") reject(new Error(stub.error));
    else if (stub.kind === "hold") {
      onProgress(Math.round(content.size * stub.progress), content.size);
    } else resolve(ATTACHMENTS_FIXTURE[0]);
  });
}

/** The answer to the SQL reading `app.attachment` (`api/attachment.ts`): the
 * fixture's records that the query names, as Arrow, which is what the query
 * route answers. `undefined` for any other SQL. */
function attachmentRows(sql: string): Uint8Array | undefined {
  if (!/from app\.attachment/.test(sql)) return undefined;
  const rows = ATTACHMENTS_FIXTURE.filter((row) => sql.includes(`'${row.id}'`));
  // An empty table still needs its columns, which JSON alone can't give it.
  if (rows.length === 0) return undefined;
  return tableToIPC(tableFromJSON(rows.map((row) => ({ ...row }))));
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
    if (url.includes("/api/query")) {
      const answer = attachmentRows(String(init?.body ?? ""));
      return new Response(answer ? (answer.slice().buffer as ArrayBuffer) : "");
    }
    if (/\/api\/tracks\/[^/]+\/waveform/.test(url)) {
      return new Response(stubWaveform(STUB_WAVEFORM_SECS));
    }
    return real(input, init);
  };
}
