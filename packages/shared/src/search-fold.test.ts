import { readFileSync } from "node:fs";
import { extname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import {
  hostLibrary,
  LIBRARIES_DIR,
} from "@zotlit/search-tokenizer/libraries.ts";

import { searchFold, searchRanges } from "./search-fold.ts";

const PAIRS = [
  ["cafe", "Café"],
  ["muller", "Müller"],
  ["lodz", "Łódź"],
  ["strasse", "Straße"],
  ["soren", "Søren"],
  ["oeuvre", "Œuvre"],
  ["istanbul", "İstanbul"],
  ["x2", "x²"],
  ["finance", "ﬁnance"],
  ["covid", "ｃｏｖｉｄ"],
  ["σισυφος", "ΣΊΣΥΦΟΣ"],
] as const;

describe("searchFold", () => {
  it.each(PAIRS)("finds %s in %s and %s in %s", (plain, accented) => {
    expect(searchFold(`Smith and ${accented}`)).toContain(searchFold(plain));
    expect(searchFold(`Smith and ${plain}`)).toContain(searchFold(accented));
  });

  it("keeps kana voicing and Hangul syllables whole", () => {
    expect(searchFold("ガラス")).toBe("ガラス");
    expect(searchFold("ｶﾞﾗｽ")).toBe("ガラス");
    expect(searchFold("한글")).toBe("한글");
    expect(searchFold("ガラス")).not.toContain(searchFold("カ"));
  });
});

describe("searchRanges", () => {
  it.each([
    ["Café au lait", "cafe", [[0, 4]]],
    ["Cafe\u{301} au lait", "café", [[0, 5]]],
    ["Hans Müller", "MULLER", [[5, 11]]],
    [
      "Łódź and Lodz",
      "lodz",
      [
        [0, 4],
        [9, 13],
      ],
    ],
    [
      "Straße",
      "s",
      [
        [0, 1],
        [4, 5],
      ],
    ],
    ["Straße", "strasse", [[0, 6]]],
    ["x² + y²", "x2", [[0, 2]]],
    ["ΟΔΟΣ", "οδος", [[0, 4]]],
    ["no match", "cafe", []],
    ["any text", "", []],
  ] as const)(
    "marks the letters of %j that %j finds",
    (text, query, ranges) => {
      expect(searchRanges(text, query)).toEqual(ranges);
    },
  );
});

const library = hostLibrary();
const skip =
  library === null
    ? ` (skipped: packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch})`
    : "";
const UNASSIGNED = /^\p{Cn}$/u;

function tokenizerFolds(texts: readonly string[]): string[] {
  if (library === null) return [];
  using db = new DatabaseSync(":memory:", { allowExtension: true });
  const load: (path: string, entryPoint: string) => void =
    db.loadExtension.bind(db);
  load(
    library.slice(0, library.length - extname(library).length),
    "sqlite3_zotlit_init",
  );
  const statement = db.prepare(
    "SELECT zot_fold(value) AS folded FROM json_each(?) ORDER BY key",
  );
  const folds: string[] = [];
  for (let at = 0; at < texts.length; at += 8192)
    for (const row of statement.all(JSON.stringify(texts.slice(at, at + 8192))))
      folds.push(String(row.folded));
  return folds;
}

describe.skipIf(library === null)(`searchFold and zot_fold${skip}`, () => {
  it("fold each code point that this engine assigns to the same text", () => {
    const characters: string[] = [];
    for (let code = 0; code <= 0x10ffff; code++) {
      if (code >= 0xd800 && code <= 0xdfff) continue;
      const character = String.fromCodePoint(code);
      if (!UNASSIGNED.test(character)) characters.push(character);
    }
    const folds = tokenizerFolds(characters);
    const differences = characters.flatMap((character, at) =>
      searchFold(character) === folds[at]
        ? []
        : [[character, searchFold(character), folds[at]]],
    );
    expect(differences).toEqual([]);
  });

  it("fold each smoke string to the same text", () => {
    const smoke = JSON.parse(
      readFileSync(resolve(LIBRARIES_DIR, "../fixtures/smoke.json"), "utf8"),
    ) as {
      documents: string[];
      queries: string[];
      folds: string[];
      years: string[];
      names: [string, string, number, string][];
    };
    const texts = [
      ...smoke.documents,
      ...smoke.queries,
      ...smoke.folds,
      ...smoke.years,
      ...smoke.names.flatMap(([last, first]) => [last, first]),
    ];
    expect(texts.map(searchFold)).toEqual(tokenizerFolds(texts));
  });
});
