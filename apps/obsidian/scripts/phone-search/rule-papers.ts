import type { SyntheticPaper } from "@zotlit/zotero-reads/__fixtures__/synthetic-library.ts";

import type { PassQuery } from "../__fixtures__/search-pass/pass.ts";
import type { RecordRule } from "./report.ts";

const KEY_ALPHABET = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";
const MODIFIED = Temporal.Instant.from("2026-01-05T10:00:00Z");

export const LONG_AUTHOR_LISTS = [400, 1_500, 4_000] as const;

export const NAME_ROWS = [
  ["cmn", "Li Wei"],
  ["cmn-Hans", "Li Wei"],
  ["chi", "Li Wei"],
  ["zh-guoyu", "Li Wei"],
  ["jar", "Wei Li"],
] as const;

export const ODD_DATES = [
  "n.d.",
  "nd",
  "forthcoming",
  "0000-00-00 Spring 2003",
  "Spring 2003",
  "Winter 87",
  "2019/2020",
  "2019-2020",
  "1999–2001",
  "2019-05-00 2019-05/2019-07",
  "c. 1850",
  "987",
  "0987-00-00 987",
  "0042-00-00 42",
  "0999-12-31 999-12-31",
  "44 BC",
  "２０２０",
  "Ａ2020",
  "2020年5月",
  "令和3年",
] as const;

const ruleKey = (index: number) =>
  `PHRULE${KEY_ALPHABET[Math.floor(index / KEY_ALPHABET.length)]}${KEY_ALPHABET[index % KEY_ALPHABET.length]}`;

const syllable = (index: number) =>
  ["Ka", "Ri", "Mon", "Tel", "Sa", "Vo", "Lin", "Dra"][index % 8]! +
  ["ber", "cas", "dun", "fen", "gro", "lum"][Math.floor(index / 8) % 6]!;

export const longAuthor = (index: number) =>
  [
    syllable(index),
    `${syllable(Math.floor(index / 48))}${KEY_ALPHABET[index % KEY_ALPHABET.length]!.toLowerCase()}son`,
  ] as const;

export interface RulePaper extends SyntheticPaper {
  readonly rule: "long-authors" | "name-order" | "odd-date";
}

function paper(
  index: number,
  rule: RulePaper["rule"],
  fields: Pick<SyntheticPaper, "title" | "creators" | "year" | "language">,
): RulePaper {
  return {
    ...fields,
    rule,
    key: ruleKey(index),
    itemType: "journalArticle",
    modified: MODIFIED.add({ seconds: index }).toString(),
    venue: null,
    court: null,
    citationKey: `phoneRule${index}`,
  };
}

export function rulePapers(): RulePaper[] {
  const long = LONG_AUTHOR_LISTS.map((count, index) =>
    paper(index, "long-authors", {
      title: `Consortium report with ${count} authors`,
      creators: Array.from({ length: count }, (_, author) =>
        longAuthor(author),
      ),
      year: "2021",
      language: "en",
    }),
  );
  const names = NAME_ROWS.map(([language], index) =>
    paper(long.length + index, "name-order", {
      title: `Name order rule ${language}`,
      creators: [["Wei", "Li"] as const],
      year: "2020",
      language,
    }),
  );
  const dates = ODD_DATES.map((date, index) =>
    paper(long.length + names.length + index, "odd-date", {
      title: `Odd date rule ${index}`,
      creators: [["Ola", "Datewright"] as const],
      year: date,
      language: "en",
    }),
  );
  return [...long, ...names, ...dates];
}

const named = ([firstName, lastName]: readonly [string, string]) =>
  `${firstName} ${lastName}`;

export function recordRules(papers: readonly RulePaper[]): RecordRule[] {
  return papers.map(({ key, rule, language, creators }) => {
    if (rule === "name-order")
      return {
        key,
        rule,
        creators: NAME_ROWS.find(([row]) => row === language)![1],
      };
    if (rule === "odd-date") return { key, rule, datedYear: true };
    return { key, rule, holds: [named(creators[0]!), named(creators.at(-1)!)] };
  });
}

export function ruleQueries(papers: readonly RulePaper[]): PassQuery[] {
  return [
    ...papers.map(({ title }) => ({ q: title, class: "rule-title" })),
    ...papers
      .filter(({ rule }) => rule === "long-authors")
      .map(({ creators }) => ({
        q: named(creators.at(-1)!),
        class: "rule-last-author",
      })),
    { q: "Li Wei", class: "rule-name" },
    { q: "Wei Li", class: "rule-name" },
    { q: "Datewright", class: "rule-date" },
  ];
}
