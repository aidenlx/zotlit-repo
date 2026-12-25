import { Effect } from "effect";
import { writeFileSync } from "node:fs";

import type { SearchHit } from "@zotlit/item-query";
import { SEARCH_KINDS } from "@zotlit/item-query";
import { parseSearch } from "@zotlit/shared/search-string";

import { openLibrary, randomOf, share, STOP, wordsOf } from "./node-library.ts";
// Item 4. The order of the first 10 papers for a word of 3 letters: the rule of next against candidate rules.
// Set "title start": the first 3 letters of a word (5 letters or more) of the title of a random paper; the wanted paper
// is that paper. Set "acronym": a word of 2 or 3 capital letters that is a whole word in an abstract or a highlight of
// a random paper; each paper that holds the whole word is wanted, in the record or in a text.
// Usage: node --import @zotlit/config/sql-register order.ts <library.sqlite> <starts> <acronyms> <out.json>
import { args, print } from "./script.ts";

import { withItemQueryScheduler } from "#worker/item-scan.ts";
import { findUnits } from "#worker/unit-search.ts";

const [LIBRARY, STARTS, ACRONYMS, OUT] = args(
  "<library> <starts> <acronyms> <out>",
);
const { sqlite, db } = openLibrary(LIBRARY!);
const next = randomOf(4);
const titles = new Map(
  sqlite
    .prepare(
      "select d.itemID as id, s.title as title from itemIndexItems d join itemIndex s on s.rowid = d.itemID",
    )
    .all()
    .map((row) => [Number(row.id), String(row.title)]),
);
const ids = [...titles.keys()];
const pick = <A>(list: readonly A[]) => list[Math.floor(next() * list.length)]!;
const KINDS = ["item", "annotation", "abstract"] as const;

interface Hit {
  readonly paper: number;
  readonly kind: string;
  readonly whole: boolean;
  readonly place: number;
}
const wholeUnits = sqlite.prepare(
  "select u.itemID as id from unitIndex join unitIndexUnits u on u.unitID = unitIndex.rowid where unitIndex match ?",
);
const wholeItems = sqlite.prepare(
  "select rowid as id from itemIndex where itemIndex match ?",
);
const startUnits = sqlite.prepare(
  "select count(*) as n from unitIndex where unitIndex match ?",
);

async function read(
  text: string,
): Promise<{ hits: Hit[]; wholeCount: number; startCount: number }> {
  const found = await Effect.runPromise(
    withItemQueryScheduler(
      findUnits(
        (f) => Effect.sync(() => f(db)),
        {
          terms: parseSearch(text, []).terms,
          kinds: KINDS,
          libraryIDs: [1],
          hit: null,
        },
        {
          items: { _tag: "Ready", updating: false },
          unitsUpdating: false,
          textStart: 3,
        },
      ),
    ),
  );
  const quoted = `"${text}"`;
  const units = new Set(wholeUnits.all(quoted).map((row) => Number(row.id)));
  const items = new Set(wholeItems.all(quoted).map((row) => Number(row.id)));
  return {
    hits: found.hits
      .filter((hit) => !hit.inside)
      .map((hit: SearchHit, place) => ({
        paper: hit.parentItemID,
        kind: hit.kind,
        whole: (hit.kind === "item" ? items : units).has(hit.itemID),
        place,
      })),
    wholeCount: units.size,
    startCount: Number(startUnits.get(`${quoted} *`)!.n),
  };
}

const kindPlace = (hit: Hit) =>
  (SEARCH_KINDS as readonly string[]).indexOf(hit.kind);
const byKind = (hits: readonly Hit[]) =>
  hits.toSorted(
    (a, b) => Math.sign(kindPlace(a) - kindPlace(b)) * 1e9 + a.place - b.place,
  );
const papersOf = (hits: readonly Hit[]) => {
  const seen = new Map<number, Hit>();
  for (const hit of hits) if (!seen.has(hit.paper)) seen.set(hit.paper, hit);
  return [...seen.values()];
};
/** The share of the texts with a word that starts with the letters in which the whole word stands. */
const SHARES = [0.1, 0.2, 0.3, 0.5];
type Rule = (
  read: { hits: Hit[]; wholeCount: number; startCount: number },
  typed: string,
) => Hit[];
const interleaved: Rule = ({ hits }) => {
  const first = hits.filter((hit) => hit.kind === "item" && hit.whole);
  const starts = hits.filter((hit) => hit.kind === "item" && !hit.whole);
  const texts = hits.filter((hit) => hit.kind !== "item" && hit.whole);
  const rest = byKind(hits.filter((hit) => hit.kind !== "item" && !hit.whole));
  const mixed: Hit[] = [];
  for (let i = 0; i < Math.max(starts.length, texts.length); i++) {
    if (i < starts.length) mixed.push(starts[i]!);
    if (i < texts.length) mixed.push(texts[i]!);
  }
  return [...first, ...mixed, ...rest];
};
const RULES: Record<string, Rule> = {
  "next: whole word in any text first": ({ hits }) => hits,
  "A: kind first (before #1739)": ({ hits }) => byKind(hits),
  "B: capitals keep the rule of next, else A": ({ hits }, typed) =>
    typed === typed.toUpperCase() ? hits : byKind(hits),
  "C: title starts and whole words in turns": interleaved,
  ...Object.fromEntries(
    SHARES.map((least) => [
      `D${least * 100}: the rule of next only when the whole word is in ${least * 100} % of the texts with the start, else A`,
      ({ hits, wholeCount, startCount }: Parameters<Rule>[0]) =>
        wholeCount >= least * startCount ? hits : byKind(hits),
    ]),
  ),
};

const titleStarts: { typed: string; wanted: Set<number>; word: string }[] = [];
const seen = new Set<string>();
while (titleStarts.length < Number(STARTS)) {
  const paper = pick(ids);
  const words = wordsOf(titles.get(paper)!).filter(
    (word) => word.length >= 5 && !STOP.has(word.toLowerCase()),
  );
  if (words.length === 0) continue;
  const word = pick(words).toLowerCase();
  const typed = word.slice(0, 3);
  if (seen.has(typed)) continue;
  seen.add(typed);
  titleStarts.push({ typed, wanted: new Set([paper]), word });
}
const texts = sqlite
  .prepare("select n.text as text from itemAnnotations n order by itemID")
  .all()
  .map((row) => String(row.text));
const acronyms: { typed: string; wanted: Set<number>; word: string }[] = [];
const seenAcronym = new Set<string>();
for (
  let tries = 0;
  acronyms.length < Number(ACRONYMS) && tries < 200_000;
  tries++
) {
  const found = pick(texts).match(
    /(?<![\p{L}\p{N}-])[A-Z]{2,3}(?![\p{L}\p{N}-])/gu,
  );
  if (!found || found.length > 3) continue;
  const word = pick(found);
  if (seenAcronym.has(word) || STOP.has(word.toLowerCase())) continue;
  seenAcronym.add(word);
  const whole = new Set([
    ...wholeItems.all(`"${word}"`).map((row) => Number(row.id)),
    ...sqlite
      .prepare(
        "select u.parentItemID as id from unitIndex join unitIndexUnits u on u.unitID = unitIndex.rowid where unitIndex match ?",
      )
      .all(`"${word}"`)
      .map((row) => Number(row.id)),
  ]);
  acronyms.push({ typed: word, wanted: whole, word });
}
const out: Record<string, unknown> = { library: LIBRARY, papers: ids.length };
for (const [set, tries] of [
  ["title start", titleStarts],
  ["acronym, typed in capitals", acronyms],
  [
    "acronym, typed in small letters",
    acronyms.map((entry) => ({ ...entry, typed: entry.typed.toLowerCase() })),
  ],
] as const) {
  const reads: ((typeof tries)[number] & {
    read: Awaited<ReturnType<typeof read>>;
  })[] = [];
  for (const entry of tries)
    reads.push({ ...entry, read: await read(entry.typed) });
  const base = reads.map(({ read, typed }) =>
    papersOf(RULES["next: whole word in any text first"]!(read, typed))
      .slice(0, 10)
      .map(({ paper }) => paper)
      .join(),
  );
  out[set] = Object.fromEntries(
    Object.entries(RULES).map(([name, rule]) => {
      let first = 0,
        ten = 0,
        thirty = 0,
        changed = 0,
        titleHits = 0,
        shown = 0,
        holds = 0,
        fullTen = 0;
      const places: number[] = [];
      for (const [at, { read, typed, wanted }] of reads.entries()) {
        const papers = papersOf(rule(read, typed));
        const top = papers.slice(0, 10);
        const place = papers.findIndex(({ paper }) => wanted.has(paper));
        if (place === 0) first++;
        if (place >= 0 && place < 10) ten++;
        if (place >= 0 && place < 30) thirty++;
        places.push(place < 0 ? 9999 : place + 1);
        if (top.map(({ paper }) => paper).join() !== base[at]) changed++;
        shown += top.length;
        titleHits += top.filter(({ paper }) =>
          wordsOf(titles.get(paper)!).some((word) =>
            word.toLowerCase().startsWith(typed.toLowerCase()),
          ),
        ).length;
        holds += top.filter(({ paper }) => wanted.has(paper)).length;
        if (
          top.length > 0 &&
          top.every(({ kind, whole }) => kind !== "item" && whole)
        )
          fullTen++;
      }
      const sorted = places.toSorted((a, b) => a - b);
      return [
        name,
        {
          tries: tries.length,
          "wanted first": share(first, tries.length),
          "wanted in 10": share(ten, tries.length),
          "wanted in 30": share(thirty, tries.length),
          "median place": sorted[Math.floor(sorted.length / 2)],
          "first 10 differ from next": share(changed, tries.length),
          "rows of the first 10 with a title word that starts so": share(
            titleHits,
            shown,
          ),
          "rows of the first 10 that hold the wanted word": share(holds, shown),
          "first 10 are all texts with the whole word": share(
            fullTen,
            tries.length,
          ),
        },
      ];
    }),
  );
  out[`${set} texts`] = reads.map(
    ({ typed, word, read: { wholeCount, startCount } }) => ({
      typed,
      word,
      wholeCount,
      startCount,
    }),
  );
}
writeFileSync(OUT!, JSON.stringify(out, null, 1));
for (const set of [
  "title start",
  "acronym, typed in capitals",
  "acronym, typed in small letters",
]) {
  print(`\n${ids.length} papers, ${set}`);
  console.table(
    Object.entries(out[set] as Record<string, object>).map(([rule, row]) => ({
      rule: rule.slice(0, 34),
      ...Object.fromEntries(
        Object.entries(row).map(([key, value]) => [key.slice(0, 26), value]),
      ),
    })),
  );
}
