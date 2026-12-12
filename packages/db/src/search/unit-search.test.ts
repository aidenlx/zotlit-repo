import { describe, expect, it } from "vitest";

import type { SearchToken } from "./statements.ts";
import type { UnitKind, UnitTerm } from "./unit-search.ts";
import {
  UNIT_PREFIX_TERMS,
  UNIT_TERMS,
  unitMatch,
  unitQuery,
  unitTermText,
  unitWords,
} from "./unit-search.ts";

const UTF8 = new TextEncoder();

// A stand-in for zot_tokens: lower-case runs of letters, digits and CJK
// characters, with the UTF-8 byte offsets of each run.
function tokensOf(text: string): SearchToken[] {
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

function matchOf(
  terms: readonly UnitTerm[],
  {
    prefixTerms = [],
    kinds,
  }: { prefixTerms?: readonly string[]; kinds?: readonly UnitKind[] } = {},
) {
  const query = unitQuery(
    terms,
    terms.map((one) => tokensOf(unitTermText(one))),
    kinds,
  );
  return query === null
    ? null
    : {
        ...unitMatch(query, prefixTerms),
        prefix: query.prefix,
        words: unitWords(query),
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

  it("keeps the first 16 terms with a token and says that it cut the rest", () => {
    const terms = Array.from({ length: UNIT_TERMS + 1 }, (_, index) =>
      term(`w${index}`, { quoted: true }),
    );
    const found = matchOf(terms);
    expect(found?.match.split(" AND ")).toHaveLength(UNIT_TERMS);
    expect(found?.match).not.toContain("w16");
    expect(found?.cut).toBe(true);
  });

  it("cuts a phrase at the byte end of its 16th token and says so", () => {
    const words = Array.from({ length: 17 }, (_, index) => `歴${index}`).join(
      " ",
    );
    expect(matchOf([term(words, { quoted: true })])).toMatchObject({
      match: `"${words.split(" ").slice(0, 16).join(" ")}"`,
      cut: true,
    });
  });

  it("matches the last unquoted term also as a prefix through the vocabulary, with the exact token kept as an alternative", () => {
    expect(
      matchOf([term("deep"), term("machine lear")], {
        prefixTerms: ["lear", "learn", "learning"],
      }),
    ).toMatchObject({
      prefix: { lead: "machine ", token: "lear" },
      match:
        '"deep" AND ("machine lear" OR "machine lear" OR "machine learn" OR "machine learning")',
      cut: false,
    });
  });

  it("gives the plain phrase when the vocabulary holds no longer term of the prefix", () => {
    expect(
      matchOf([term("deep"), term("machine learn")], {
        prefixTerms: ["learn"],
      })?.match,
    ).toBe('"deep" AND "machine learn"');
    expect(matchOf([term("zzq")], { prefixTerms: [] })?.match).toBe('"zzq"');
  });

  it("says that it cut the alternatives of a prefix with more than 16 terms", () => {
    const prefixTerms = Array.from(
      { length: UNIT_PREFIX_TERMS + 1 },
      (_, index) => `k${index}`,
    );
    const found = matchOf([term("k")], { prefixTerms });
    expect(found?.match.split(" OR ")).toHaveLength(UNIT_PREFIX_TERMS + 1);
    expect(found?.cut).toBe(true);
  });

  it.each([
    ["a quoted last term", [term("kari"), term("monri", { quoted: true })]],
    [
      "an excluded last term",
      [term("kari"), term("monri", { excluded: true })],
    ],
    ["a last term with no token", [term("kari"), term("--")]],
  ])("gives no prefix for %s", (_, terms) => {
    expect(matchOf(terms)?.prefix).toBeNull();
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
    [["annotation"], '{text comment} : ("kari")'],
    [["abstract"], '{abstract} : ("kari")'],
    [["annotation", "abstract"], '"kari"'],
    [undefined, '"kari"'],
  ] as const)("limits the columns to those of the kinds %j", (kinds, match) => {
    expect(matchOf([term("kari", { quoted: true })], { kinds })?.match).toBe(
      match,
    );
  });

  it("gives no expression for an empty list of kinds", () => {
    expect(matchOf([term("kari")], { kinds: [] })).toBeNull();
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

  it("gives the highlight words of the positive terms, each run of a phrase joined by U+001F", () => {
    expect(
      matchOf([
        term("kari\tmonri\x85tavi", { quoted: true }),
        term("x", { excluded: true }),
        term("ne"),
      ])?.words,
    ).toBe("kari\x1fmonri\x1ftavi ne");
  });
});
