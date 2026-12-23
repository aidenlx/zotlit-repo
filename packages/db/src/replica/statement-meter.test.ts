import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { installStatementMeter } from "./__fixtures__/statement-meter.ts";

const meter = installStatementMeter();

function table() {
  const db = new DatabaseSync(":memory:");
  db.exec("create table records (n integer primary key)");
  return db;
}

const COUNT =
  "with recursive n(i) as (select 1 union all select i + 1 from n where i < ?)";

describe("the statement meter", () => {
  it("finds a write statement that changes 201 rows", () => {
    using db = table();
    db.prepare(`${COUNT} insert into records (n) select i from n`).run(201);
    expect(meter.take().map(({ kind, size }) => [kind, size])).toEqual([
      ["rows", 201],
    ]);
  });

  it("finds a write statement that binds 201 records", () => {
    using db = table();
    db.prepare(
      "delete from records where n in (select value from json_each(?))",
    ).run(JSON.stringify(Array.from({ length: 201 }, (_, n) => n)));
    expect(meter.take().map(({ kind, size }) => [kind, size])).toEqual([
      ["records", 201],
    ]);
  });

  it("finds a write statement that returns 201 rows", () => {
    using db = table();
    db.exec(
      `${COUNT.replace("?", "201")} insert into records (n) select i from n`,
    );
    db.prepare("delete from records returning n").all();
    expect(meter.take().map(({ kind, size }) => [kind, size])).toEqual([
      ["rows", 201],
      ["returned", 201],
    ]);
  });

  it("counts the records, not the rows, of a table where one record owns many rows", () => {
    using db = table();
    db.exec("create table itemTags (itemID integer, tagID integer)");
    const tag = db.prepare(
      `${COUNT} insert into itemTags (itemID, tagID) select j.value, i from n cross join json_each(?) as j`,
    );
    tag.run(201, JSON.stringify([1]));
    expect(meter.take()).toEqual([]);
    tag.run(1, JSON.stringify(Array.from({ length: 201 }, (_, n) => n)));
    expect(meter.take().map(({ kind, size }) => [kind, size])).toEqual([
      ["records", 201],
    ]);
  });

  it("measures 200 rows of a write statement as allowed", () => {
    using db = table();
    db.prepare(`${COUNT} insert into records (n) select i from n`).run(200);
    expect(meter.take()).toEqual([]);
  });
});
