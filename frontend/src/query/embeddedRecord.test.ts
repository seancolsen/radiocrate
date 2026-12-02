import { describe, expect, it } from "vitest";
import {
  customizedSpec,
  defaultEmbedSections,
  childRecordsQuery,
  childRecordsTabQuery,
  differsFromDefault,
  embeddedRecordQuery,
  embedSpec,
  recordPickerQuery,
  recordPickerSections,
} from "./embeddedRecord";
import { BUILT_IN_TABLES } from "./builtIns/tables";
import { buildFormFields, type MultiRecordField } from "./recordForm";
import { FIXTURE_APP_SCHEMA_JSON } from "../dev/recordFixture";
import { readSchemaTables, type SchemaTable } from "./schema";

const col = (name: string, type: string, nullable = false) => ({
  name,
  type,
  nullable,
});
/** A column that links to the table it's named for, as a row of
 * `metadata.relationship` declares. */
const link = (name: string, nullable = false) => ({
  ...col(name, "UUID", nullable),
  link: name,
});

/** The spec's running example: previewing the credits of one track, where the
 * informative column lives a hop away (`artist.name`) rather than in the table
 * being listed. */
const TABLES: SchemaTable[] = [
  {
    name: "artist",
    columns: [col("id", "UUID"), col("name", "VARCHAR")],
    uniqueConstraints: [["id"], ["name"]],
  },
  {
    name: "credit",
    columns: [
      link("track"),
      link("artist"),
      col("order", "FLOAT", true),
      col("role", "VARCHAR", true),
    ],
    uniqueConstraints: [["track", "artist"]],
  },
  {
    name: "play",
    columns: [link("track"), col("timestamp", "TIMESTAMP_S")],
    uniqueConstraints: [["track", "timestamp"]],
  },
  {
    name: "track",
    columns: [col("id", "UUID"), col("title", "VARCHAR")],
    uniqueConstraints: [["id"]],
  },
];

describe("customizedSpec", () => {
  const spec = { display: ["$name", "$year"], sort: "\\\\name" };

  it("is the spec itself when nothing is customized", () => {
    expect(customizedSpec(spec, undefined)).toBe(spec);
    expect(customizedSpec(spec, { display: null, sorting: null })).toBe(spec);
  });

  it("replaces only the sections the user wrote", () => {
    expect(customizedSpec(spec, { display: "$a $b", sorting: null })).toEqual({
      display: ["$a $b"],
      sort: "\\\\name",
    });
    expect(customizedSpec(spec, { display: null, sorting: "\\\\a" })).toEqual({
      display: ["$name", "$year"],
      sort: "\\\\a",
    });
  });

  it("takes blank text at its word, which is the key's to fill", () => {
    expect(customizedSpec(spec, { display: "  ", sorting: "" })).toEqual({
      display: [],
      sort: "",
    });
  });
});

describe("defaultEmbedSections", () => {
  it("is what the query runs when nothing is customized", () => {
    expect(
      defaultEmbedSections({ display: ["$a", "$b"], sort: "\\\\a" }, ["id"]),
    ).toEqual({ display: "$a $b", sorting: "\\\\a" });
  });

  it("is the key when there's nothing generated to go by", () => {
    expect(
      defaultEmbedSections({ display: [], sort: "" }, ["track", "artist"]),
    ).toEqual({
      display: "$track $artist",
      sorting: "\\\\track \\\\artist",
    });
  });
});

describe("embedSpec", () => {
  it("displays the top-scoring column, reaching through a foreign key for it", () => {
    // The spec's worked example: artist.name (3) beats role (2), which beats
    // order and artist.id (1 each) — and the foreign keys themselves are never
    // candidates. Only the top score shows, so this is one column.
    expect(embedSpec(TABLES, "credit", "track").display).toEqual([
      "$artist.name",
    ]);
  });

  it("leads the sort with `order`, then the display columns, then the key", () => {
    // The contextual `track` is skipped throughout: it's the same value on
    // every row of the list.
    expect(embedSpec(TABLES, "credit", "track").sort).toBe(
      "\\\\order \\\\artist.name \\\\artist",
    );
  });

  it("sorts a temporal column descending, newest first", () => {
    const spec = embedSpec(TABLES, "play", "track");
    expect(spec.display).toEqual(["$timestamp"]);
    expect(spec.sort).toBe("\\\\timestamp \\d");
  });

  it("previews a record with no contextual column at all", () => {
    // A scalar linked record field: the whole table is in play, and its own
    // required, unique, textual `name` wins.
    expect(embedSpec(TABLES, "artist")).toEqual({
      display: ["$name"],
      sort: "\\\\name \\\\id",
    });
  });

  it("counts a column as unique when it pairs with the contextual column", () => {
    // `credit (track, "order")` makes `order` unique within one track: it gains the
    // uniqueness point and beats `role`. Without that context the two tie, and
    // both show.
    const tables: SchemaTable[] = [
      {
        name: "credit",
        columns: [
          link("track"),
          col("order", "FLOAT"),
          col("role", "VARCHAR", true),
        ],
        uniqueConstraints: [["track", "order"]],
      },
    ];
    expect(embedSpec(tables, "credit", "track").display).toEqual(["$order"]);
    expect(embedSpec(tables, "credit").display).toEqual(["$order", "$role"]);
  });

  it("shows at most two columns, in assembly order, when several tie", () => {
    const tables: SchemaTable[] = [
      {
        name: "t",
        columns: [
          col("a", "VARCHAR"),
          col("b", "VARCHAR"),
          col("c", "VARCHAR"),
        ],
        uniqueConstraints: [],
      },
    ];
    expect(embedSpec(tables, "t").display).toEqual(["$a", "$b"]);
  });

  it("names a record by its table's record display, directly or through a link", () => {
    // A playlist holds no name of its own: the app names it by its source's,
    // through a computed column.
    const { allTables } = readSchemaTables(FIXTURE_APP_SCHEMA_JSON);
    expect(embedSpec(allTables, "/app/playlist")).toEqual({
      display: ["$name"],
      sort: "\\\\name \\\\id",
    });
    // A track's entries in playlists, each by its playlist.
    expect(embedSpec(allTables, "/app/playlist_track", "track")).toEqual({
      display: ["$playlist.name"],
      sort: "\\\\playlist.name \\\\id",
    });
  });

  it("has nothing to say about a table the schema doesn't know", () => {
    expect(embedSpec(TABLES, "nope")).toEqual({ display: [], sort: "" });
  });
});

describe("preview queries", () => {
  const creditField = () =>
    buildFormFields(TABLES, "track").find(
      (f) => f.key === "#credit",
    ) as MultiRecordField;

  /** Every column of a table, as the form hands them to a child-list query. */
  const columnsOf = (table: string) =>
    (TABLES.find((t) => t.name === table)?.columns ?? []).map((c) => c.name);

  it("fetches a multi-record field's records, previews and columns at once", () => {
    const field = creditField();
    expect(
      childRecordsQuery(
        field,
        ["t1"],
        embedSpec(TABLES, "credit", "track"),
        columnsOf("credit"),
      ),
    ).toEqual({
      base: "credit",
      filter: `track.id:="t1"`,
      sort: "\\\\order \\\\artist.name \\\\artist",
      // The identifying columns first — that's how each child is addressed —
      // then the preview, then every column: what decides which of the records
      // are the same record but for the parent they hang off.
      display: "$track $artist $artist.name\n$track $artist $order $role",
    });
  });

  it("keeps a comment ending a user's display from swallowing the columns", () => {
    expect(
      childRecordsQuery(
        creditField(),
        ["t1"],
        { display: ["$role // who did what"], sort: "" },
        columnsOf("credit"),
      ).display,
    ).toBe("$track $artist $role // who did what\n$track $artist $order $role");
  });

  it("lists the records of every record the form is on, in one query", () => {
    const field = creditField();
    expect(
      childRecordsQuery(
        field,
        ["t1", "t2"],
        embedSpec(TABLES, "credit", "track"),
        columnsOf("credit"),
      ).filter,
    ).toBe(`[\n  track.id:="t1"\n  track.id:="t2"\n]`);
  });

  it("falls back to ordering a list by its keys when there's no preview", () => {
    const field = creditField();
    expect(
      childRecordsQuery(
        field,
        ["t1"],
        { display: [], sort: "" },
        columnsOf("credit"),
      ),
    ).toEqual({
      base: "credit",
      filter: `track.id:="t1"`,
      sort: "\\\\track \\\\artist",
      display: "$track $artist\n$track $artist $order $role",
    });
  });

  it("opens a multi-record field's records as a query showing their previews", () => {
    const field = creditField();
    expect(
      childRecordsTabQuery(field, ["t1"], embedSpec(TABLES, "credit", "track")),
    ).toEqual({
      base: "credit",
      filter: `track.id:="t1"`,
      sort: "\\\\order \\\\artist.name \\\\artist",
      // Only what the embedded records show — no keys ahead of it, and no
      // columns: nothing here collapses anything.
      display: "$artist.name",
    });
  });

  it("opens the records of several parents as the rows they are", () => {
    const field = creditField();
    expect(
      childRecordsTabQuery(
        field,
        ["t1", "t2"],
        embedSpec(TABLES, "credit", "track"),
      ).filter,
    ).toBe(`[\n  track.id:="t1"\n  track.id:="t2"\n]`);
  });

  it("shows the keys in an opened query when there's no preview", () => {
    const field = creditField();
    expect(
      childRecordsTabQuery(field, ["t1"], { display: [], sort: "" }),
    ).toEqual({
      base: "credit",
      filter: `track.id:="t1"`,
      sort: "\\\\track \\\\artist",
      display: "$track $artist",
    });
  });

  it("searches a table for the record picker, keys first", () => {
    const spec = embedSpec(TABLES, "artist");
    expect(
      recordPickerQuery(
        "artist",
        ["id"],
        "name:Wee",
        spec.sort,
        spec.display.join(" "),
      ),
    ).toEqual({
      base: "artist",
      // The user's filter, untouched: it's Querydown they typed themselves.
      filter: "name:Wee",
      sort: "\\\\name \\\\id",
      // The key the picked record is addressed by, then its preview.
      display: "$id $name",
    });
  });

  it("searches with no filter and no display at all", () => {
    expect(recordPickerQuery("artist", ["id"], "", "", "")).toEqual({
      base: "artist",
      filter: "",
      sort: "",
      display: "$id",
    });
  });

  it("fetches one record's preview by key", () => {
    expect(
      embeddedRecordQuery(
        TABLES,
        "artist",
        [{ column: "id", value: "a1" }],
        embedSpec(TABLES, "artist"),
      ),
    ).toEqual({
      base: "artist",
      filter: `id:="a1"`,
      sort: "",
      display: "$name",
    });
  });
});

describe("recordPickerSections", () => {
  const generated = { sort: "\\\\name", display: "$name" };

  it("is the app's, for a table it has its own picker for", () => {
    expect(recordPickerSections("album", generated)).toEqual({
      sort: BUILT_IN_TABLES.album.recordPickerSorting,
      display: BUILT_IN_TABLES.album.recordPickerDisplay,
    });
  });

  it("is what's generated, for a table the app has none for", () => {
    expect(recordPickerSections("credit", generated)).toEqual(generated);
    expect(recordPickerSections("my_table", generated)).toEqual(generated);
  });
});

describe("differsFromDefault", () => {
  it("is false for the default, whatever whitespace is around it", () => {
    expect(differsFromDefault("$title", "$title")).toBe(false);
    expect(differsFromDefault("  $title\n", "$title")).toBe(false);
  });

  it("is true for anything else, an emptied section included", () => {
    expect(differsFromDefault("$title $year", "$title")).toBe(true);
    expect(differsFromDefault("", "$title")).toBe(true);
  });

  it("is false for an empty section whose default is empty", () => {
    expect(differsFromDefault(" ", "")).toBe(false);
  });
});
