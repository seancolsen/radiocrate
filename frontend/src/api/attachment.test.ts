import { describe, expect, it } from "vitest";
import { parseAttachmentRow, uploadError } from "./attachment";

describe("parseAttachmentRow", () => {
  it("reads the upload's answer", () => {
    const row = {
      id: "9c41".padEnd(64, "e"),
      mime: "image/png",
      size: 1518,
      width: null,
      height: null,
      added: "2026-11-29 12:00:00",
    };
    expect(parseAttachmentRow(row)).toEqual(row);
  });

  it("refuses an answer that isn't an attachment's record", () => {
    expect(() => parseAttachmentRow({ id: 1 })).toThrow(/isn't an attachment/);
    expect(() => parseAttachmentRow(null)).toThrow();
  });
});

describe("uploadError", () => {
  it("says the server's limit for content past it", async () => {
    const err = await uploadError(413, '{"maxUploadSize": 100000000}');
    expect(err.message).toBe(
      "Too large to upload: the server takes up to 100 MB",
    );
  });

  it("keeps a proxy's 413, which doesn't say the limit", async () => {
    const err = await uploadError(413, "<html><title>Too big</title></html>");
    expect(err.message).toBe("413 Too big");
  });

  it("keeps the server's own words for anything else", async () => {
    const err = await uploadError(400, "the upload is empty");
    expect(err.message).toBe("400 the upload is empty");
  });
});
