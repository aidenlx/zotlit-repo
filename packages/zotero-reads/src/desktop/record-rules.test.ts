import { Buffer } from "node:buffer";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import type { ZoteroWriteDatabase } from "@zotlit/db";
import { parseItemDate } from "@zotlit/db";
import { createFixtureSchema } from "@zotlit/db-testing";
import { connectClient } from "@zotlit/db/client/node";
import { openWasmClient } from "@zotlit/db/client/wasm";
import {
  followLocalSearchIndex,
  writePendingSearchRecords,
} from "@zotlit/db/search";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";

import { loadSearchTokenizer } from "./search-tokenizer.ts";

import { searchSource } from "#__fixtures__/full-text-search.ts";
import { matchRuleSeed } from "#__fixtures__/match-rules.ts";
import { loadSearchEngine } from "#__fixtures__/web-api.ts";

const LIBRARY = hostLibrary();
const BATCH_ROWS = 50;
const YEAR_CHUNK = 2_000;
const GENERATED_DATES = 200_000;
const SEED = 12_345;

interface Opened extends Disposable {
  readonly db: ZoteroWriteDatabase;
}

interface Engine {
  readonly name: string;
  readonly skip: string | null;
  open(seed?: string): Promise<Opened>;
}

const ENGINES: readonly Engine[] = [
  {
    name: "node:sqlite with the Search Tokenizer library",
    skip:
      LIBRARY === null
        ? `no Search Tokenizer library for ${process.platform} ${process.arch}`
        : null,
    open: async (seed) => {
      const sqlite = new DatabaseSync(":memory:", { allowExtension: true });
      loadSearchTokenizer(sqlite, LIBRARY!);
      createFixtureSchema(sqlite);
      if (seed !== undefined) sqlite.exec(seed);
      return {
        db: connectClient(sqlite),
        [Symbol.dispose]: () => sqlite.close(),
      };
    },
  },
  {
    name: "the SQLite Engine",
    skip: null,
    open: async (seed) => {
      const sqlite = await loadSearchEngine();
      const client = openWasmClient(sqlite, { file: "rules.sqlite" });
      createFixtureSchema(client);
      if (seed !== undefined) client.exec(seed);
      return {
        db: client.db,
        [Symbol.dispose]: () => {
          client.close();
          sqlite.close();
        },
      };
    },
  },
];

const NAME_ROWS = [
  ["cmn", "Li Wei"],
  ["cmn-Hans", "Li Wei"],
  ["chi", "Li Wei"],
  ["zh-guoyu", "Li Wei"],
  ["jar", "Wei Li"],
] as const;

const namePapers = NAME_ROWS.map(([language], index) => ({
  key: `RULE000${index}`,
  itemType: "journalArticle" as const,
  title: `Name order rule ${language}`,
  creators: [["Wei", "Li"] as const],
  year: "2020",
  venue: null,
  court: null,
  citationKey: "",
  language,
}));

const HAND_DATES = [
  "",
  "2019",
  "2019-05-00 May 2019",
  "forthcoming",
  "n.d.",
  "nd",
  "in press",
  "0000-00-00 Spring 2003",
  "0000-00-00 n.d.",
  "May 5, 1999",
  "1999-12-31 1999-12-31",
  "c. 1850",
  "2019/2020",
  "2019-2020",
  "1999–2001",
  "2019-05-00 2019-05/2019-07",
  "Winter 87",
  "12/25/2004",
  "Ａ2020",
  "２０２０",
  "0987-00-00 987",
  "987",
  "0042-00-00 42",
  "0005-03-00 March 5",
  "0999-12-31 999-12-31",
  "0044-03-15 15 March 44 BC",
  "44 BC",
  "-0044",
  "-0044-03-15",
  "0000-03-15 15 March 44 BCE",
  "300 BCE",
  "1200 BCE",
  "2000 BCE",
  "令和3年",
  "令和3年5月",
  "民國109年",
  "平成30年",
  "1400 AH",
  "1445-09-01 1 Ramadan 1445",
  "5784",
  "5784-00-00 5784",
  "2563 BE",
  "2020年5月",
  "2020年",
  "2020-05-00 2020年5月",
  "Spring 2003",
  "0000-00-00 Winter",
  "2003 Winter",
  "Summer/Fall 1998",
  "2015-03-02 10:20",
  "2015-03-02 10:20:30",
  "2015-03-02 24:00",
  "2015-03-02 10:60",
  "2015-03-02T10:20:30Z",
  "2015-03-02",
  "2015-03",
  "2015-3-2",
  "2015-13-01 x",
  "2015-00-15 15 2015",
  "2015-02-31 Feb 31 2015",
  "2015-12-32 x",
  "2015-10-00 x",
  "x2003",
  "2003_",
  "20031",
  "1999a",
  "a1999",
  "1999.",
  "(1999)",
  "[1999]",
  "©1999",
  "1999-",
  "é1999",
  "1999é",
  "3000",
  "0999",
  "999",
  "1000",
  "2999",
  "0000-00-00 ",
  "0000-00-00",
  "2015-00-00 ",
  "2015-00-00",
  "2015-00-00  2015",
  " 2015-00-00 2015",
  "2015-00-00\t2015",
  "2015-00-00 2015\n2016",
  "9999-12-31 x",
  "1e3",
  "19 99",
  "1,999",
  "18th century",
  "ca. 1850-1860",
  "1850s",
  "1850?",
  "1850~",
  "185X",
  "[18--]",
  "2015-03-02 é",
  "é015-03-02 10:20",
  "\u{0000}2015",
  "2015\u{0000}",
  "١٩٩٩",
  "१९९९",
];

const MUTATIONS = [
  "0",
  "1",
  "2",
  "9",
  "-",
  "-",
  " ",
  " ",
  ":",
  "/",
  "a",
  "B",
  "_",
  ".",
  "é",
  "年",
  "０",
  "\u{a0}",
  "\t",
  "\n",
];

function seededDates(): string[] {
  let state = SEED;
  const next = (n: number) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = state;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) % n;
  };
  const pick = <T>(values: readonly T[]) => values[next(values.length)]!;
  const dates = new Set<string>(HAND_DATES);
  for (let year = 0; year < 10_000; year += 37)
    for (const month of ["00", "01", "09", "10", "12", "13", "19", "20"])
      for (const day of ["00", "01", "09", "19", "29", "30", "31", "32", "39"])
        dates.add(
          `${String(year).padStart(4, "0")}-${month}-${day} text ${year % 3 === 0 ? "1987" : ""}`,
        );
  for (let i = 0; i < GENERATED_DATES; i++) {
    const base = next(3) === 0 ? pick(HAND_DATES) : "";
    let date = base;
    const insertions = next(base ? 4 : 22);
    for (let k = 0; k < insertions; k++) {
      const at = next(date.length + 1);
      date = date.slice(0, at) + pick(MUTATIONS) + date.slice(at);
    }
    dates.add(date);
  }
  return [...dates];
}

const hexOf = (text: string) => Buffer.from(text, "utf8").toString("hex");

function storedYears(
  db: ZoteroWriteDatabase,
  dates: readonly string[],
): string[] {
  const years: string[] = [];
  for (let start = 0; start < dates.length; start += YEAR_CHUNK) {
    const chunk = JSON.stringify(
      dates.slice(start, start + YEAR_CHUNK).map(hexOf),
    );
    for (const row of db.all<{ year: string }>(
      `select zot_year(cast(unhex(value) as text)) as year from json_each('${chunk}') order by key`,
    ))
      years.push(row.year);
  }
  return years;
}

const displayYear = (date: string) =>
  parseItemDate(date)?.year?.toString() ?? "";

for (const engine of ENGINES)
  describe.skipIf(engine.skip !== null)(
    `the record rules on ${engine.name}${engine.skip === null ? "" : ` (skipped: ${engine.skip})`}`,
    () => {
      it("stores the romanized creator of an item in cmn, cmn-Hans, chi and zh-guoyu family name first, and in jar given name first", async () => {
        using opened = await engine.open(matchRuleSeed(namePapers));
        followLocalSearchIndex(opened.db, searchSource(opened.db));
        while (
          opened.db.transaction((tx) =>
            writePendingSearchRecords(tx, BATCH_ROWS),
          ) > 0
        );
        const stored = new Map(
          opened.db
            .all<{ key: string; creators: string }>(
              "select d.key, s.creators from itemIndexItems as d join itemIndex as s on s.rowid = d.itemID",
            )
            .map((row) => [row.key, row.creators]),
        );
        expect(
          namePapers.map(({ key, language }) => [language, stored.get(key)]),
        ).toEqual(NAME_ROWS);
      });

      it("stores the year of each generated date as the display gives it", async () => {
        using opened = await engine.open();
        const dates = seededDates();
        const years = storedYears(opened.db, dates);
        expect(dates.length).toBeGreaterThan(GENERATED_DATES / 2);
        expect(new Set(years).size).toBeGreaterThan(100);
        expect(
          dates.flatMap((date, index) =>
            years[index] === displayYear(date)
              ? []
              : [{ date, stored: years[index], display: displayYear(date) }],
          ),
        ).toEqual([]);
      }, 120_000);
    },
  );
