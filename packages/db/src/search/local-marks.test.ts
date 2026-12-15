import { sql } from "drizzle-orm";
import { SQLiteDialect } from "drizzle-orm/sqlite-core";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { compareChangeMarks } from "./local-marks.ts";

import { connectClient } from "#desktop/node-client.ts";

const dialect = new SQLiteDialect();

const counters = (libraries: number, version: number) => ({
  counters: Array.from({ length: libraries }, (_, n): [number, number] => [
    n + 1,
    version,
  ]),
});

describe("compareChangeMarks", () => {
  it.each([
    ["few", 99],
    ["most", 1],
  ])(
    "names the changed libraries in one statement text for any number of libraries when they hold %s of the items",
    (_, itemsIn) => {
      using sqlite = new DatabaseSync(":memory:");
      sqlite.exec(
        "create table items (itemID integer primary key, libraryID int not null, key text not null, clientVersion int not null default 0, unique (libraryID, key))",
      );
      const add = sqlite.prepare(
        "insert into items (libraryID, key) values (?, ?)",
      );
      for (let n = 0; n < 100; n++) add.run(itemsIn, `KEY${n}`);
      const db = connectClient(sqlite);
      const text = (libraries: number) => {
        const { source, filter } = compareChangeMarks(
          db,
          counters(libraries, 1),
          counters(libraries, 2),
        ).moved!;
        return dialect.sqlToQuery(
          sql`select i.itemID from ${source} where ${filter}`,
        ).sql;
      };

      expect(text(32)).toBe(text(1));
    },
  );
});
