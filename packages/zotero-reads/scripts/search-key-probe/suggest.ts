import { Effect } from "effect";
import { writeFileSync } from "node:fs";

import { openLibrary, randomOf, share, STOP, wordsOf } from "./node-library.ts";
// Item 5. The citation suggester: in how many tries the wanted paper is in its 50 rows, and where.
// A try is a random paper and a part of 3 or 4 letters of a word (5 letters or more) of its title: the start of the
// word, or letters from inside it. Or it is the start of the family name of its first author. The read is fullTextSearch, as the suggester uses it.
// Usage: node --import @zotlit/config/sql-register suggest.ts <library.sqlite> <tries> <out.json>
import { args, print } from "./script.ts";

import { fullTextSearch } from "#worker/full-text.ts";
import { withItemQueryScheduler } from "#worker/item-scan.ts";

const [LIBRARY, TRIES, OUT] = args("<library> <tries> <out>");
const { sqlite, db } = openLibrary(LIBRARY!);
const next = randomOf(5);
const pick = <A>(list: readonly A[]) => list[Math.floor(next() * list.length)]!;
const titles = new Map(
  sqlite
    .prepare(
      "select d.itemID as id, s.title as title from itemIndexItems d join itemIndex s on s.rowid = d.itemID",
    )
    .all()
    .map((row) => [Number(row.id), String(row.title)]),
);
const ids = [...titles.keys()];
const surname = sqlite.prepare(
  "select c.lastName as name from itemCreators ic join creators c using (creatorID) where ic.itemID = ? order by ic.orderIndex limit 1",
);
const search = (query: string, limit: number) =>
  Effect.runPromise(
    withItemQueryScheduler(
      fullTextSearch((f) => Effect.sync(() => f(db)), {
        libraryIDs: [1],
        query,
        limit,
        slipTerms: 8,
      }),
    ),
  );
const strictCount = sqlite.prepare(
  "select count(*) as n from itemIndex where itemIndex match ?",
);

/** The rank of a paper by its title alone: the letters start a title word, then the letters are in a title word, a shorter word first, then an earlier word first. */
const byTitle =
  (part: string) =>
  (id: number): number[] => {
    const words = wordsOf(titles.get(id)!).map((word) => word.toLowerCase());
    const start = words.findIndex((word) => word.startsWith(part));
    if (start >= 0) return [0, words[start]!.length, start];
    const inside = words.findIndex((word) => word.includes(part));
    return inside >= 0 ? [1, words[inside]!.length, inside] : [2, 0, 0];
  };
const compare = (a: readonly number[], b: readonly number[]) =>
  [0, 1, 2]
    .map((part) => a[part]! - b[part]!)
    .find((difference) => difference !== 0) ?? 0;

const rows = [];
for (const letters of [3, 4])
  for (const place of ["title start", "title inside", "author start"] as const)
    for (let tries = 0; tries < Number(TRIES);) {
      const paper = pick(ids);
      const words = (
        place === "author start"
          ? wordsOf(String(surname.get(paper)?.name ?? "")).slice(0, 1)
          : wordsOf(titles.get(paper)!)
      ).filter(
        (word) =>
          word.length >= letters + (place === "author start" ? 0 : 2) &&
          !STOP.has(word.toLowerCase()),
      );
      if (words.length === 0) continue;
      const word = pick(words).toLowerCase();
      const at =
        place !== "title inside"
          ? 0
          : 1 + Math.floor(next() * (word.length - letters));
      const part = word.slice(at, at + letters);
      tries++;
      const shown = (await search(part, 50)).map(({ itemID }) => itemID);
      const all = (await search(part, 1_000_000)).map(({ itemID }) => itemID);
      const strict = Number(strictCount.get(`"${part}" OR "${part}" *`)!.n);
      const rank = all.indexOf(paper) + 1;
      const titleOrder = all
        .map((id) => ({ id, key: byTitle(part)(id) }))
        .toSorted((a, b) => compare(a.key, b.key));
      const insideByTitle = [
        ...all.slice(0, strict),
        ...all
          .slice(strict)
          .map((id) => ({ id, key: byTitle(part)(id) }))
          .toSorted((a, b) => compare(a.key, b.key))
          .map(({ id }) => id),
      ];
      rows.push({
        letters,
        place,
        part,
        word,
        shownPlace: shown.indexOf(paper) + 1,
        rank,
        matches: all.length,
        strict,
        titleRank: titleOrder.findIndex(({ id }) => id === paper) + 1,
        insideRank: insideByTitle.indexOf(paper) + 1,
      });
    }
writeFileSync(OUT!, JSON.stringify(rows));
const median = (list: readonly number[]) =>
  list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)];
const within = (list: readonly number[], limit: number) =>
  share(list.filter((rank) => rank > 0 && rank <= limit).length, list.length);
print(`${ids.length} papers`);
console.table(
  [
    ...Map.groupBy(
      rows,
      ({ letters, place }) => `${letters} letters, ${place}`,
    ),
  ].map(([group, tries]) => ({
    group,
    tries: tries.length,
    "in 50 (next)": within(
      tries.map((row) => row.shownPlace),
      50,
    ),
    "median rank": median(tries.map((row) => row.rank)),
    "median matches": median(tries.map((row) => row.matches)),
    "blind limit of 50": `${((100 * tries.reduce((sum, row) => sum + Math.min(1, 50 / row.matches), 0)) / tries.length).toFixed(0)}%`,
    "in 100": within(
      tries.map((row) => row.rank),
      100,
    ),
    "in 200": within(
      tries.map((row) => row.rank),
      200,
    ),
    "in 10 (next)": within(
      tries.map((row) => row.shownPlace),
      10,
    ),
    "title order, in 50": within(
      tries.map((row) => row.titleRank),
      50,
    ),
    "inside by title, in 50": within(
      tries.map((row) => row.insideRank),
      50,
    ),
  })),
);
