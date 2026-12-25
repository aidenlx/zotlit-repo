import { regex } from "@zotlit/config/regex";

import { PAGE_BREAK } from "./page-text.ts";
import type { PaperLine, PaperText } from "./paper-text.ts";
import { lineIndexAt } from "./paper-text.ts";
import type { Range } from "./reference-number.ts";

const NUMBERS = "\\d{1,3}(?:[,;\\s\\u2010-\\u2015\\u2212-]+\\d{1,3})*";
/** At a page end, a full stop is enough: the next page can go on with a sentence from above a note or a caption. The marker after the full stop belongs to the sentence before it: "of rivers.12 The" and "of rivers. [12] The" */
const SENTENCE_END = regex.as<
  string,
  {
    names: { stop: string | undefined; marker: string | undefined };
  }
>(
  `(?<stop>[.!?])["”’')\\]]*(?<marker>\\s?\\[${NUMBERS}\\]|(?<!\\d\\.)${NUMBERS})?(?:${PAGE_BREAK}|\\s+(?!\\(\\p{Ll})(?=[^\\s\\p{Ll},;)]))|[。！？]["”』」)\\]]*(?:\\[${NUMBERS}\\])?\\s*`,
  "gu",
);
/** A dot after one of these, or after an initial, ends no sentence. */
const SHORT_FORM =
  /(?:^|[^\p{L}])(?:al|approx|ca|cf|chs?|dept|drs?|eds?|eqs?|e\.g|etc|figs?|i\.e|incl|mrs?|ms|nos?|pp?|prof|refs?|resp|secs?|sp|spp|st|suppl|tabs?|viz|vols?|vs)$/iu;
const INITIAL = /(?:^|[^\p{L}])\p{Lu}$/u;

const LONGEST_SENTENCE = 1200;
const ENOUGH_LETTERS = 5;

const countLetters = (text: string): number =>
  text.match(/\p{L}/gu)?.length ?? 0;

const CAPITAL_START = /^\s*["“‘(]?\p{Lu}/u;
const LOWER_CASE_START = /^\s*[("“‘]?[\p{Ll},;)]/u;
const SHORT_LINE = 0.8;

const widthOf = ({ facts: { box } }: PaperLine) => box[2] - box[0];
const isShort = (line: PaperLine, next: PaperLine) =>
  widthOf(line) < SHORT_LINE * widthOf(next);

/** In points. A caption, a note or a page head at a page end has another size than the text on the next page. In 30 papers and books, no sentence goes on over a page end with such a change. */
const OTHER_SIZE = 1;
const isOtherText = (line: PaperLine, next: PaperLine) =>
  line.pageIndex !== next.pageIndex &&
  Math.abs(line.facts.fontSize - next.facts.fontSize) >= OTHER_SIZE;

/** A heading and the lines of an address have no full stop. */
const isBlockEnd = (line: PaperLine, next: PaperLine): boolean =>
  isOtherText(line, next) ||
  (!line.facts.hyphenDropped &&
    !LOWER_CASE_START.test(next.facts.text) &&
    (line.pageIndex === next.pageIndex
      ? line.facts.endsParagraph &&
        (CAPITAL_START.test(next.facts.text) || isShort(line, next))
      : line.facts.endsParagraph ||
        CAPITAL_START.test(next.facts.text) ||
        isShort(line, next)));

/** Where a sentence ends, and where the next one starts. */
interface Break {
  readonly end: number;
  readonly next: number;
}

/** In no order, and a line end after a full stop can give the same break again. */
function breaksIn(paper: PaperText, { start, end }: Range): Break[] {
  const { text, lines } = paper;
  const breaks: Break[] = [];
  const near = text.slice(start, end);
  for (
    let found = SENTENCE_END.exec(near);
    found !== null;
    found = SENTENCE_END.exec(near)
  ) {
    const { 0: match, index, groups } = found;
    if (
      groups.stop === "." &&
      groups.marker === undefined &&
      [SHORT_FORM, INITIAL].some((form) =>
        form.test(near.slice(Math.max(0, index - 12), index)),
      )
    )
      continue;
    const from = start + index;
    breaks.push({
      end: from + match.trimEnd().length,
      next: from + match.length,
    });
  }
  for (
    let at = lineIndexAt(paper, start);
    at + 1 < lines.length && lines[at]!.start < end;
    at++
  )
    if (isBlockEnd(lines[at]!, lines[at + 1]!))
      breaks.push({ end: lines[at]!.end, next: lines[at + 1]!.start });
  return breaks;
}

/** In order. */
export function sentencesOf(paper: PaperText): Range[] {
  const length = paper.lines.at(-1)?.end ?? 0;
  const sentences: Range[] = [];
  let start = 0;
  for (const { end, next } of [
    ...breaksIn(paper, { start, end: length }).toSorted(
      (a, b) => a.end - b.end,
    ),
    { end: length, next: length },
  ]) {
    if (end > start) sentences.push({ start, end });
    start = Math.max(start, next);
  }
  return sentences;
}

export function sentenceAround(paper: PaperText, marker: Range): Range {
  const { text } = paper;
  const first = Math.max(0, marker.start - LONGEST_SENTENCE);
  const last = Math.min(text.length, marker.end + LONGEST_SENTENCE);
  const breaks = breaksIn(paper, { start: first, end: last });
  const starts = [
    first,
    ...breaks.map(({ next }) => next).filter((next) => next <= marker.start),
  ].sort((a, b) => b - a);
  const end = Math.min(
    last,
    ...breaks.map(({ end: from }) => from).filter((from) => from >= marker.end),
  );
  // After a long quotation the marker stands alone: "… to the sea. (Marsh, 2014, p. 50)"
  const start = starts.find(
    (from) =>
      countLetters(text.slice(from, marker.start)) +
        countLetters(text.slice(marker.end, end)) >=
      ENOUGH_LETTERS,
  );
  return { start: start ?? starts[0]!, end };
}
