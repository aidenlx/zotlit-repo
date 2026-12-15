import type { ZoteroDatabase } from "#client/database.ts";
import { sql } from "drizzle-orm";
import { SQLiteDialect } from "drizzle-orm/sqlite-core";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { compareChangeMarks } from "./local-marks.ts";

import { connectClient } from "#desktop/node-client.ts";

const dialect = new SQLiteDialect();

function movedIn(libraries: number) {
  const counters = (version: number) => ({
    counters: Array.from({ length: libraries }, (_, n): [number, number] => [
      n + 1,
      version,
    ]),
  });
  return compareChangeMarks({} as ZoteroDatabase, counters(1), counters(2))
    .moved!;
}

describe("compareChangeMarks", () => {
  it("names the moved libraries in one statement text for any number of libraries", () => {
    const text = (libraries: number) => {
      const { source, filter } = movedIn(libraries);
      return dialect.sqlToQuery(
        sql`select i.itemID from ${source} where ${filter}`,
      );
    };
    const one = text(1);
    const many = text(32);

    expect(many.sql).toBe(one.sql);
    expect(JSON.parse(String(many.params[0]))).toHaveLength(32);
  });

  it("reads items in one pass and finds the moved library of each row by an index of the moved list", () => {
    const sqlite = new DatabaseSync(":memory:");
    sqlite.exec(
      "create table items (itemID integer primary key, libraryID int not null, key text not null, clientVersion int not null default 0, unique (libraryID, key))",
    );
    const db = connectClient(sqlite);
    const { source, filter } = movedIn(32);

    const plan = db
      .all<{ detail: string }>(
        sql`explain query plan select i.itemID from ${source} where ${filter}`,
      )
      .map((row) => row.detail);
    sqlite.close();

    expect(
      plan.filter((detail) => /^(?:SCAN|SEARCH) i\b/.test(detail)),
    ).toEqual(["SCAN i"]);
    expect(plan).toContain(
      "SEARCH m USING AUTOMATIC COVERING INDEX (libraryID=?)",
    );
  });
});
