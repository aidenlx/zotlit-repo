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

const indexes = (db: DatabaseSync, table: string) =>
  db
    .prepare(
      `select il."unique" as isUnique, (select group_concat(ii.name, ',' order by ii.seqno) from pragma_index_info(il.name) as ii) as columns
        from pragma_index_list(?) as il`,
    )
    .all(table)
    .map((row) => ({
      columns: String(row.columns),
      unique: Number(row.isUnique) === 1,
    }));

const tableColumns = (db: DatabaseSync, table: string) =>
  db
    .prepare("select name, type, pk from pragma_table_info(?)")
    .all(table)
    .map((row) => ({
      name: String(row.name),
      rowid:
        Number(row.pk) === 1 && String(row.type).toLowerCase() === "integer",
    }));

function compareIndexes() {
  using fixture = new DatabaseSync(":memory:");
  createFixtureSchema(fixture);
  using zotero = openPristineDatabase();
  const tables = fixture
    .prepare("select name from sqlite_schema where type = 'table'")
    .all()
    .map((row) => String(row.name));
  return tables.flatMap((table) => {
    const columns = tableColumns(fixture, table);
    const rowid = columns.find((column) => column.rowid)?.name;
    const kept = indexes(fixture, table);
    return indexes(zotero, table)
      .filter((index) => index.columns !== rowid)
      .map((index) => ({
        name: `${table} (${index.columns})`,
        columnsKept: index.columns
          .split(",")
          .every((name) => columns.some((column) => column.name === name)),
        kept: kept.some((other) => other.columns === index.columns),
        uniqueKept:
          !index.unique ||
          kept.some((other) => other.columns === index.columns && other.unique),
      }));
  });
}

it("has an index on the columns of each index of a database that Zotero made on its tables, except collections (synced), a column that it does not have", () => {
  const indexes = compareIndexes();

  expect(
    indexes.filter((index) => !index.columnsKept).map((index) => index.name),
  ).toEqual(["collections (synced)"]);
  expect(
    indexes
      .filter((index) => index.columnsKept && !index.kept)
      .map((index) => index.name),
  ).toEqual([]);
});

it("keeps each unique key of a database that Zotero made, except creators (lastName, firstName, fieldMode) and itemDataValues (value), because test seeds hold equal names and equal values", () => {
  expect(
    compareIndexes()
      .filter((index) => index.kept && !index.uniqueKept)
      .map((index) => index.name),
  ).toEqual([
    "itemDataValues (value)",
    "creators (lastName,firstName,fieldMode)",
  ]);
});
