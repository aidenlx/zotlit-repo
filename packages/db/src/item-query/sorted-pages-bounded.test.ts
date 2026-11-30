import { expect, it } from "vitest";

import { openScenarioDatabase } from "@zotlit/db-testing/scenario";

import { createSortedQueryPages } from "./sorted-pages.ts";

import { connectClient } from "#desktop/node-client.ts";

type Row = {
  keys: [string, number];
  key: string;
  library: number;
  padding: string;
};

const compare = (a: Row, b: Row) => {
  if (a.keys[0] !== b.keys[0]) return a.keys[0] < b.keys[0] ? -1 : 1;
  if (a.keys[1] !== b.keys[1]) return b.keys[1] - a.keys[1];
  if (a.key !== b.key) return a.key < b.key ? -1 : 1;
  return a.library - b.library;
};

it.each(Array.from({ length: 17 }, (_, i) => 2 ** (i + 11)))(
  "matches the total-order bytes around run and merge thresholds at %i bytes",
  (budgetBytes) => {
    using scenario = openScenarioDatabase(connectClient);
    const padding = "x".repeat(
      Math.min(4096, Math.max(32, budgetBytes / 1024)),
    );
    const makeRow = (i: number): Row => ({
      keys: [
        ["école", "Ecole", "\u0000", "\ud800", "研究", '\\"'][
          Math.floor(i / 3) % 6
        ]!,
        Math.floor(i / 3) % 7,
      ],
      key: Math.floor(i / 3)
        .toString()
        .padStart(8, "0"),
      library: i % 3,
      padding,
    });
    const runChars = Math.max(128, Math.floor(budgetBytes / 16));
    let threshold = 0,
      chars = 0;
    while (chars + JSON.stringify(makeRow(threshold)).length <= runChars) {
      chars += JSON.stringify(makeRow(threshold++)).length + 1;
    }
    threshold = Math.max(1, threshold);
    for (const count of new Set([
      0,
      threshold - 1,
      threshold,
      threshold + 1,
      2 * threshold + 1,
      4 * threshold + 1,
      ...(budgetBytes <= 8192
        ? [8 * threshold + 1, 16 * threshold + 1, 32 * threshold + 1]
        : []),
    ])) {
      const input = Array.from({ length: count }, (_, i) =>
        makeRow(count - i - 1),
      );
      let seed = budgetBytes + count;
      for (let i = input.length - 1; i > 0; i--) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const j = seed % (i + 1);
        [input[i], input[j]] = [input[j]!, input[i]!];
      }
      const spool = createSortedQueryPages<Row, string>(scenario.db, {
        budgetBytes,
        compare,
        grouped: true,
        mergeStepSize: 7,
      });
      try {
        for (const row of input) Array.from(spool.add(row));
        expect([...spool.sort()].length).toBeGreaterThan(0);
        const output = [...spool.read()];
        const encoder = new TextEncoder();
        const actual = encoder.encode(JSON.stringify(output.flat()));
        const expected = encoder.encode(
          JSON.stringify(input.toSorted(compare)),
        );
        expect([...spool.read()].flat()).toEqual(output.flat());
        expect(actual.length).toBe(expected.length);
        expect(actual.every((byte, index) => byte === expected[index])).toBe(
          true,
        );
        expect(output.every((page) => page.length <= 500)).toBe(true);
        const pageChars = Math.max(128, Math.floor(budgetBytes / 512));
        expect(
          output.every(
            (page) =>
              page.length === 1 || JSON.stringify(page).length <= pageChars + 2,
          ),
        ).toBe(true);
        expect(JSON.stringify([...spool.read()].flat())).toBe(
          JSON.stringify(output.flat()),
        );
        spool.putGroup(0, "研究", count);
        expect(spool.groups.at(0)).toEqual({ value: "研究", count });
      } finally {
        spool.close();
      }
    }
    expect(
      scenario.db.get(
        "select (select count(*) from temp.query_rows) + (select count(*) from temp.query_groups) as n",
      ),
    ).toEqual({ n: 0 });
  },
);

it.each([2048, 4096, 8192, 32768, 262144])(
  "preserves stable ties across the compact-row run cap at %i bytes",
  (budgetBytes) => {
    using scenario = openScenarioDatabase(connectClient);
    const threshold = Math.floor(budgetBytes / 512);
    for (const count of [
      threshold - 1,
      threshold,
      threshold + 1,
      5 * threshold + 1,
      8 * threshold + 1,
      16 * threshold + 1,
      32 * threshold + 1,
    ]) {
      const input = Array.from({ length: count }, (_, i) => i % 17);
      const spool = createSortedQueryPages<number, never>(scenario.db, {
        budgetBytes,
        compare: () => 0,
        grouped: false,
        mergeStepSize: 1,
      });
      try {
        for (const row of input) Array.from(spool.add(row));
        expect([...spool.sort()].length).toBeGreaterThan(0);
        expect(JSON.stringify([...spool.read()].flat())).toBe(
          JSON.stringify(input),
        );
      } finally {
        spool.close();
      }
    }
  },
);
