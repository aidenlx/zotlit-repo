import { describe, expect, it } from "vitest";

import type { SearchGroup } from "@zotlit/shared/search-string";

import type { SearchToken } from "./statements.ts";
import { UNIT_PREFIX_OR_TERMS, UNIT_TERMS } from "./unit-limits.ts";
import type { UnitKind, UnitTerm } from "./unit-search.ts";
import { unitMatch, unitQuery, unitTermText } from "./unit-search.ts";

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

function matchOf(
  terms: readonly (UnitTerm | SearchGroup<UnitTerm>)[],
  options: { kinds?: readonly UnitKind[]; start?: number } = {},
) {
  const groups = terms.map((one): SearchGroup<UnitTerm> =>
    "text" in one ? [one] : one,
  );
  const query = unitQuery(
    groups,
    groups.flat().map((one) => fakeZotTokens(unitTermText(one))),
    options,
  );
  return query === null
    ? null
    : {
        match: unitMatch(query),
        cut: query.cut,
        longPhrase: query.longPhrase,
        droppedTerms: query.droppedTerms,
        broad: query.broad,
        shortWord: query.shortWord,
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
      matchOf([term("de"), term("lea"), term("ne")], { start: 3 })?.match,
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

  it("says that a word is too short to match the start of a longer word", () => {
    const short = (...terms: UnitTerm[]) =>
      matchOf(terms, { start: 4 })?.shortWord;
    expect({
      shorter: short(term("par")),
      "of the least length": short(term("pari")),
      "beside a longer word": short(term("cortex"), term("par")),
      "after a hyphen": short(term("x-ray")),
      quoted: short(term("par", { quoted: true })),
      excluded: short(term("cortex"), term("par", { excluded: true })),
      "a character of Chinese": short(term("歴")),
      "from one letter": matchOf([term("p")])?.shortWord,
    }).toEqual({
      shorter: true,
      "of the least length": false,
      "beside a longer word": true,
      "after a hyphen": true,
      quoted: false,
      excluded: false,
      "a character of Chinese": false,
      "from one letter": false,
    });
  });

  it("is not broad for an OR group of short words", () => {
    expect(
      unitQuery([[term("xu"), term("li")]], [[["xu", 0, 2]], [["li", 0, 2]]])
        ?.broad,
    ).toBe(false);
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
