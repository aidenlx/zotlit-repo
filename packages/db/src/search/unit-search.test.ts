import { describe, expect, it } from "vitest";

import type { SearchGroup } from "@zotlit/shared/search-string";

import type { SearchToken } from "./statements.ts";
import type { TextIndex } from "./text-index.ts";
import { PAGE_TEXTS, UNIT_TEXTS } from "./text-index.ts";
import type { WordLengths } from "./unit-limits.ts";
import {
  PAPER_LENGTHS,
  textLengths,
  UNIT_PREFIX_OR_TERMS,
  UNIT_TERMS,
} from "./unit-limits.ts";
import type { UnitTerm } from "./unit-search.ts";
import {
  insideMatch,
  unitMatch,
  unitQuery,
  unitTermText,
} from "./unit-search.ts";

const UTF8 = new TextEncoder();

function fakeZotTokens(text: string): SearchToken[] {
  return Array.from(text.matchAll(/[\p{L}\p{N}]+/gu), (match) => {
    const start = UTF8.encode(text.slice(0, match.index)).length;
    return [
      match[0].toLowerCase(),
      start,
      start + UTF8.encode(match[0]).length,
    ] as const;
  });
}

const term = (text: string, options: Partial<UnitTerm> = {}): UnitTerm => ({
  text,
  quoted: false,
  excluded: false,
  ...options,
});

const or = (...terms: [UnitTerm, UnitTerm, ...UnitTerm[]]) => terms;

function queryOf(
  terms: readonly (UnitTerm | SearchGroup<UnitTerm>)[],
  {
    lengths = PAPER_LENGTHS,
    kinds,
  }: Partial<Parameters<typeof unitQuery>[2]> = {},
) {
  const groups = terms.map((one): SearchGroup<UnitTerm> =>
    "text" in one ? [one] : one,
  );
  return unitQuery(
    groups,
    groups.flat().map((one) => fakeZotTokens(unitTermText(one))),
    { lengths, ...(kinds !== undefined && { kinds }) },
  );
}

function matchOf(...of: Parameters<typeof queryOf>) {
  const query = queryOf(...of);
  return query === null
    ? null
    : {
        match: unitMatch(query),
        cut: query.cut,
        longPhrase: query.longPhrase,
        droppedTerms: query.droppedTerms,
        broad: query.broad,
        hasShortWord: query.hasShortWord,
      };
}

describe("the FTS5 expression of a unit search", () => {
  it("quotes each term as a phrase, doubles its quotes, and joins the terms with AND", () => {
    expect(
      matchOf([
        term('say "hi"', { quoted: true }),
        term("NEAR(a b) OR c*", { quoted: true }),
      ]),
    ).toMatchObject({
      match: '"say ""hi""" AND "NEAR(a b) OR c*"',
      cut: false,
    });
  });

  it("joins the phrases of a group with OR, and the groups with AND", () => {
    expect(
      matchOf([
        or(term("kari", { quoted: true }), term("monri", { quoted: true })),
        term("tavi", { quoted: true }),
      ]),
    ).toMatchObject({ match: '("kari" OR "monri") AND "tavi"', cut: false });
  });

  it("matches each word with no quotes as the start of a longer word too, also in a group, and no quoted or excluded word", () => {
    expect(
      matchOf([
        term("prospect"),
        or(term("kari"), term("monri", { quoted: true })),
        term("machine lea"),
        term("tavi", { excluded: true }),
      ])?.match,
    ).toBe(
      '(("prospect" OR "prospect" *) AND ("kari" OR "kari" * OR "monri") AND ("machine lea" OR "machine lea" *)) NOT ("tavi")',
    );
  });

  it("matches a start only from the least length", () => {
    expect(
      matchOf([term("de"), term("lea"), term("ne")], {
        lengths: textLengths(),
      })?.match,
    ).toBe('"de" AND ("lea" OR "lea" *) AND "ne"');
  });

  it(`matches no word as a start when the OR groups of the text have more than ${UNIT_PREFIX_OR_TERMS} terms together`, () => {
    const group = (count: number): SearchGroup<UnitTerm> => [
      term("w0"),
      ...Array.from({ length: count - 1 }, (_, index) => term(`w${index + 1}`)),
    ];
    const hasStart = (count: number) =>
      matchOf([group(count), term("kari")])?.match.includes("*");
    expect({
      atLimit: hasStart(UNIT_PREFIX_OR_TERMS),
      overLimit: hasStart(UNIT_PREFIX_OR_TERMS + 1),
    }).toEqual({ atLimit: true, overLimit: false });
  });

  it("also asks for the parts of a word with an apostrophe or a hyphen as one word", () => {
    expect({
      apostrophe: matchOf([term("o'bri")])?.match,
      hyphen: matchOf([term("co-education")])?.match,
      slash: matchOf([term("and/or")])?.match,
      quoted: matchOf([term("co-education", { quoted: true })])?.match,
    }).toEqual({
      apostrophe: '("o\'bri" OR "o\'bri" * OR "obri" OR "obri" *)',
      hyphen:
        '("co-education" OR "co-education" * OR "coeducation" OR "coeducation" *)',
      slash: '("and/or" OR "and/or" *)',
      quoted: '"co-education"',
    });
  });

  it("is broad when it is one word of one or two Latin letters", () => {
    expect(
      Object.fromEntries(
        ["xy", "x y", "xyl", "xy kari", "歴"].map((text) => [
          text,
          matchOf(text.split(" ").map((word) => term(word)))?.broad,
        ]),
      ),
    ).toEqual({
      xy: true,
      "x y": false,
      xyl: false,
      "xy kari": false,
      歴: false,
    });
  });

  it("says that a word is too short to match each longer word that holds it", () => {
    const short = (...terms: UnitTerm[]) =>
      matchOf(terms, { lengths: textLengths(4) })?.hasShortWord;
    const shortFrom3 = (text: string) =>
      matchOf([term(text)], { lengths: textLengths(3) })?.hasShortWord;
    expect({
      shorter: short(term("par")),
      "of the least length": short(term("pari")),
      "beside a longer word": short(term("cortex"), term("par")),
      "after a hyphen": short(term("x-ray")),
      quoted: short(term("par", { quoted: true })),
      excluded: short(term("cortex"), term("par", { excluded: true })),
      "long enough for a start only": shortFrom3("par"),
      "after a hyphen, long enough for a start": shortFrom3("x-ray"),
    }).toEqual({
      shorter: true,
      "of the least length": false,
      "beside a longer word": true,
      "after a hyphen": true,
      quoted: false,
      excluded: false,
      "long enough for a start only": true,
      "after a hyphen, long enough for a start": false,
    });
  });

  it("is not broad for an OR group of short words", () => {
    expect(queryOf([or(term("xu"), term("li"))])?.broad).toBe(false);
  });

  it("removes each NUL before the term is tokenized", () => {
    expect(unitTermText(term("ka\0ri"))).toBe("kari");
  });

  it("leaves out a term with no token, and gives no expression when no term with a token is left", () => {
    expect(
      matchOf([term("++", { quoted: true }), term("C++", { quoted: true })])
        ?.match,
    ).toBe('"C++"');
    expect(matchOf([term("++")])).toBeNull();
  });

  it("keeps the first 16 terms with a token and says that it dropped the rest", () => {
    const terms = Array.from({ length: UNIT_TERMS + 1 }, (_, index) =>
      term(`w${index}`, { quoted: true }),
    );
    const found = matchOf(terms);
    expect(found?.match.split(" AND ")).toHaveLength(UNIT_TERMS);
    expect(found?.match).not.toContain("w16");
    expect(found).toMatchObject({
      cut: true,
      longPhrase: false,
      droppedTerms: true,
    });
  });

  it("cuts a phrase at the byte end of its 12th token and says that it read a long phrase", () => {
    const words = Array.from({ length: 13 }, (_, index) => `歴${index}`).join(
      " ",
    );
    expect(matchOf([term(words, { quoted: true })])).toMatchObject({
      match: `"${words.split(" ").slice(0, 12).join(" ")}"`,
      cut: true,
      longPhrase: true,
      droppedTerms: false,
    });
  });

  it("removes the units of each excluded term", () => {
    expect(
      matchOf([
        term("kari", { quoted: true }),
        term("monri", { excluded: true }),
        term("tavi", { excluded: true }),
      ])?.match,
    ).toBe('("kari") NOT ("monri" OR "tavi")');
  });

  it("gives no expression when each term is excluded", () => {
    expect(matchOf([term("kari", { excluded: true })])).toBeNull();
  });

  it.each([
    [["note", "annotation"], '{text comment note} : ("kari")'],
    [["annotation", "note", "abstract"], '"kari"'],
  ] as const)("limits the columns to those of the kinds %j", (kinds, match) => {
    expect(matchOf([term("kari", { quoted: true })], { kinds })?.match).toBe(
      match,
    );
  });

  it("limits the columns around the excluded terms too", () => {
    expect(
      matchOf(
        [term("kari", { quoted: true }), term("monri", { excluded: true })],
        {
          kinds: ["abstract"],
        },
      )?.match,
    ).toBe('{abstract} : (("kari") NOT ("monri"))');
  });
});

describe("the match of the inside hits of a search", () => {
  const inside = (...of: Parameters<typeof queryOf>) => {
    const query = queryOf(...of);
    return query && insideMatch(query, UNIT_TEXTS);
  };

  it("asks the ends table for each word that is long enough, and the word index for the other terms, the excluded terms and the matches of the first pass", () => {
    const terms = [
      term("etwork"),
      term("of"),
      term("co-author"),
      term("tion", { quoted: true }),
      term("power", { excluded: true }),
    ];
    expect(inside(terms)).toEqual({
      ends: '"etwork" *',
      words:
        '("of" OR "of" *) AND ("co-author" OR "co-author" * OR "coauthor" OR "coauthor" *) AND "tion"',
      either: [],
      strict: matchOf(terms)!.match,
      excluded: '"power"',
    });
  });

  it("reads an OR group from the ends table when each of its words is long enough, and else from the two tables", () => {
    const terms = [
      or(term("etwork"), term("ystem")),
      or(term("tion"), term("of")),
    ];
    expect(inside(terms)).toMatchObject({
      ends: '("etwork" * OR "ystem" *)',
      words: null,
      either: [{ ends: '"tion" *', words: '("of" OR "of" *)' }],
    });
  });

  it("asks only the ends table when the table holds each word and each other term is a short whole word", () => {
    const short = [
      term("etwork"),
      term("of"),
      or(term("ystem"), term("ci", { quoted: true })),
    ];
    const match = (terms: Parameters<typeof queryOf>[0], index: TextIndex) =>
      insideMatch(queryOf(terms, { lengths: textLengths() })!, index);
    const twoTables = {
      ends: '"etwork" *',
      words: '"of"',
      either: [{ ends: '"ystem" *', words: '"ci"' }],
    };
    expect(match(short, UNIT_TEXTS)).toMatchObject({
      ends: '"etwork" * AND "of" AND ("ystem" * OR "ci")',
      words: null,
      either: [],
    });
    expect(match(short, PAGE_TEXTS)).toMatchObject(twoTables);
    expect(match([...short, term("net")], UNIT_TEXTS)).toMatchObject({
      ...twoTables,
      words: '"of" AND ("net" OR "net" *)',
    });
  });

  it("needs 3 letters in a paper and 4 in a text", () => {
    const has = (text: string, lengths: WordLengths) =>
      inside([term(text)], { lengths }) !== null;
    expect({
      paper: [has("et", PAPER_LENGTHS), has("etw", PAPER_LENGTHS)],
      text: [has("etw", textLengths()), has("etwo", textLengths())],
    }).toEqual({ paper: [false, true], text: [false, true] });
  });

  it("limits the columns of each match of the word index to those of the kinds", () => {
    expect(
      inside([term("etwork"), term("of"), term("power", { excluded: true })], {
        kinds: ["abstract"],
      }),
    ).toMatchObject({
      ends: '"etwork" *',
      words: '{abstract} : (("of" OR "of" *))',
      excluded: '{abstract} : ("power")',
    });
  });
});
