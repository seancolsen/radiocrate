// Attachments over the network (`specs/2026-11-attachment-fields`): reading the
// records of `app.attachment` that a form's fields hold, and uploading content
// into the store. The URLs the content is served from are `query/attachments.ts`'s.

import { httpError, type AttachmentRow } from "api-client";
import { isAttachmentId, tooLargeMessage } from "../query/attachments";
import { runSql } from "./query";

/** The records of the attachments `ids` names, by id. An id with no record
 * (or one that isn't an attachment's id at all) is left out, which is how the
 * caller learns it's missing. Raw SQL, as the app's other tables are read:
 * one table's rows need no Querydown. */
export async function loadAttachments(
  ids: readonly string[],
): Promise<Map<string, AttachmentRow>> {
  // Only ids of the right form reach the SQL, so they need no escaping beyond
  // the quotes around them.
  const valid = [...new Set(ids)].filter(isAttachmentId);
  const rows = new Map<string, AttachmentRow>();
  if (valid.length === 0) return rows;
  const table = await runSql(
    `select id, mime, size, width, height, ` +
      `strftime(added, '%Y-%m-%d %H:%M:%S') as added ` +
      `from app.attachment where id in (${valid.map((id) => `'${id}'`).join(", ")});`,
  );
  const column = (name: string) => table.getChild(name);
  const number = (value: unknown) =>
    value === null || value === undefined ? null : Number(value);
  for (let row = 0; row < table.numRows; row++) {
    const id = String(column("id")?.get(row));
    rows.set(id, {
      id,
      mime: String(column("mime")?.get(row)),
      size: Number(column("size")?.get(row)),
      width: number(column("width")?.get(row)),
      height: number(column("height")?.get(row)),
      added: String(column("added")?.get(row)),
    });
  }
  return rows;
}

/** An `AttachmentRow` as the upload route answers it, checked. */
export function parseAttachmentRow(json: unknown): AttachmentRow {
  const row = json as Partial<AttachmentRow> | null;
  if (
    !row ||
    typeof row.id !== "string" ||
    typeof row.mime !== "string" ||
    typeof row.size !== "number"
  ) {
    throw new Error("The server's answer to the upload isn't an attachment.");
  }
  return {
    id: row.id,
    mime: row.mime,
    size: row.size,
    width: typeof row.width === "number" ? row.width : null,
    height: typeof row.height === "number" ? row.height : null,
    added: typeof row.added === "string" ? row.added : "",
  };
}

/** Why an upload the server refused failed, in the words the field shows:
 * the limit, for content past it (`413`), or the server's own message. */
export async function uploadError(
  status: number,
  body: string,
): Promise<Error> {
  if (status === 413) {
    try {
      const limit = (JSON.parse(body) as { maxUploadSize?: unknown })
        .maxUploadSize;
      if (typeof limit === "number") return new Error(tooLargeMessage(limit));
    } catch {
      // Not the route's own answer (a proxy's, say): fall through.
    }
  }
  return httpError(new Response(body, { status }));
}

/** Uploads `content` into the store (`POST /api/attachments`), answering the
 * attachment's record. The body is the content itself. `XMLHttpRequest`
 * rather than `fetch`, which reports no upload progress. Rejects with an
 * `AbortError` when `signal` aborts it. */
export function uploadAttachment(
  content: Blob,
  onProgress: (sent: number, total: number) => void,
  signal: AbortSignal,
): Promise<AttachmentRow> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("The upload was cancelled.", "AbortError"));
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/attachments");
    if (content.type) xhr.setRequestHeader("Content-Type", content.type);
    xhr.upload.onprogress = (e) => {
      onProgress(e.loaded, e.lengthComputable ? e.total : content.size);
    };
    const abort = () => xhr.abort();
    signal.addEventListener("abort", abort, { once: true });
    const settle = () => signal.removeEventListener("abort", abort);
    xhr.onload = () => {
      settle();
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(parseAttachmentRow(JSON.parse(xhr.responseText)));
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      } else {
        void uploadError(xhr.status, xhr.responseText).then(reject);
      }
    };
    xhr.onerror = () => {
      settle();
      reject(new Error("The upload didn't reach the server."));
    };
    xhr.onabort = () => {
      settle();
      reject(new DOMException("The upload was cancelled.", "AbortError"));
    };
    xhr.send(content);
  });
}
