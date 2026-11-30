import { sql } from "drizzle-orm";
import { expect, it } from "vitest";

import { openScenarioDatabase } from "@zotlit/db-testing/scenario";

import { createSortedQueryPages } from "./sorted-pages.ts";

import { connectClient } from "#desktop/node-client.ts";

it("keeps collation and stable ties across spill pages and deletes only its own tables", () => {
  using scenario = openScenarioDatabase(connectClient);
  const compareText = new Intl.Collator("en", { sensitivity: "base" });
  const compare = (
    a: { name: string; id: number },
    b: { name: string; id: number },
  ) => compareText.compare(a.name, b.name);
  const make = () =>
    createSortedQueryPages<{ name: string; id: number }, string>(scenario.db, {
      budgetBytes: 131072,
      mergeStepSize: 7,
      grouped: true,
      compare,
    });
  const left = make(),
    right = make();
  const data = Array.from({ length: 71 }, (_, id) => ({
    name: ["école", "Ecole", "Apple", "pear"][id % 4]!,
    id,
  }));
  for (const row of data) {
    Array.from(left.add(row));
    Array.from(right.add(row));
  }
  const sorting = left.sort();
  expect(sorting.next().done).toBe(false);
  left.close();
  expect(Array.from(right.sort()).length).toBeGreaterThan(0);
  expect([...right.read()].flat()).toEqual([...data].sort(compare));
  right.putGroup(0, "école", 5);
  expect([...right.groups]).toEqual([{ value: "école", count: 5 }]);
  expect(() =>
    Array.from(right.add({ name: "A".repeat(1024 ** 2), id: 72 })),
  ).toThrow(RangeError);
  right.close();
  expect(
    scenario.db.all(
      "select name from sqlite_temp_master where name glob 'query_*'",
    ),
  ).toEqual([]);
});

it("returns the same JSON value form when rows fit or spill", () => {
  using scenario = openScenarioDatabase(connectClient);
  const input = Array.from({ length: 17 }, (_, id) => ({
    id,
    missing: undefined,
    keys: [-0, Number.MAX_SAFE_INTEGER, 2 ** 60, null],
    text: "\ud800研究\u0000",
    nested: [undefined, -0],
  }));
  const expected = JSON.parse(JSON.stringify(input)) as typeof input;
  for (const budgetBytes of [2048, 128 * 1024 ** 2]) {
    const spool = createSortedQueryPages<(typeof input)[number], never>(
      scenario.db,
      {
        budgetBytes,
        compare: (a, b) => a.id - b.id,
        grouped: false,
        mergeStepSize: 7,
      },
    );
    try {
      for (const row of input.toReversed()) Array.from(spool.add(row));
      Array.from(spool.sort());
      expect([...spool.read()].flat()).toStrictEqual(expected);
      expect([...spool.read()].flat()).toStrictEqual(expected);
    } finally {
      spool.close();
    }
  }
});
it.each(["add", "sort"] as const)(
  "bounds starting-run comparisons and writes in %s and permits a foreground read",
  (phase) => {
    using scenario = openScenarioDatabase(connectClient);
    let comparisons = 0;
    const spool = createSortedQueryPages<number, never>(scenario.db, {
      budgetBytes: 32768,
      compare: (a, b) => {
        comparisons++;
        return a - b;
      },
      grouped: false,
      mergeStepSize: 7,
    });
    try {
      for (let row = 64; row > 0; row--) Array.from(spool.add(row));
      const work = phase === "add" ? spool.add(0) : spool.sort();
      let steps = 0;
      let readDuringSort = false;
      let readDuringWrite = false;
      for (;;) {
        const before = comparisons;
        const next = work.next();
        expect(comparisons - before).toBeLessThanOrEqual(21);
        if (next.done) break;
        steps++;
        const tables = scenario.db.all<{ name: string }>(
          "select name from sqlite_temp_master where name glob 'query_rows_*'",
        );
        const pages = Number(
          scenario.db.get<{ n: number }>(
            sql`select count(*) as n from ${sql.identifier(tables[0]!.name)}`,
          )!.n,
        );
        const libraries = scenario.db.all(
          "select libraryID from libraries order by libraryID",
        );
        expect(libraries.length).toBeGreaterThan(0);
        if (comparisons > 0 && pages === 0) readDuringSort = true;
        if (pages > 0 && pages < 32) readDuringWrite = true;
      }
      expect(steps).toBeGreaterThan(1);
      expect(readDuringSort).toBe(true);
      expect(readDuringWrite).toBe(phase === "add");
    } finally {
      spool.close();
    }
  },
);
