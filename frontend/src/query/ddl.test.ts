import { describe, expect, it } from "vitest";
import {
  addColumnOperation,
  columnChangeOperations,
  columnDraft,
  columnNameProblem,
  constraintKey,
  constraintProblem,
  draftType,
  inPrimaryKey,
  isAttachmentDraft,
  isOfferedType,
  legalName,
  linkTargets,
  NEW_COLUMN_DRAFT,
  renameExpandedTable,
  tableConstraints,
  tableDisplayName,
  tableNameProblem,
  takenTableNames,
} from "./ddl";
import type { SchemaColumn, SchemaTable } from "./schema";

const column = (
  name: string,
  type: string,
  rest: Partial<SchemaColumn> = {},
): SchemaColumn => ({ name, type, nullable: true, ...rest });

const TABLES: SchemaTable[] = [
  {
    name: "artist",
    columns: [
      column("id", "UUID", { nullable: false }),
      column("name", "VARCHAR", { nullable: false }),
    ],
    uniqueConstraints: [["id"], ["name"]],
    primaryKeyColumns: ["id"],
  },
  {
    name: "credit",
    columns: [
      column("track", "UUID", { nullable: false }),
      column("artist", "UUID", { nullable: false, link: "artist" }),
    ],
    uniqueConstraints: [["track", "artist"]],
    primaryKeyColumns: ["track", "artist"],
  },
  {
    name: "concert",
    columns: [
      column("id", "UUID", { nullable: false, default: "uuid()" }),
      column("venue", "VARCHAR"),
      column("seats", "INTEGER", { nullable: false, default: "0" }),
      column("act", "UUID", { link: "artist" }),
      column("poster", "VARCHAR", { link: "/app/attachment" }),
    ],
    uniqueConstraints: [["id"], ["venue", "seats"]],
    primaryKeyColumns: ["id"],
  },
  {
    name: "/app/playlist",
    columns: [column("id", "UUID", { nullable: false })],
    uniqueConstraints: [["id"]],
    primaryKeyColumns: ["id"],
  },
  // As a DuckDB client might leave one: no key at all.
  { name: "scratch", columns: [column("x", "INTEGER")], uniqueConstraints: [] },
  {
    name: "/app/attachment",
    columns: [
      column("id", "VARCHAR", { nullable: false }),
      column("mime", "VARCHAR", { nullable: false }),
    ],
    uniqueConstraints: [["id"]],
    primaryKeyColumns: ["id"],
  },
];

const concert = TABLES[2];
const concertColumn = (name: string): SchemaColumn =>
  concert.columns.find((c) => c.name === name)!;
const at = { schemaName: "main", tableName: "concert" };

describe("names", () => {
  it("makes what's typed a name a query can say", () => {
    expect(legalName("Last seen")).toBe("Last_seen");
    expect(legalName("  ")).toBe("");
    expect(legalName("2nd")).toBe("_2nd");
  });

  it("refuses a table name that's empty or taken in the schema", () => {
    const taken = takenTableNames(TABLES, "main");
    expect(tableNameProblem("", taken)).toBe("A table needs a name.");
    expect(tableNameProblem("Artist", taken)).toBe(
      "There's a table named Artist already.",
    );
    expect(tableNameProblem("venue", taken)).toBeNull();
    // Another schema's tables are no obstacle, and nor is the table's own name.
    expect(tableNameProblem("playlist", taken)).toBeNull();
    expect(
      tableNameProblem("concert", takenTableNames(TABLES, "main", "concert")),
    ).toBeNull();
    expect(
      tableNameProblem("playlist", takenTableNames(TABLES, "app")),
    ).not.toBeNull();
  });

  it("refuses a column name that's empty or taken", () => {
    const taken = new Set(["venue", "full"]);
    expect(columnNameProblem("", taken)).toBe("A column needs a name.");
    expect(columnNameProblem("Venue", taken)).toBe(
      "There's a field named Venue already.",
    );
    expect(columnNameProblem("city", taken)).toBeNull();
  });

  it("shows a table of another schema with its schema", () => {
    expect(tableDisplayName("artist")).toBe("artist");
    expect(tableDisplayName("/app/playlist")).toBe("app.playlist");
  });
});

describe("links", () => {
  it("offers the tables with one column for a link to hold", () => {
    expect(linkTargets(TABLES).map((t) => t.name)).toEqual([
      "artist",
      "concert",
      "/app/playlist",
    ]);
  });
});

describe("a column's dialog", () => {
  it("knows which types it offers by name", () => {
    expect(isOfferedType("varchar")).toBe(true);
    expect(isOfferedType("USMALLINT")).toBe(false);
  });

  it("starts from the column as it is", () => {
    expect(columnDraft(concertColumn("seats"))).toEqual({
      name: "seats",
      type: "INTEGER",
      required: true,
      default: "0",
      link: null,
    });
    expect(columnDraft(concertColumn("act")).link).toBe("artist");
  });

  it("gives a linked column the type of the key it holds", () => {
    const draft = { ...NEW_COLUMN_DRAFT, link: "artist" };
    expect(draftType(TABLES, draft)).toBe("UUID");
    expect(draftType(TABLES, { ...NEW_COLUMN_DRAFT, type: " text " })).toBe(
      "text",
    );
  });

  it("adds a column as drafted", () => {
    expect(
      addColumnOperation("concert", {
        name: "Ticket price",
        type: "DOUBLE",
        required: true,
        default: " 0 ",
        link: null,
      }),
    ).toEqual({
      op: "addColumn",
      ...at,
      columnName: "Ticket_price",
      dataType: "DOUBLE",
      notNull: true,
      default: "0",
      link: null,
    });
  });

  it("leaves a linked column's type to the server, and names the target", () => {
    expect(
      addColumnOperation("concert", {
        ...NEW_COLUMN_DRAFT,
        name: "list",
        link: "/app/playlist",
      }),
    ).toMatchObject({
      dataType: null,
      link: { schemaName: "app", tableName: "playlist" },
    });
  });

  it("changes nothing for a draft left as it was", () => {
    for (const c of concert.columns) {
      expect(
        columnChangeOperations(TABLES, "concert", c, columnDraft(c)),
      ).toEqual([]);
    }
  });

  it("renames last, so every other change names the column as it is", () => {
    const venue = concertColumn("venue");
    expect(
      columnChangeOperations(TABLES, "concert", venue, {
        ...columnDraft(venue),
        name: "place",
        type: "BIGINT",
      }),
    ).toEqual([
      { op: "setColumnType", ...at, columnName: "venue", dataType: "BIGINT" },
      { op: "renameColumn", ...at, columnName: "venue", newName: "place" },
    ]);
  });

  it("sets a default before requiring a value", () => {
    const venue = concertColumn("venue");
    expect(
      columnChangeOperations(TABLES, "concert", venue, {
        ...columnDraft(venue),
        required: true,
        default: "'?'",
      }).map((o) => o.op),
    ).toEqual(["setColumnDefault", "setColumnNotNull"]);
  });

  it("stops requiring a value before taking the default away", () => {
    const seats = concertColumn("seats");
    expect(
      columnChangeOperations(TABLES, "concert", seats, {
        ...columnDraft(seats),
        required: false,
        default: "",
      }),
    ).toEqual([
      { op: "setColumnNotNull", ...at, columnName: "seats", notNull: false },
      { op: "setColumnDefault", ...at, columnName: "seats", default: null },
    ]);
  });

  it("unlinks before changing a type, and links after", () => {
    const act = concertColumn("act");
    // No longer a link: it becomes text.
    expect(
      columnChangeOperations(TABLES, "concert", act, {
        ...columnDraft(act),
        link: null,
        type: "VARCHAR",
      }).map((o) => o.op),
    ).toEqual(["setColumnLink", "setColumnType"]);
    // Text that becomes a link takes the key's type first.
    const venue = concertColumn("venue");
    expect(
      columnChangeOperations(TABLES, "concert", venue, {
        ...columnDraft(venue),
        link: "artist",
      }),
    ).toEqual([
      { op: "setColumnType", ...at, columnName: "venue", dataType: "UUID" },
      {
        op: "setColumnLink",
        ...at,
        columnName: "venue",
        link: { schemaName: "main", tableName: "artist" },
      },
    ]);
  });

  it("points a link elsewhere by taking it away and declaring it again", () => {
    const act = concertColumn("act");
    expect(
      columnChangeOperations(TABLES, "concert", act, {
        ...columnDraft(act),
        link: "/app/playlist",
      }).map((o) => (o.op === "setColumnLink" ? o.link : o.op)),
    ).toEqual([null, { schemaName: "app", tableName: "playlist" }]);
  });
});

describe("the Attachment type", () => {
  const attachment = { ...NEW_COLUMN_DRAFT, link: "/app/attachment" };

  it("is the link to app.attachment, never offered as a link", () => {
    expect(isAttachmentDraft(attachment)).toBe(true);
    expect(isAttachmentDraft(NEW_COLUMN_DRAFT)).toBe(false);
    expect(isAttachmentDraft(columnDraft(concertColumn("poster")))).toBe(true);
    expect(linkTargets(TABLES).map((t) => t.name)).not.toContain(
      "/app/attachment",
    );
  });

  it("takes the key's type, even without app.attachment in hand", () => {
    const chosen = { ...attachment, type: "BIGINT" };
    expect(draftType(TABLES, chosen)).toBe("VARCHAR");
    expect(draftType([], chosen)).toBe("VARCHAR");
  });

  it("adds a nullable link to app.attachment, whatever was left hidden", () => {
    const expected = {
      op: "addColumn",
      ...at,
      columnName: "cover",
      dataType: null,
      notNull: false,
      default: null,
      link: { schemaName: "app", tableName: "attachment" },
    };
    expect(
      addColumnOperation("concert", { ...attachment, name: "cover" }),
    ).toEqual(expected);
    // Required and Default, set before Attachment was chosen, are hidden.
    expect(
      addColumnOperation("concert", {
        ...attachment,
        name: "cover",
        type: "BIGINT",
        required: true,
        default: "'x'",
      }),
    ).toEqual(expected);
  });

  it("makes a text column an attachment field by linking it", () => {
    const venue = concertColumn("venue");
    expect(
      columnChangeOperations(TABLES, "concert", venue, {
        ...columnDraft(venue),
        link: "/app/attachment",
      }),
    ).toEqual([
      {
        op: "setColumnLink",
        ...at,
        columnName: "venue",
        link: { schemaName: "app", tableName: "attachment" },
      },
    ]);
  });

  it("makes a required column with a default optional first", () => {
    const seats = concertColumn("seats");
    expect(
      columnChangeOperations(TABLES, "concert", seats, {
        ...columnDraft(seats),
        link: "/app/attachment",
      }),
    ).toEqual([
      { op: "setColumnType", ...at, columnName: "seats", dataType: "VARCHAR" },
      { op: "setColumnNotNull", ...at, columnName: "seats", notNull: false },
      { op: "setColumnDefault", ...at, columnName: "seats", default: null },
      {
        op: "setColumnLink",
        ...at,
        columnName: "seats",
        link: { schemaName: "app", tableName: "attachment" },
      },
    ]);
  });

  it("leaves the ids behind as text when it becomes another type", () => {
    const poster = concertColumn("poster");
    const unlink = {
      op: "setColumnLink",
      ...at,
      columnName: "poster",
      link: null,
    };
    expect(
      columnChangeOperations(TABLES, "concert", poster, {
        ...columnDraft(poster),
        link: null,
        type: "VARCHAR",
      }),
    ).toEqual([unlink]);
    expect(
      columnChangeOperations(TABLES, "concert", poster, {
        ...columnDraft(poster),
        link: null,
        type: "BIGINT",
      }),
    ).toEqual([
      unlink,
      { op: "setColumnType", ...at, columnName: "poster", dataType: "BIGINT" },
    ]);
  });

  it("renames an attachment field as it would any column", () => {
    const poster = concertColumn("poster");
    expect(
      columnChangeOperations(TABLES, "concert", poster, {
        ...columnDraft(poster),
        name: "flyer",
      }),
    ).toEqual([
      { op: "renameColumn", ...at, columnName: "poster", newName: "flyer" },
    ]);
  });
});

describe("constraints", () => {
  it("lists a table's key first, then its unique constraints", () => {
    expect(tableConstraints(TABLES[0])).toEqual([
      { kind: "primaryKey", columns: ["id"] },
      { kind: "unique", columns: ["name"] },
    ]);
    expect(tableConstraints(TABLES[1])).toEqual([
      { kind: "primaryKey", columns: ["track", "artist"] },
    ]);
    expect(tableConstraints(TABLES[4])).toEqual([]);
  });

  it("lists a unique constraint over the key's own columns beside the key", () => {
    const table: SchemaTable = {
      ...TABLES[0],
      uniqueConstraints: [["id"], ["id"]],
    };
    expect(tableConstraints(table).map(constraintKey)).toEqual([
      "primaryKey:id",
      "unique:id",
    ]);
  });

  it("knows the columns of a key", () => {
    expect(inPrimaryKey(TABLES[1], "artist")).toBe(true);
    expect(inPrimaryKey(concert, "venue")).toBe(false);
    expect(inPrimaryKey(TABLES[4], "x")).toBe(false);
  });

  it("refuses a constraint with no columns, a second key and a duplicate", () => {
    expect(constraintProblem(concert, "unique", [])).toBe(
      "Choose at least one column.",
    );
    expect(constraintProblem(concert, "primaryKey", ["venue"])).toBe(
      "concert has a primary key already.",
    );
    expect(constraintProblem(concert, "unique", ["venue", "seats"])).toBe(
      "concert has that constraint already.",
    );
    expect(constraintProblem(concert, "unique", ["venue"])).toBeNull();
    expect(constraintProblem(TABLES[4], "primaryKey", ["x"])).toBeNull();
  });
});

describe("renameExpandedTable", () => {
  it("keeps what was open under a table's old name open under its new one", () => {
    expect(
      renameExpandedTable(
        {
          tables: true,
          "table:concert": true,
          "table:concert/fields": true,
          "table:concert/query/filter": true,
          "table:concerto": true,
          "preset:p1": true,
        },
        "concert",
        "gig",
      ),
    ).toEqual({
      tables: true,
      "table:gig": true,
      "table:gig/fields": true,
      "table:gig/query/filter": true,
      "table:concerto": true,
      "preset:p1": true,
    });
  });
});
