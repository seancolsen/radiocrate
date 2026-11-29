import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AttachmentRow } from "api-client";
import type { SchemaTable } from "../../query/schema";

vi.mock("../../query/recordData", () => {
  const runRecordQuery = vi.fn();
  return {
    runRecordQuery,
    runDisplayQuery: async (...args: unknown[]) => ({
      rows: (await runRecordQuery(...args)) as unknown,
      columns: [],
    }),
    isCompileError: () => false,
    isDisplayCompileError: () => false,
    compileErrorReason: () => undefined,
  };
});

import { runRecordQuery } from "../../query/recordData";
import {
  createRecordForm,
  fieldItemId,
  ROOT_ID,
  selectFieldModified,
  selectSharedValue,
  VARIED,
  type AttachmentSource,
  type RecordFormModel,
} from ".";

// The form's attachment fields (spec §4.2, §10): the records of what they
// hold, read once the records holding them load, and the upload into one,
// against a fake upload.

const col = (name: string, type: string, nullable = false) => ({
  name,
  type,
  nullable,
});

/** An album with an attachment field, `cover`: a column linking to
 * `/app/attachment`. */
const TABLES: SchemaTable[] = [
  {
    name: "album",
    columns: [
      col("id", "UUID"),
      col("title", "VARCHAR"),
      { ...col("cover", "VARCHAR", true), link: "/app/attachment" },
    ],
    uniqueConstraints: [["id"]],
  },
  {
    name: "/app/attachment",
    columns: [
      col("id", "VARCHAR"),
      col("mime", "VARCHAR"),
      col("size", "BIGINT"),
    ],
    uniqueConstraints: [["id"]],
  },
];

const COVER = "c0".padEnd(64, "0");
const BOOKLET = "b0".padEnd(64, "0");
const GONE = "de".padEnd(64, "0");
const NEW = "ee".padEnd(64, "0");

const row = (id: string, mime = "image/png"): AttachmentRow => ({
  id,
  mime,
  size: 1000,
  width: null,
  height: null,
  added: "2026-11-29 12:00:00",
});

/** The records the fake store has, by id. */
const STORED = new Map([
  [COVER, row(COVER)],
  [BOOKLET, row(BOOKLET, "application/pdf")],
]);

const runner = vi.mocked(runRecordQuery);

/** Answers the album query: the key, then `id`, `title` and `cover`, for each
 * album `covers` names, and the `#…` counts there aren't any of. */
function serve(covers: Record<string, string | null>) {
  runner.mockImplementation(async (query) => {
    if (query.base !== "album") return [];
    return Object.entries(covers)
      .filter(([id]) => query.filter.includes(`"${id}"`))
      .map(([id, cover]) => [id, id, `Album ${id}`, cover]);
  });
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A controllable fake of `AppEnv.uploadAttachment`. */
function fakeUpload() {
  const calls: {
    content: Blob;
    progress: (sent: number, total: number) => void;
    signal: AbortSignal;
    resolve: (row: AttachmentRow) => void;
    reject: (err: unknown) => void;
  }[] = [];
  const upload: AttachmentSource["upload"] = (content, progress, signal) =>
    new Promise((resolve, reject) => {
      calls.push({ content, progress, signal, resolve, reject });
      signal.addEventListener("abort", () =>
        reject(new DOMException("cancelled", "AbortError")),
      );
    });
  return { calls, upload };
}

function form(
  ids: string[],
  upload = fakeUpload().upload,
): { model: RecordFormModel; load: ReturnType<typeof vi.fn> } {
  const load = vi.fn(async (wanted: readonly string[]) => {
    const found = new Map<string, AttachmentRow>();
    for (const id of wanted) {
      const stored = STORED.get(id);
      if (stored) found.set(id, stored);
    }
    return found;
  });
  const model = createRecordForm({
    tables: TABLES,
    table: "album",
    keys: ids.map((id) => [{ column: "id", value: id }]),
    schemaJson: "{}",
    attachments: { load, upload },
  });
  return { model, load };
}

const ITEM = fieldItemId(ROOT_ID, "cover");
const content = new Blob(["x".repeat(2000)], { type: "image/png" });

beforeEach(() => {
  runner.mockReset();
});

describe("the attachments a form's records hold", () => {
  it("are read once the records load, in one request, missing ones too", async () => {
    serve({ a1: COVER, a2: GONE, a3: null });
    const { model, load } = form(["a1", "a2", "a3"]);
    model.start();
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    expect([...load.mock.calls[0][0]].sort()).toEqual([COVER, GONE].sort());
    const s = model.store.getState();
    expect(s.attachments[COVER]).toEqual(STORED.get(COVER));
    // An id with no record is noted as one, which shows as missing.
    expect(s.attachments[GONE]).toBeNull();
  });

  it("aren't read again once known", async () => {
    serve({ a1: COVER });
    const { model, load } = form(["a1"]);
    model.start();
    await flush();
    model.reset();
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("are left unread when reading them fails", async () => {
    serve({ a1: COVER });
    const { model, load } = form(["a1"]);
    load.mockRejectedValueOnce(new Error("offline"));
    model.start();
    await flush();
    expect(model.store.getState().attachments[COVER]).toBeUndefined();
  });
});

describe("uploading into an attachment field", () => {
  it("shows its progress, then holds the new id as an unsaved edit", async () => {
    serve({ a1: null });
    const fake = fakeUpload();
    const { model } = form(["a1"], fake.upload);
    model.start();
    await flush();

    model.uploadAttachment(ROOT_ID, "cover", content);
    expect(model.store.getState().uploads[ITEM]).toEqual({
      status: "uploading",
      sent: 0,
      total: 2000,
    });
    fake.calls[0].progress(500, 2000);
    expect(model.store.getState().uploads[ITEM]).toEqual({
      status: "uploading",
      sent: 500,
      total: 2000,
    });

    fake.calls[0].resolve(row(NEW));
    await flush();
    const s = model.store.getState();
    expect(s.uploads[ITEM]).toBeUndefined();
    expect(selectSharedValue(s, ROOT_ID, "cover")).toBe(NEW);
    // The answer is the attachment's record: its details show at once.
    expect(s.attachments[NEW]).toEqual(row(NEW));
    expect(selectFieldModified(s, ROOT_ID, "cover")).toBe(true);
  });

  it("sets the one attachment on every record of a bulk edit", async () => {
    serve({ a1: COVER, a2: COVER });
    const fake = fakeUpload();
    const { model } = form(["a1", "a2"], fake.upload);
    model.start();
    await flush();
    model.uploadAttachment(ROOT_ID, "cover", content);
    fake.calls[0].resolve(row(NEW));
    await flush();
    expect(fake.calls).toHaveLength(1);
    expect(model.store.getState().records[ROOT_ID]?.values.cover).toEqual([
      NEW,
      NEW,
    ]);
  });

  it("leaves the value as it was when refused, and says why", async () => {
    serve({ a1: COVER });
    const fake = fakeUpload();
    const { model } = form(["a1"], fake.upload);
    model.start();
    await flush();
    model.uploadAttachment(ROOT_ID, "cover", content);
    fake.calls[0].reject(
      new Error("Too large to upload: the server takes up to 100 MB"),
    );
    await flush();
    let s = model.store.getState();
    expect(selectSharedValue(s, ROOT_ID, "cover")).toBe(COVER);
    expect(s.uploads[ITEM]).toEqual({
      status: "failed",
      error: "Too large to upload: the server takes up to 100 MB",
    });
    expect(selectFieldModified(s, ROOT_ID, "cover")).toBe(false);

    model.dismissUploadError(ROOT_ID, "cover");
    s = model.store.getState();
    expect(s.uploads[ITEM]).toBeUndefined();
  });

  it("stops when cancelled, leaving the value and saying nothing", async () => {
    serve({ a1: null });
    const fake = fakeUpload();
    const { model } = form(["a1"], fake.upload);
    model.start();
    await flush();
    model.uploadAttachment(ROOT_ID, "cover", content);
    model.cancelUpload(ROOT_ID, "cover");
    expect(fake.calls[0].signal.aborted).toBe(true);
    await flush();
    const s = model.store.getState();
    expect(s.uploads[ITEM]).toBeUndefined();
    expect(selectSharedValue(s, ROOT_ID, "cover")).toBeNull();
  });

  it("lets a second upload replace the first, whose answer is ignored", async () => {
    serve({ a1: null });
    const fake = fakeUpload();
    const { model } = form(["a1"], fake.upload);
    model.start();
    await flush();
    model.uploadAttachment(ROOT_ID, "cover", content);
    model.uploadAttachment(ROOT_ID, "cover", content);
    expect(fake.calls[0].signal.aborted).toBe(true);
    fake.calls[1].resolve(row(NEW));
    await flush();
    expect(selectSharedValue(model.store.getState(), ROOT_ID, "cover")).toBe(
      NEW,
    );
  });

  it("is abandoned by a Reset", async () => {
    serve({ a1: null });
    const fake = fakeUpload();
    const { model } = form(["a1"], fake.upload);
    model.start();
    await flush();
    model.uploadAttachment(ROOT_ID, "cover", content);
    model.reset();
    expect(fake.calls[0].signal.aborted).toBe(true);
    await flush();
    const s = model.store.getState();
    expect(s.uploads[ITEM]).toBeUndefined();
    expect(selectSharedValue(s, ROOT_ID, "cover")).toBeNull();
  });
});

describe("an attachment field the records disagree on", () => {
  it("takes one of their attachments for all of them", async () => {
    serve({ a1: COVER, a2: BOOKLET });
    const { model } = form(["a1", "a2"]);
    model.start();
    await flush();
    expect(selectSharedValue(model.store.getState(), ROOT_ID, "cover")).toBe(
      VARIED,
    );
    const field = model.store
      .getState()
      .records[ROOT_ID]?.fields.find((f) => f.key === "cover");
    if (field?.kind !== "attachment") throw new Error("no attachment field");
    model.useValueForAll(ROOT_ID, field, BOOKLET);
    expect(selectSharedValue(model.store.getState(), ROOT_ID, "cover")).toBe(
      BOOKLET,
    );
  });
});
