import { writeFileSync } from "node:fs";
import { loadavg } from "node:os";

import { insidePages, matchingPages } from "@zotlit/db/pdf-text";
import {
  insideMatch,
  unitMatch,
  unitQuery,
  unitTermText,
  unitTokens,
} from "@zotlit/db/search";
import { textLengths } from "@zotlit/db/search/limits";
import { parseSearch } from "@zotlit/shared/search-string";

import { openLibrary, randomOf, STOP } from "./node-library.ts";
// The read of the PDF pages of one typed key, in Node as on the desktop. The words come from the pages, so they and the
// result file stay in .scratch. Usage: node --import @zotlit/config/sql-register bench-pages.ts <pages.sqlite> <searches per kind> <rounds> <out.json>
import { args, print } from "./script.ts";

const [PAGES, COUNT, ROUNDS, OUT] = args("<pages> <searches> <rounds> <out>");
const { sqlite, db } = openLibrary(PAGES!);
const next = randomOf(1739);
sqlite.exec(
  "create virtual table temp.terms using fts5vocab(main, pageIndex, row)",
);
const terms = sqlite
  .prepare("select term, doc from terms where doc between 20 and 8000")
  .all() as { term: string; doc: number }[];
const words = terms.filter(
  ({ term }) => /^[a-z]{4,14}$/u.test(term) && !STOP.has(term),
);
const total = words.reduce((sum, { doc }) => sum + doc, 0);
const word = () => {
  let at = next() * total;
  return words.find(({ doc }) => (at -= doc) <= 0)!.term;
};
const keys = [1, 2, 3].flatMap((count) =>
  Array.from({ length: Number(COUNT) }, () =>
    Array.from({ length: count }, word).join(" "),
  ).flatMap((text) =>
    Array.from(text, (_, end) => text.slice(0, end + 1))
      .filter((typed) => !typed.endsWith(" "))
      .map((text) => ({ text, words: count })),
  ),
);
// An input method gives a whole Chinese word at once. The first four are the words of the measure in the container.
const chinese = [
  ...new Set([
    ..."焦虑 研究 心理健康 抑郁".split(" "),
    ...terms
      .filter(({ term }) => /^\p{scx=Han}{2,4}$/u.test(term))
      .toSorted((a, b) => b.doc - a.doc)
      .slice(0, 60)
      .map(({ term }) => term),
  ]),
];
keys.push(...chinese.map((text) => ({ text, words: 0 })));
const rows = keys.map((key) => ({
  ...key,
  ms: [] as number[],
  starts: 0,
  inside: 0,
  pages: 0,
}));
const load = loadavg()[0]!;
for (let round = 0; round < Number(ROUNDS); round++)
  for (const row of rows) {
    const start = performance.now();
    const terms = parseSearch(row.text, []).terms;
    const query = unitQuery(
      terms,
      unitTokens(db, terms.flat().map(unitTermText)),
      { lengths: textLengths(3) },
    );
    if (query !== null) {
      const scope = { attachmentIDs: null, pagesOfFile: 3 };
      const found = matchingPages(db, "probe", {
        ...scope,
        match: unitMatch(query),
      });
      row.starts = performance.now() - start;
      const match = insideMatch(query);
      const inside =
        match === null ? [] : insidePages(db, "probe", { ...scope, match });
      row.pages = found.length + inside.length;
    }
    row.ms.push(performance.now() - start);
    row.inside = performance.now() - start - row.starts;
  }
const at = (list: readonly number[], p: number) =>
  list.toSorted((a, b) => a - b)[
    Math.min(list.length - 1, Math.floor(p * list.length))
  ]!;
const middle = rows.map((row) => ({ ...row, mid: at(row.ms, 0.5) }));
const report = (name: string, own: typeof middle) => {
  const slow = own
    .toSorted((a, b) => b.mid - a.mid)
    .slice(0, Math.ceil(own.length / 10));
  const mean = (list: typeof middle, of: "starts" | "inside") =>
    (list.reduce((sum, row) => sum + row[of], 0) / list.length).toFixed(1);
  return {
    keys: name,
    count: own.length,
    p50: at(
      own.map(({ mid }) => mid),
      0.5,
    ).toFixed(1),
    p95: at(
      own.map(({ mid }) => mid),
      0.95,
    ).toFixed(1),
    max: at(
      own.map(({ mid }) => mid),
      1,
    ).toFixed(1),
    "slowest 10 %: starts": mean(slow, "starts"),
    inside: mean(slow, "inside"),
  };
};
console.table([
  report(
    "all Latin",
    middle.filter(({ words }) => words > 0),
  ),
  report(
    "a Chinese word",
    middle.filter(({ words }) => words === 0),
  ),
  ...[1, 2, 3].map((count) =>
    report(
      `${count} words`,
      middle.filter(({ words }) => words === count),
    ),
  ),
  ...[1, 2, 3, 4].map((letters) =>
    report(
      `one word, ${letters} letters`,
      middle.filter(({ text, words }) => words > 0 && text.length === letters),
    ),
  ),
]);
for (const row of middle.filter(({ words }) => words === 0).slice(0, 4))
  print(
    row.text,
    "pages",
    row.pages,
    "ms by round",
    row.ms.map((ms) => ms.toFixed(1)).join(" / "),
  );
print("load", load.toFixed(1), loadavg()[0]!.toFixed(1));
writeFileSync(OUT!, JSON.stringify({ load, rows }));
