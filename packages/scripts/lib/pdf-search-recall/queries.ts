import { createHash } from "node:crypto";

import { regex } from "@zotlit/config/regex";
import type { LineFacts } from "@zotlit/db/pdf-record";

import type { LabelledLine, LabelledPdf, Language, Role } from "./labels.ts";

export const STRATA = [
  "line-end hyphen",
  "page end with a running head",
  "column end",
  "footnote between",
  "mixed Han",
  "no spaces",
] as const;

export type Stratum = (typeof STRATA)[number];

export interface Query {
  readonly id: string;
  readonly stratum: Stratum;
  readonly language: Language;
  readonly code: string;
  readonly pages: readonly number[];
  readonly text: string;
  readonly longestWord: string;
}

const UNITS_ON_EACH_SIDE = { words: 4, characters: 6 };
const LEAST_UNITS = { words: 2, characters: 3 };
const MOST_OF_A_PDF = 3;

const CJK =
  "\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Hangul}\\u{30fc}";
const LETTERS = `(?:(?![${CJK}])[\\p{L}\\p{M}\\p{N}])+`;
const UNIT = regex.as(`[${CJK}]|${LETTERS}(?:['’‐‑-]${LETTERS})*`, "gu");
const NO_SPACE_BETWEEN =
  /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\u{30fc}\u{3001}-\u{3011}\u{ff00}-\u{ff65}]/u;
const SCRIPT: Readonly<Record<Language, RegExp>> = {
  en: /\p{sc=Latin}/u,
  zh: /\p{sc=Han}/u,
  ja: /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]/u,
  ko: /\p{sc=Hangul}/u,
};
const SENTENCE_END =
  /[.!?]["'”’)\]]*\s+(?=[\p{Lu}\p{N}"'“‘([])|(?:[。！？]|[.!?](?=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]))[」』）”"]*/gu;
const UNTYPED_PART = "\0";
const QUOTATION_MARK = /["“”＂]/u;
const KEYWORDS =
  /^\P{L}*(?:key\s?words|关键词|關鍵詞|キーワード|주제어|핵심어|주요어|키워드)/iu;

const isHan = (character: string) => /^\p{sc=Han}$/u.test(character);
const charactersOf = (encoding: "gbk" | "big5", firstRow: number) => {
  const decoder = new TextDecoder(encoding);
  const found = new Set<string>();
  for (let row = firstRow; row <= 0xf9; row++)
    for (let at = encoding === "gbk" ? 0xa1 : 0x40; at <= 0xfe; at++) {
      const character = decoder.decode(new Uint8Array([row, at]));
      if (isHan(character)) found.add(character);
    }
  return found;
};
/** GB 2312 has the characters of Simplified Chinese and Big5 those of Traditional Chinese. A character of one of them only belongs to one script. */
const SIMPLIFIED = charactersOf("gbk", 0xb0);
const TRADITIONAL = charactersOf("big5", 0xa4);
const isMixedHan = (text: string) => {
  const characters = Array.from(text).filter(isHan);
  return (
    characters.some((one) => SIMPLIFIED.has(one) && !TRADITIONAL.has(one)) &&
    characters.some((one) => TRADITIONAL.has(one) && !SIMPLIFIED.has(one))
  );
};

const WRITTEN_WORD = /\p{L}+(?:[‐‑-]\p{L}+)*/gu;
const LAST_WORD = /[\p{L}‐‑-]+$/u;
const FIRST_WORD = /^[\p{L}‐‑-]+/u;
const KEPT_HYPHEN = /[‐‑]$/u;

const dividedStart = ({ text, hyphenDropped }: LineFacts): string | null =>
  hyphenDropped ? text : KEPT_HYPHEN.test(text) ? text.slice(0, -1) : null;

function countWords(pdfs: readonly LabelledPdf[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { pages } of pdfs)
    for (const page of pages) {
      let divided = false;
      for (const { facts } of page) {
        const start = dividedStart(facts);
        let text = facts.text;
        if (divided) text = text.replace(FIRST_WORD, "");
        if (start !== null) text = text.replace(LAST_WORD, "");
        divided = start !== null;
        for (const [word] of text.toLowerCase().matchAll(WRITTEN_WORD)) {
          const key = word.replaceAll(/[‐‑]/gu, "-");
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
      }
    }
  return counts;
}

function dividedWordJoin(
  counts: ReadonlyMap<string, number>,
  start: string,
  next: string,
): string {
  const first = /\p{L}+$/u.exec(start)?.[0].toLowerCase();
  const last = /^\p{L}+/u.exec(next)?.[0].toLowerCase();
  if (first === undefined || last === undefined) return UNTYPED_PART;
  const whole = counts.get(first + last) ?? 0;
  const compound = counts.get(`${first}-${last}`) ?? 0;
  if (whole === compound) return UNTYPED_PART;
  return whole > compound ? "" : "-";
}

interface FlowLine {
  readonly page: number;
  readonly line: LabelledLine;
  readonly between: readonly Role[];
}

function flowsOf({ pages }: Pick<LabelledPdf, "pages">): FlowLine[][] {
  const flows: FlowLine[][] = [[]];
  let between: Role[] = [];
  for (const [page, lines] of pages.entries())
    for (const line of lines) {
      if (line.role === "heading" || line.role === "reference") {
        flows.push([]);
        between = [];
      } else if (line.role !== "text" && line.role !== "list item")
        between.push(line.role);
      else {
        flows.at(-1)!.push({ page, line, between });
        between = [];
      }
    }
  return flows;
}

const LIST_ITEM_START = /^\W*(?:[\p{N}a-z]{1,3}[.)、）]|[•●▪◦–-])/u;

const CONTINUES_ENGLISH_SENTENCE = /^[\p{Ll}\p{N}(]/u;

function stratumOf(
  { page, line }: FlowLine,
  next: FlowLine,
  {
    language,
    above,
  }: { readonly language: Language; readonly above: FlowLine | undefined },
): Stratum | null {
  const { facts } = line;
  const { facts: nextFacts } = next.line;
  const between = new Set(next.between);
  if (facts.rotation !== 0 || nextFacts.rotation !== 0) return null;
  if (next.line.role === "list item" && LIST_ITEM_START.test(nextFacts.text))
    return null;
  if (
    language === "en" &&
    dividedStart(facts) === null &&
    !CONTINUES_ENGLISH_SENTENCE.test(nextFacts.text)
  )
    return null;
  const isShort =
    above?.page === page &&
    facts.box[2] - facts.box[0] <
      0.8 * (above.line.facts.box[2] - above.line.facts.box[0]);
  if (isShort) return null;
  const isBetween = (roles: readonly Role[]) =>
    between.has(roles[0]!) && between.isSubsetOf(new Set(roles));
  if (isBetween(["footnote", "furniture"])) return "footnote between";
  if (next.page !== page)
    return isBetween(["furniture"]) ? "page end with a running head" : null;
  if (between.size > 0) return null;
  const isHigher = nextFacts.box[1] > facts.box[3];
  if (isHigher) return nextFacts.box[0] > facts.box[0] ? "column end" : null;
  if (dividedStart(facts) !== null) return "line-end hyphen";
  return !facts.endsParagraph && (language === "zh" || language === "ja")
    ? "no spaces"
    : null;
}

const withoutRaised = ({ text, raised = [] }: LineFacts): string => {
  let typed = "";
  let at = 0;
  for (const {
    span: [start, end],
  } of raised) {
    typed += text.slice(at, start) + UNTYPED_PART;
    at = end;
  }
  return typed + text.slice(at);
};

interface PlacedLine extends FlowLine {
  readonly start: number;
}

function textOfFlow(
  flow: readonly FlowLine[],
  words: ReadonlyMap<string, number>,
): { readonly text: string; readonly lines: readonly PlacedLine[] } {
  let text = "";
  const lines: PlacedLine[] = [];
  for (const flowLine of flow) {
    const before = lines.at(-1);
    if (before !== undefined) {
      const start = dividedStart(before.line.facts);
      const next = flowLine.line.facts.text;
      if (start !== null) {
        if (KEPT_HYPHEN.test(text)) text = text.slice(0, -1);
        text += dividedWordJoin(words, start, next);
      } else if (!(
        NO_SPACE_BETWEEN.test(text.slice(-1)) && NO_SPACE_BETWEEN.test(next[0]!)
      ))
        text += " ";
    }
    lines.push({ ...flowLine, start: text.length });
    text += withoutRaised(flowLine.line.facts);
  }
  return { text, lines };
}

interface Unit {
  readonly start: number;
  readonly end: number;
}

const LETTER_NOT_HIRAGANA = /(?!\p{sc=Hiragana})\p{L}/u;

const longestWord = (text: string, language: Language): string => {
  const words = new Intl.Segmenter(language, { granularity: "word" });
  return Array.from(words.segment(text), ({ segment }) => segment)
    .filter((word) => LETTER_NOT_HIRAGANA.test(word))
    .reduce((a, b) => (b.length > a.length ? b : a), "");
};

function windowAround(
  text: string,
  at: number,
  language: Language,
): string | null {
  const kind = language === "en" ? "words" : "characters";
  const units = Array.from(text.matchAll(UNIT), ({ 0: unit, index }): Unit => ({
    start: index,
    end: index + unit.length,
  }));
  const before = units.filter(({ start }) => start < at);
  const after = units.filter(({ start }) => start >= at);
  const kept = [
    before.slice(-UNITS_ON_EACH_SIDE[kind]),
    after.slice(0, UNITS_ON_EACH_SIDE[kind]),
  ];
  const isInScript = (side: readonly Unit[]) =>
    side.length >= LEAST_UNITS[kind] &&
    side.filter(({ start, end }) =>
      SCRIPT[language].test(text.slice(start, end)),
    ).length *
      2 >
      side.length;
  if (!kept.every(isInScript)) return null;
  const typed = text.slice(kept[0]![0]!.start, kept[1]!.at(-1)!.end);
  return typed.includes(UNTYPED_PART) || QUOTATION_MARK.test(typed)
    ? null
    : typed;
}

const sentencesOf = (text: string): Unit[] => {
  const ends = [
    ...text
      .matchAll(SENTENCE_END)
      .map(({ 0: end, index }) => index + end.length),
    text.length,
  ];
  return ends.map((end, at) => ({ start: ends[at - 1] ?? 0, end }));
};

function queriesOf(
  { code, language, ...pdf }: LabelledPdf,
  words: ReadonlyMap<string, number>,
): Query[] {
  return flowsOf(pdf).flatMap((flow) => {
    const { text, lines } = textOfFlow(flow, words);
    const queryAt = (
      stratum: Stratum,
      at: number,
      sentence: Unit,
    ): Query | null => {
      const typed = windowAround(
        text.slice(sentence.start, sentence.end),
        at - sentence.start,
        language,
      );
      if (typed === null) return null;
      const next = lines.findLastIndex(({ start }) => start <= at);
      const parts = lines.slice(Math.max(0, next - 1), next + 1);
      const { page, line } = parts[0]!;
      return {
        id: `${stratum}/${code}/${page}/${line.place}`,
        stratum,
        language,
        code,
        pages: [...new Set(parts.map((part) => part.page))],
        text: typed,
        longestWord: longestWord(typed, language),
      };
    };
    return sentencesOf(text).flatMap((sentence): Query[] => {
      const { start, end } = sentence;
      const ownText = text.slice(start, end);
      if (KEYWORDS.test(ownText)) return [];
      const atBreaks = lines.flatMap((line, at) => {
        const before = lines[at - 1];
        if (before === undefined || line.start <= start || line.start >= end)
          return [];
        const stratum = stratumOf(before, line, {
          language,
          above: lines[at - 2],
        });
        return stratum === null
          ? []
          : (queryAt(stratum, line.start, sentence) ?? []);
      });
      const mixed =
        language === "zh" && isMixedHan(ownText)
          ? ownText
              .matchAll(UNIT)
              .map(({ index }) => queryAt("mixed Han", start + index, sentence))
              .find((query) => query !== null && isMixedHan(query.text))
          : null;
      return [
        ...atBreaks.filter(
          (query) => query.stratum !== "no spaces" || !/\s/u.test(query.text),
        ),
        ...(mixed ? [mixed] : []),
      ];
    });
  });
}

export interface Cell {
  readonly stratum: Stratum;
  readonly language: Language;
  readonly candidates: number;
  readonly queries: readonly Query[];
}

const LANGUAGES: readonly Language[] = ["en", "zh", "ja", "ko"];

export function sampleQueries(
  pdfs: readonly LabelledPdf[],
  { seed, most }: { readonly seed: string; readonly most: number },
): Cell[] {
  const words = countWords(pdfs);
  const all = pdfs.flatMap((pdf) => queriesOf(pdf, words));
  const rankOf = ({ id }: Query) =>
    createHash("sha256").update(`${seed}\n${id}`).digest("hex");
  return STRATA.flatMap((stratum) =>
    LANGUAGES.flatMap((language): Cell[] => {
      const candidates = all.filter(
        (query) => query.stratum === stratum && query.language === language,
      );
      if (candidates.length === 0) return [];
      const taken = new Map<string, number>();
      const queries = candidates
        .map((query) => ({ query, rank: rankOf(query) }))
        .toSorted((a, b) => (a.rank < b.rank ? -1 : 1))
        .map(({ query }) => query)
        .filter(({ code }) => {
          const count = taken.get(code) ?? 0;
          taken.set(code, count + 1);
          return count < MOST_OF_A_PDF;
        })
        .slice(0, most);
      return [{ stratum, language, candidates: candidates.length, queries }];
    }),
  );
}
