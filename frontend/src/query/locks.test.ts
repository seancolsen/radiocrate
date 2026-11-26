import { describe, expect, it } from "vitest";
import {
  isAppSchema,
  isColumnLocked,
  isConstraintLocked,
  isTableLocked,
} from "./locks";

describe("locks", () => {
  it("locks the app's tables, by the names the app gives them", () => {
    expect(isTableLocked("track")).toBe(true);
    expect(isTableLocked("/app/preset")).toBe(true);
    expect(isTableLocked("/metadata/field")).toBe(true);
  });

  it("leaves a table that isn't listed to the user", () => {
    expect(isTableLocked("concert")).toBe(false);
    // The app's `track` is `main`'s: another schema's is another table.
    expect(isTableLocked("/lastfm/track")).toBe(false);
    expect(isColumnLocked("/lastfm/track", "title")).toBe(false);
  });

  it("knows the schemas the app keeps its own records in", () => {
    for (const schema of ["app", "metadata", "settings", "meta"]) {
      expect(isAppSchema(schema)).toBe(true);
    }
    // `main` holds the music, and takes the user's tables beside it.
    expect(isAppSchema("main")).toBe(false);
    expect(isAppSchema("lastfm")).toBe(false);
  });

  it("locks a locked table's columns one by one", () => {
    expect(isColumnLocked("track", "title")).toBe(true);
    expect(isColumnLocked("track", "mood")).toBe(false);
    expect(isColumnLocked("concert", "id")).toBe(false);
  });

  it("locks a constraint that covers a locked column", () => {
    expect(
      isConstraintLocked("artist", { kind: "unique", columns: ["name"] }),
    ).toBe(true);
    expect(
      isConstraintLocked("track", {
        kind: "unique",
        columns: ["mood", "title"],
      }),
    ).toBe(true);
    expect(
      isConstraintLocked("track", { kind: "unique", columns: ["mood"] }),
    ).toBe(false);
  });

  it("locks the primary key of a locked table, whatever it covers", () => {
    expect(
      isConstraintLocked("/meta/version", {
        kind: "primaryKey",
        columns: ["mine"],
      }),
    ).toBe(true);
    expect(
      isConstraintLocked("concert", { kind: "primaryKey", columns: ["id"] }),
    ).toBe(false);
  });
});
