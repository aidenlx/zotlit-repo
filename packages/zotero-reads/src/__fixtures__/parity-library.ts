import type { MatchRulePaper } from "./match-rules.ts";
import { MATCH_RULE_PAPERS, MATCH_RULE_QUERIES } from "./match-rules.ts";

const KEY_ALPHABET = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";

const keyOf = (index: number) => {
  let rest = index;
  let key = "";
  for (let i = 0; i < 8; i++) {
    key = KEY_ALPHABET[rest % KEY_ALPHABET.length]! + key;
    rest = Math.floor(rest / KEY_ALPHABET.length);
  }
  return key;
};

const pick = <A>(list: readonly A[], n: number): A => list[n % list.length]!;

const WORDS = MATCH_RULE_PAPERS.flatMap((paper) => paper.title.split(" "));
const NAMES = MATCH_RULE_PAPERS.flatMap((paper) => paper.creators);

export const PARITY_PAPERS: readonly MatchRulePaper[] = [
  ...MATCH_RULE_PAPERS,
  ...Array.from({ length: 300 }, (_, index): MatchRulePaper => {
    const [firstName, lastName] = pick(NAMES, index * 7);
    const year = String(1950 + (index % 70));
    return {
      key: keyOf(index + 5000),
      itemType: "journalArticle",
      title: [3, 5, 11].map((step) => pick(WORDS, index * step + 1)).join(" "),
      creators: [[firstName, lastName]],
      year,
      venue: pick(WORDS, index * 13),
      court: null,
      citationKey: `${lastName.toLowerCase().replaceAll(/[^a-z]/gu, "")}${year}${index}`,
      language: "en",
    };
  }),
];

export const PARITY_QUERIES: readonly string[] = [
  ...MATCH_RULE_QUERIES.map((rule) => rule.query),
  "",
  "a",
  "th",
  "ka",
  "kahneman",
  "kahneman 1979",
  "kahneman a",
  "prospect theo",
  "tverksy",
  "levi",
  "o'brien",
  "muller",
  "研",
  "言語",
  "GAZZZZZ2",
  ...PARITY_PAPERS.slice(-40).flatMap((paper) => [
    paper.creators[0]![1],
    paper.title.split(" ").slice(0, 2).join(" "),
    `${paper.creators[0]![1]} ${paper.year}`,
  ]),
];

