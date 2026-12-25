import { readFileSync } from "node:fs";

import {
  insideMatch,
  insideUnits,
  unitMatch,
  unitQuery,
  unitTermText,
  unitTokens,
  unitWindowRanks,
  unitWindowRows,
} from "@zotlit/db/search";
import { textLengths } from "@zotlit/db/search/limits";
import { parseSearch } from "@zotlit/shared/search-string";

import type { Key } from "./bench-core.ts";
import { openLibrary } from "./node-library.ts";
// The cost of each statement of one key, in Node: what bounds the read of the word starts, the inside pass and the rows.
// Usage: node --import @zotlit/config/sql-register statements.ts <library.sqlite> <keys.json> <every nth key> <text start>
import { args, print } from "./script.ts";

const [LIBRARY, KEYS, STEP, START] = args("<library> <keys> [step] [start]");
const { sqlite, db } = openLibrary(LIBRARY!);
const keys = (JSON.parse(readFileSync(KEYS!, "utf8")) as Key[]).filter(
  (_, index) => index % Number(STEP) === 0,
);
const KINDS = ["annotation", "abstract"] as const;
const noRank = sqlite.prepare(
  "select rowid as unitID from unitIndex where unitIndex match ? order by rowid desc limit 2001",
);
const oneRank = sqlite.prepare(
  "select rowid, bm25(unitIndex, 2, 3, 1, 2) as rank from unitIndex where unitIndex match ? order by rowid desc limit 1",
);
const tables: Record<string, number[]> = {};
const time = <A>(name: string, run: () => A): A => {
  let best = Infinity;
  let value!: A;
  for (let i = 0; i < 3; i++) {
    const start = performance.now();
    value = run();
    best = Math.min(best, performance.now() - start);
  }
  (tables[name] ??= []).push(best);
  return value;
};
const wrong: string[] = [];
let skipped = 0;
for (const { text } of keys) {
  const terms = parseSearch(text, []).terms;
  const tokens = unitTokens(db, terms.flat().map(unitTermText));
  const query = unitQuery(terms, tokens, {
    kinds: KINDS,
    lengths: textLengths(Number(START)),
  });
  if (query === null) continue;
  const match = unitMatch(query);
  const ranks = time("starts: as next (bm25)", () =>
    unitWindowRanks(db, { match, window: 2000 }),
  );
  time("starts: the same rows, no bm25", () => noRank.all(match));
  time("starts: bm25 of one row (the count of each phrase)", () =>
    oneRank.get(match),
  );
  time("starts: no bm25, all rows", () =>
    sqlite
      .prepare("select count(*) from unitIndex where unitIndex match ?")
      .get(match),
  );
  time("rows: as next (joins)", () =>
    unitWindowRows(db, { ranks: ranks.ranks, libraryIDs: [1], hit: null }),
  );
  time("rows: unitIndexUnits alone", () =>
    sqlite
      .prepare(
        "select u.unitID, u.kind, u.key, u.itemID, u.parentItemID, u.libraryID from json_each(?) r cross join unitIndexUnits u on u.unitID = r.value",
      )
      .all(JSON.stringify(ranks.ranks.map(({ unitID }) => unitID))),
  );
  const inside = insideMatch(query);
  if (inside === null || ranks.more) continue;
  const strict = ranks.ranks.map(({ unitID }) => unitID);
  const limit = 2001 - strict.length;
  const now = time("inside: as next", () =>
    insideUnits(
      db,
      { ...inside, strict },
      { kinds: KINDS, within: undefined, libraryIDs: [1], hit: null, limit },
    ),
  );
  // One full-text query on the ends table for all words: it holds each whole word too, also a short one.
  const groups = query.positive.map((group) =>
    group.flatMap(({ text: word, inside: least, tokens: parts }) =>
      least !== null
        ? [`"${word}" *`]
        : parts.length === 1
          ? [`"${word}"`]
          : [],
    ),
  );
  if (
    query.excluded.length > 0 ||
    groups.some((group, at) => group.length !== query.positive[at]!.length)
  ) {
    skipped++;
    continue;
  }
  const ends = groups.map((group) => `(${group.join(" OR ")})`).join(" AND ");
  const one = time("inside: one query on the ends table", () =>
    insideUnits(
      db,
      { ...inside, words: null, either: [], ends, strict },
      { kinds: KINDS, within: undefined, libraryIDs: [1], hit: null, limit },
    ),
  );
  time("inside: that query alone, no rows", () =>
    sqlite
      .prepare("select count(*) from unitEnds where unitEnds match ?")
      .get(ends),
  );
  if (
    one.map(({ unitID }) => unitID).join() !==
    now.map(({ unitID }) => unitID).join()
  )
    wrong.push(`${text}: ${now.length} ${one.length}`);
}
print(
  "inside answers that differ",
  wrong.length,
  wrong.slice(0, 8),
  "skipped",
  skipped,
);
const at = (list: readonly number[], p: number) =>
  list
    .toSorted((a, b) => a - b)
    .at(Math.min(list.length - 1, Math.floor(p * list.length)))!
    .toFixed(2);
console.table(
  Object.entries(tables).map(([name, list]) => ({
    name,
    keys: list.length,
    mean: (list.reduce((a, b) => a + b, 0) / list.length).toFixed(2),
    p50: at(list, 0.5),
    p95: at(list, 0.95),
    max: at(list, 1),
  })),
);
