import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, expect, it } from "vitest";

import { createFixtureSchema } from "@zotlit/db-testing";
import { openPristineDatabase } from "@zotlit/db-testing/scenario";

const root = mkdtempSync(join(tmpdir(), "zotlit-fixture-schema-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const FILE_CHANGE_COUNTER_OFFSET = 24;

it("creates the fixture schema of a new database file in one commit", () => {
  const path = join(root, "zotero.sqlite");
  {
    using sqlite = new DatabaseSync(path);
    createFixtureSchema(sqlite);
  }
  expect(readFileSync(path).readUInt32BE(FILE_CHANGE_COUNTER_OFFSET)).toBe(1);
});

const indexedColumns = (db: DatabaseSync, table: string): string[] =>
  db
    .prepare(
      `select (select group_concat(ii.name, ',' order by ii.seqno) from pragma_index_info(il.name) as ii) as columns
        from pragma_index_list(?) as il`,
    )
    .all(table)
    .map((row) => String(row.columns));

const tableColumns = (db: DatabaseSync, table: string) =>
  db
    .prepare("select name, type, pk from pragma_table_info(?)")
    .all(table)
    .map((row) => ({
      name: String(row.name),
      rowid:
        Number(row.pk) === 1 && String(row.type).toLowerCase() === "integer",
    }));

it("has an index on the columns of each index of a database that Zotero made, so that a statement on the fixture reads by the indexes that it reads by on a Zotero file", () => {
  using fixture = new DatabaseSync(":memory:");
  createFixtureSchema(fixture);
  using zotero = openPristineDatabase();
  const tables = fixture
    .prepare("select name from sqlite_schema where type = 'table'")
    .all()
    .map((row) => String(row.name));
  const missing = tables.flatMap((table) => {
    const columns = tableColumns(fixture, table);
    const rowid = columns.find((column) => column.rowid)?.name;
    const kept = indexedColumns(fixture, table);
    return indexedColumns(zotero, table)
      .filter((names) =>
        names
          .split(",")
          .every((name) => columns.some((column) => column.name === name)),
      )
      .filter((names) => names !== rowid && !kept.includes(names))
      .map((names) => `${table} (${names})`);
  });
  expect(missing).toEqual([]);
});
