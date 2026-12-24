import { regex } from "@zotlit/config/regex";

import type { PaperLine, PaperText } from "./paper-text.ts";
import { lineIndexAt } from "./paper-text.ts";
import type { NumberedList } from "./reference-number.ts";

/** "[3, 7–9]": the place where a paper cites references by their numbers. */
export interface NumberMarker {
  readonly start: number;
  readonly end: number;
  readonly numbers: readonly number[];
}

const DASH = "[-\\u2010-\\u2015\\u2212]";
const NUMBER_OR_RANGE = regex.as<
  string,
  { captures: [first: string, last: string | undefined] }
>(`(\\d+)(?:\\s*${DASH}\\s*(\\d+))?`, "gu");
const LONGEST_RANGE = 60;

/** Null for a text that is no list of numbers. "12, Theorem 3" is the number 12. */
function numbersIn(text: string): number[] | null {
  const numbers: number[] = [];
  let read = 0;
  for (const match of text.matchAll(NUMBER_OR_RANGE)) {
    const between = text.slice(read, match.index);
    if (numbers.length > 0 && /^\s*[,;]\s*\p{L}/u.test(between)) break;
    if (!(numbers.length > 0 ? /^[\s,;]+$/u : /^\s*$/u).test(between))
      return null;
    const first = Number(match[1]);
    const last = Number(match[2] ?? match[1]);
    if (last < first || last - first > LONGEST_RANGE) return null;
    for (let number = first; number <= last; number++) numbers.push(number);
    read = match.index + match[0].length;
  }
  const rest = text.slice(read);
  return numbers.length > 0 && /^\s*(?:$|[,;:]\s*\p{L})/u.test(rest)
    ? numbers
    : null;
}

const IN_BRACKETS = /\[\s*\d{1,3}(?:[^\d[\]][^[\]]*)?\]/gu;
const ONLY_A_DASH = regex.as(`^\\s*${DASH}\\s*$`, "u");
const NUMBERS_WITH_SPACES = /\d\s+\d/u;

function bracketMarkers({ text }: PaperText): NumberMarker[] {
  const markers: NumberMarker[] = [];
  for (const { 0: match, index: start } of text.matchAll(IN_BRACKETS)) {
    const list = match.slice(1, -1);
    const numbers = NUMBERS_WITH_SPACES.test(list) ? null : numbersIn(list);
    if (numbers === null) continue;
    const end = start + match.length;
    const before = markers.at(-1);
    // "[12]–[15]"
    if (before && ONLY_A_DASH.test(text.slice(before.end, start))) {
      const range = numbersIn(`${before.numbers.at(-1)}-${numbers[0]}`)?.slice(
        1,
        -1,
      );
      if (range) {
        markers[markers.length - 1] = {
          start: before.start,
          end,
          numbers: [...before.numbers, ...range, ...numbers],
        };
        continue;
      }
    }
    markers.push({ start, end, numbers });
  }
  return markers.filter(
    ({ start, end }) =>
      !isIndex(text.slice(Math.max(0, start - 24), start), text[end]),
  );
}

const AFTER_OPERATOR = /[=∈×+−<>≤≥|∑∏·∙√^_⊂⊆]\s*$/u;
const AFTER_VARIABLE = /(?:^|[^\p{L}'’])[\p{sc=Latin}\p{sc=Greek}]$/u;
const AFTER_UNIT = /\d\s?\p{L}$/u;

/** "θ[1]", "x[y[1]]" and "∈ [2, 3]", but not "the state ρ [1]" and "7.8 g[1]" */
const isIndex = (before: string, next: string | undefined): boolean =>
  AFTER_OPERATOR.test(before) ||
  (next === "]" && !/[\s[]$/u.test(before)) ||
  (AFTER_VARIABLE.test(before) && !AFTER_UNIT.test(before));

const IN_PARENTHESES = regex.as(
  `\\(\\s*\\d{1,3}(?:[\\s,;]|${DASH}|\\d)*\\)(?!\\s*[=<>])`,
  "gu",
);
/** "Eq. (3)", "f (3)" and "n = 12 (3)", but not "in 2014 (3)" and "DESeq2 (3)" */
const NAMES_NO_REFERENCE =
  /(?:\b(?:eqs?|equations?|figs?|figures?|tables?|steps?|sections?|appendix|cases?|items?|conditions?|properties|lemma|theorem|part|i\.e|panel)\.?|[=<>≤≥±%]|(?<![\p{L}\d])(?!(?:19|20)\d\d\s*$)[\d.]*\d|(?<![\p{L}'’])\p{L})\s*$/iu;

const parenthesisMarkers = ({ text }: PaperText): NumberMarker[] =>
  Array.from(text.matchAll(IN_PARENTHESES)).flatMap(
    ({ 0: match, index: start }) => {
      const numbers = numbersIn(match.slice(1, -1));
      return numbers === null ||
        NAMES_NO_REFERENCE.test(text.slice(Math.max(0, start - 14), start))
        ? []
        : [{ start, end: start + match.length, numbers }];
    },
  );

const RAISED_LIST = regex.as(`^\\d{1,3}(?:(?:[\\s,]|${DASH})+\\d{1,3})*`, "u");
const UNIT =
  /(?:^|[\s\d/·(])(?:[ckmnµμ]?m|km|ha|ft|in|s|kg|kcal|[RrRχxXNn])\s*$/u;
const VARIABLE = /(?:^|[^\p{L}\d'’])[\p{sc=Latin}\p{sc=Greek}]$/u;
const WORD =
  /(?:^|[\s(“"‘[/‐–—-])[\p{sc=Latin}\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}'’]{2,}[)\].,;:”’"%]*$/u;

/** "10 m²", "x²" and "10³" */
const isPower = (before: string, number: number): boolean =>
  UNIT.test(before) ||
  VARIABLE.test(before) ||
  /(?:^|[^\p{L}])\d+$/u.test(before) ||
  (number <= 3 && !WORD.test(before));

const AFTER_SIGN = /[=+−×<>≤≥|(/]\s*$/u;

/** The number of an affiliation stands at the start of its line, or before a letter. */
function isAffiliation(
  { text }: PaperText,
  { start, end, numbers }: NumberMarker,
  line: PaperLine,
): boolean {
  if (/^\p{L}/u.test(text.slice(end, end + 2))) return true;
  if (numbers.length > 1) return false;
  return (
    line.start === start || /[.;,)]\s+$/u.test(text.slice(start - 3, start))
  );
}

const DEGREE = "(?:M\\.?D|Ph\\.?D|MPH|MS|MA|BA|RN|BSc|MSc)\\.?";
const PERSON = regex.as(
  `(?:^|[\\s,&|\\d✉*†‡#])\\p{Lu}[\\p{L}.'’‐-]*(?:\\s+(?:\\p{Ll}{1,3}\\s+)?\\p{L}[\\p{L}.'’‐-]*){0,3}\\s+\\p{L}*\\p{Lu}[\\p{L}.'’‐-]*\\s*(?:,(?:\\s*${DEGREE},?)*)?\\s*$`,
  "u",
);

/** "Ada Marsh¹, Ben Holt²" */
function namesAuthors({ text }: PaperText, { start, facts }: PaperLine) {
  const numbers = (facts.raised ?? []).filter(({ span }) =>
    /\d/u.test(facts.text.slice(...span)),
  );
  const names = numbers.filter(({ span: [at] }) =>
    PERSON.test(text.slice(Math.max(0, start + at - 60), start + at)),
  );
  return names.length >= 2 && names.length * 2 >= numbers.length;
}

function raisedMarkers(paper: PaperText): NumberMarker[] {
  const { text } = paper;
  const markers: NumberMarker[] = [];
  for (const line of paper.lines) {
    const { raised = [], text: printed } = line.facts;
    if (raised.length === 0 || namesAuthors(paper, line)) continue;
    for (const { span } of raised) {
      const run = printed.slice(...span);
      const at = run.search(/[^\s,.;()]/u);
      const list = RAISED_LIST.exec(run.slice(at))?.[0];
      if (list === undefined) continue;
      const rest = run.slice(at + list.length);
      if (/[^\s,.;()\-\u{2010}-\u{2015}\u{2212}]/u.test(rest)) continue;
      const start = line.start + span[0] + at;
      const end = start + list.length;
      const numbers = numbersIn(list);
      if (numbers === null) continue;
      const near = text.slice(Math.max(0, start - 40), start);
      const marker = { start, end, numbers };
      if (AFTER_SIGN.test(near) || isAffiliation(paper, marker, line)) continue;
      if (numbers.length === 1 && isPower(near, numbers[0]!)) continue;
      markers.push(marker);
    }
  }
  return markers;
}

const LIST = `\\d{1,3}(?:(?:,|${DASH})\\d{1,3})*`;
const AFTER_ET_AL = regex.as(`(?<=\\bet al\\.)${LIST}(?![\\d.]*\\d)`, "gu");
const AT_LINE_END = regex.as(`(?<=\\p{L}[.,;:)”"]{0,2})${LIST}$`, "u");
const AFTER_REFERENCE_WORD = regex.as(
  `(?<=\\b[Rr]efs?\\.\\s*)\\d{1,3}(?:\\s*(?:,|and|&|${DASH})\\s*\\d{1,3})*(?![\\d.]*\\d)`,
  "gu",
);

/** The numbers of a paper with raised numbers that the record does not have as raised. */
function flatMarkers({ text, lines }: PaperText): NumberMarker[] {
  const markers: NumberMarker[] = [];
  const add = (start: number, list: string) => {
    const numbers = numbersIn(list.replaceAll(/and|&/gu, ","));
    if (numbers) markers.push({ start, end: start + list.length, numbers });
  };
  for (const { 0: list, index } of text.matchAll(AFTER_REFERENCE_WORD))
    add(index, list);
  for (const [at, { start, pageIndex, facts }] of lines.entries()) {
    if (facts.raised !== undefined) continue;
    for (const { 0: list, index } of facts.text.matchAll(AFTER_ET_AL))
      add(start + index, list);
    // The font size of a short last line is that of its long number: "cases.12,15,19-21"
    const before = lines[at - 1];
    if (
      before?.pageIndex === pageIndex &&
      facts.fontSize <= 0.8 * before.facts.fontSize &&
      2 * facts.text.length <= before.facts.text.length
    ) {
      const match = AT_LINE_END.exec(facts.text);
      if (match) add(start + match.index, match[0]);
    }
  }
  return markers;
}

/** The numbers go up in the order of the text. The first page has those of the affiliations before the first citation. */
function withoutAuthors(
  paper: PaperText,
  markers: readonly NumberMarker[],
): readonly NumberMarker[] {
  const { size } = new Set(markers.flatMap(({ numbers }) => numbers));
  const pageOf = ({ start }: NumberMarker) =>
    paper.lines[lineIndexAt(paper, start)]!.pageIndex;
  const seen = new Set<number>();
  for (const [at, marker] of [...markers.entries()].toReversed()) {
    for (const number of marker.numbers) seen.add(number);
    if (
      seen.size === size &&
      marker.numbers.includes(1) &&
      pageOf(marker) === pageOf(markers[0]!)
    )
      return markers.slice(at);
  }
  return markers;
}

/** The share of the list that the text must cite in one form. A formula number "(3)" and a power are no citation, so the other two forms need more. */
const ENOUGH_CITED = { brackets: 0.3, other: 0.5 };

/** Where the text cites the references of this list. Empty when no form of marker is sure. */
export function numberMarkers(
  paper: PaperText,
  list: NumberedList,
): readonly NumberMarker[] {
  const inText = (markers: readonly NumberMarker[]) =>
    markers.filter(
      ({ start, end, numbers }) =>
        list.citedIn.some((part) => start >= part.start && end <= part.end) &&
        numbers.every((number) => number >= 1 && number <= list.last),
    );
  const shareCited = (markers: readonly NumberMarker[]) =>
    new Set(
      markers
        .flatMap(({ numbers }) => numbers)
        .filter((number) => number >= list.first),
    ).size /
    (list.last - list.first + 1);
  const brackets = inText(bracketMarkers(paper));
  if (shareCited(brackets) >= ENOUGH_CITED.brackets) return brackets;
  const raised = withoutAuthors(
    paper,
    inText(
      [...raisedMarkers(paper), ...flatMarkers(paper)].toSorted(
        (a, b) => a.start - b.start,
      ),
    ),
  );
  const parentheses = inText(parenthesisMarkers(paper));
  const best =
    shareCited(parentheses) > shareCited(raised) ? parentheses : raised;
  return shareCited(best) >= ENOUGH_CITED.other ? best : [];
}
