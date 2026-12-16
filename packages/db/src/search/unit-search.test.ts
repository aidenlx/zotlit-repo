import { describe, expect, it } from "vitest";

import type { SearchGroup } from "@zotlit/shared/search-string";

import type { SearchToken } from "./statements.ts";
import {
  UNIT_PREFIX_CHARACTERS,
  UNIT_PREFIX_OR_TERMS,
  UNIT_TERMS,
} from "./unit-limits.ts";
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
  { kinds }: { kinds?: readonly UnitKind[] } = {},
) {
  const groups = terms.map((one): SearchGroup<UnitTerm> =>
    "text" in one ? [one] : one,
  );
  const query = unitQuery(
    groups,
    groups.flat().map((one) => fakeZotTokens(unitTermText(one))),
    kinds,
  );
  return query === null
    ? null
    : {
        match: unitMatch(query),
        cut: query.cut,
        longPhrase: query.longPhrase,
        droppedTerms: query.droppedTerms,
        prefix: query.prefix,
      };
}

const PREFIX = "learning".slice(0, UNIT_PREFIX_CHARACTERS);

describe("the FTS5 expression of a unit search", () => {
  it("keeps a last word of 4 letters exact", () => {
    expect(matchOf([term("draw")])).toMatchObject({
      match: '"draw"',
      prefix: false,
    });
  });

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

  it("matches only the last term of the text that is not excluded as a prefix, also in a group", () => {
    expect({
      inGroup: matchOf([
        term("deep", { quoted: true }),
        or(term("kari"), term(PREFIX)),
        term("monri", { excluded: true }),
      ])?.match,
      groupBefore: matchOf([
        or(term(PREFIX), term(`${PREFIX}s`)),
        term("kari", { quoted: true }),
      ])?.match,
    }).toEqual({
      inGroup: `("deep" AND ("kari" OR "${PREFIX}" OR "${PREFIX}" *)) NOT ("monri")`,
      groupBefore: `("${PREFIX}" OR "${PREFIX}s") AND "kari"`,
    });
  });

  it("matches no term as a prefix when the last term of the text that is not excluded is not read: it has no token, or the count of 16 terms cut it", () => {
    const groupOf = (terms: readonly UnitTerm[]): SearchGroup<UnitTerm> => [
      terms[0]!,
      ...terms.slice(1),
    ];
    const quoted = (from: number, count: number) =>
      Array.from({ length: count }, (_, index) =>
        term(`w${from + index}`, { quoted: true }),
      );
    const cut = matchOf([
      groupOf(quoted(0, 10)),
      groupOf([...quoted(10, UNIT_TERMS - 11), term(PREFIX), term("monri")]),
    ]);
    expect({
      noToken: matchOf([or(term("kari"), term(PREFIX)), term("--")])?.prefix,
      cut: { prefix: cut?.prefix, cut: cut?.cut },
    }).toEqual({ noToken: false, cut: { prefix: false, cut: true } });
  });

  it(`matches no term as a prefix when the OR groups of the text have more than ${UNIT_PREFIX_OR_TERMS} terms together, and keeps the prefix of a text with no OR`, () => {
    const words = (from: number, count: number) =>
      Array.from({ length: count }, (_, index) =>
        term(`w${from + index}`, { quoted: true }),
      );
    const group = (terms: readonly UnitTerm[]): SearchGroup<UnitTerm> => [
      terms[0]!,
      ...terms.slice(1),
    ];
    const prefixOf = (terms: readonly (UnitTerm | SearchGroup<UnitTerm>)[]) =>
      matchOf(terms)?.prefix;
    expect({
      inGroupAtLimit: prefixOf([
        group([...words(0, UNIT_PREFIX_OR_TERMS - 1), term(PREFIX)]),
      ]),
      inGroupOverLimit: prefixOf([
        group([...words(0, UNIT_PREFIX_OR_TERMS), term(PREFIX)]),
      ]),
      afterGroupAtLimit: prefixOf([
        group(words(0, UNIT_PREFIX_OR_TERMS)),
        term(PREFIX),
      ]),
      afterGroupOverLimit: prefixOf([
        group(words(0, UNIT_PREFIX_OR_TERMS + 1)),
        term(PREFIX),
      ]),
      afterGroupsOverLimit: prefixOf([
        group(words(0, 2)),
        group(words(2, UNIT_PREFIX_OR_TERMS - 1)),
        term(PREFIX),
      ]),
      noOr: prefixOf([...words(0, UNIT_TERMS - 1), term(PREFIX)]),
    }).toEqual({
      inGroupAtLimit: true,
      inGroupOverLimit: false,
      afterGroupAtLimit: true,
      afterGroupOverLimit: false,
      afterGroupsOverLimit: false,
      noOr: true,
    });
  });

  it("counts the terms of all groups in the order of the text, so that a group keeps its first terms, and says that it cut the rest", () => {
    const group = (from: number) =>
      or(
        ...(Array.from({ length: 10 }, (_, index) =>
          term(`w${from + index}`, { quoted: true }),
        ) as [UnitTerm, UnitTerm, ...UnitTerm[]]),
      );
    const found = matchOf([group(0), group(10)]);
    expect(found).toMatchObject({
      match: `(${Array.from({ length: 10 }, (_, index) => `"w${index}"`).join(" OR ")}) AND (${Array.from({ length: UNIT_TERMS - 10 }, (_, index) => `"w${10 + index}"`).join(" OR ")})`,
      cut: true,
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

  it.each([
    { last: "a term", excluded: false },
    { last: "an excluded term", excluded: true },
  ])(
    "keeps the first 16 terms with a token and says that it dropped the rest, when $last is the 17th",
    ({ excluded }) => {
      const terms = Array.from({ length: UNIT_TERMS + 1 }, (_, index) =>
        term(`w${index}`, {
          quoted: true,
          excluded: index === UNIT_TERMS && excluded,
        }),
      );
      const found = matchOf(terms);
      expect(found?.match.split(" AND ")).toHaveLength(UNIT_TERMS);
      expect(found?.match).not.toContain("w16");
      expect(found).toMatchObject({
        cut: true,
        longPhrase: false,
        droppedTerms: true,
      });
    },
  );

  it("cuts a phrase at the byte end of its 16th token and says that it read a long phrase", () => {
    const words = Array.from({ length: 17 }, (_, index) => `歴${index}`).join(
      " ",
    );
    expect(matchOf([term(words, { quoted: true })])).toMatchObject({
      match: `"${words.split(" ").slice(0, 16).join(" ")}"`,
      cut: true,
      longPhrase: true,
      droppedTerms: false,
    });
  });

  it("matches the last unquoted term as the exact phrase or as a prefix of its last token, when that token is long enough", () => {
    expect(matchOf([term("deep"), term(`machine ${PREFIX}`)])).toMatchObject({
      prefix: true,
      match: `"deep" AND ("machine ${PREFIX}" OR "machine ${PREFIX}" *)`,
      cut: false,
    });
  });

  it("matches the last unquoted term as the exact phrase only, when its last token is one character too short", () => {
    const short = PREFIX.slice(0, -1);
    expect(matchOf([term("deep"), term(`machine ${short}`)])).toMatchObject({
      prefix: false,
      match: `"deep" AND "machine ${short}"`,
    });
  });

  it("doubles a quote inside the last unquoted term and puts the prefix star after the closing quote", () => {
    expect(matchOf([term(`o"${PREFIX}*`)])?.match).toBe(
      `("o""${PREFIX}*" OR "o""${PREFIX}*" *)`,
    );
  });

  it.each([
    ["a quoted last term", [term("kari"), term("monri", { quoted: true })]],
    ["a last term with no token", [term("kari"), term("--")]],
  ])("gives no prefix for %s", (_, terms) => {
    expect(matchOf(terms)?.prefix).toBe(false);
  });

  it("matches the last word that is not excluded as a prefix, also when an excluded word follows it", () => {
    expect(
      matchOf([term("figure"), term("redraw", { excluded: true })]),
    ).toMatchObject({
      prefix: true,
      match: '(("figure" OR "figure" *)) NOT ("redraw")',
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
    [["annotation"], '{text comment} : ("kari")'],
    [["abstract"], '{abstract} : ("kari")'],
    [["note"], '{note} : ("kari")'],
    [["annotation", "abstract"], '{text comment abstract} : ("kari")'],
    [["note", "annotation"], '{text comment note} : ("kari")'],
    [["annotation", "note", "abstract"], '"kari"'],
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
});
