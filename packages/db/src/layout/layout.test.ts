import type { NodeDatabaseClient } from "#desktop/node-client.ts";
import { drizzle } from "drizzle-orm/node-sqlite";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";

import { countStatements } from "@zotlit/db-testing";
import type {
  ScenarioDatabase,
  ScenarioDatabaseOptions,
} from "@zotlit/db-testing/scenario";
import { openScenarioDatabase } from "@zotlit/db-testing/scenario";
import { objectContaining } from "@zotlit/shared/__fixtures__/matchers";
import { setLibraryLogSink } from "@zotlit/shared/logging";
import type { LibraryLogRecord } from "@zotlit/shared/logging";

import { readDatabaseLayout, readLayoutStamps } from "./index.ts";

import { connectClient } from "#desktop/node-client.ts";
import { relations } from "#drizzle/relations.ts";

afterEach(() => {
  setLibraryLogSink(undefined);
});

function openCopy(
  alter: (sqlite: DatabaseSync) => void = () => {},
  options: ScenarioDatabaseOptions = {},
): ScenarioDatabase<NodeDatabaseClient> {
  const copy = openScenarioDatabase(connectClient, options);
  alter(copy.sqlite);
  return copy;
}

function stamp(
  sqlite: DatabaseSync,
  versions: { userdata: number; compatibility: number },
): void {
  const update = sqlite.prepare(
    "update version set version = ? where schema = ?",
  );
  update.run(versions.userdata, "userdata");
  update.run(versions.compatibility, "compatibility");
}

describe("readDatabaseLayout", () => {
  it("reads the full layout and the stamps of a Zotero 10 copy", () => {
    using copy = openCopy();

    const layout = readDatabaseLayout(copy.db);

    expect(layout.missing).toEqual([]);
    expect(readLayoutStamps(copy.db)).toEqual({
      userdata: 131,
      compatibility: 9,
    });
    expect(layout.has("items", "clientVersion")).toBe(true);
    expect(layout.has("libraries", "clientVersion")).toBe(true);
  });

  it("reads the lowest layout as readable, without the columns of later migrations", () => {
    using copy = openCopy(undefined, { layout: "lowest" });

    const layout = readDatabaseLayout(copy.db);

    expect(layout.missing).toEqual([]);
    expect(readLayoutStamps(copy.db)).toEqual({
      userdata: 125,
      compatibility: 7,
    });
    expect(layout.has("items", "clientVersion")).toBe(false);
    expect(layout.has("libraries", "clientVersion")).toBe(false);
    expect(layout.has("libraries", "libraryID")).toBe(true);
  });

  it("decides by the columns of the lowest layout when its stamp is outside the supported range", () => {
    using copy = openCopy(
      (sqlite) => {
        sqlite.exec(
          "update version set version = 999 where schema = 'userdata'",
        );
      },
      { layout: "lowest" },
    );

    const layout = readDatabaseLayout(copy.db);

    expect(layout.missing).toEqual([]);
    expect(readLayoutStamps(copy.db).userdata).toBe(999);
    expect(layout.has("libraries", "clientVersion")).toBe(false);
  });

  it("names a manifest column that a copy stamped inside the supported range lacks", () => {
    using copy = openCopy((sqlite) => {
      stamp(sqlite, { userdata: 129, compatibility: 9 });
      sqlite.exec('alter table "fieldsCombined" drop column "custom"');
    });

    expect(readDatabaseLayout(copy.db).missing).toEqual([
      { table: "fieldsCombined", column: "custom" },
    ]);
    expect(readLayoutStamps(copy.db)).toEqual({
      userdata: 129,
      compatibility: 9,
    });
  });

  it.each([
    ["no stamps", "delete from version"],
    [
      "a userdata stamp above the supported range",
      "update version set version = 999 where schema = 'userdata'",
    ],
    [
      "a userdata stamp below the supported range",
      "update version set version = 1 where schema = 'userdata'",
    ],
  ])("reads the columns of a copy with %s as they are", (_case, sql) => {
    using copy = openCopy((sqlite) => sqlite.exec(sql));

    const layout = readDatabaseLayout(copy.db);

    expect(layout.missing).toEqual([]);
    expect(layout.has("items", "clientVersion")).toBe(true);
    expect(layout.has("libraries", "clientVersion")).toBe(true);
  });

  it("names a missing table once", () => {
    using copy = openCopy((sqlite) => {
      sqlite.exec('drop table "deletedItems"');
    });

    expect(readDatabaseLayout(copy.db).missing).toEqual([
      { table: "deletedItems", column: null },
    ]);
  });

  it("reads no stamps from a database without a version table", () => {
    using sqlite = new DatabaseSync(":memory:");
    sqlite.exec("create table notes (id integer primary key)");

    const db = drizzle({ client: sqlite, relations });
    const layout = readDatabaseLayout(db);

    expect(readLayoutStamps(db)).toEqual({
      userdata: null,
      compatibility: null,
    });
    expect(layout.missing).toContainEqual({ table: "items", column: null });
  });

  it.each([
    ["an empty database", ""],
    ["a database with only a foo table", "create table foo (id integer)"],
  ])("reads %s as no Zotero database", (_name, ddl) => {
    using sqlite = new DatabaseSync(":memory:");
    sqlite.exec(ddl);

    expect(
      readDatabaseLayout(drizzle({ client: sqlite, relations }))
        .isZoteroDatabase,
    ).toBe(false);
  });

  it("reads a Zotero copy that lacks a manifest column as a Zotero database", () => {
    using copy = openCopy((sqlite) => {
      sqlite.exec('alter table "fieldsCombined" drop column "custom"');
      sqlite.exec('drop table "deletedItems"');
    });

    const layout = readDatabaseLayout(copy.db);

    expect(layout.isZoteroDatabase).toBe(true);
    expect(layout.missing).not.toEqual([]);
  });

  it("reads the layout once for each copy", () => {
    using copy = openCopy();
    const statements = countStatements(copy.sqlite);

    const first = readDatabaseLayout(copy.db);
    const read = statements();
    copy.sqlite.exec('drop table "deletedItems"');
    const second = readDatabaseLayout(copy.db);

    expect(read).toBe(2);
    expect(statements()).toBe(read);
    expect(second).toBe(first);
    expect(second.missing).toEqual([]);
  });

  it("logs the userdata and compatibility versions once for each copy", () => {
    const records: LibraryLogRecord[] = [];
    setLibraryLogSink((record) => records.push(record));
    using copy = openCopy((sqlite) => {
      stamp(sqlite, { userdata: 140, compatibility: 12 });
    });

    readDatabaseLayout(copy.db);
    readDatabaseLayout(copy.db);

    expect(records).toEqual([
      expect.objectContaining({
        properties: objectContaining({
          userdata: 140,
          compatibility: 12,
        }),
      }),
    ]);
  });
});
