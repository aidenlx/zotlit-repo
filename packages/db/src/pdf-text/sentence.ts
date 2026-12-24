import { regex } from "@zotlit/config/regex";

import type { PaperLine, PaperText } from "./paper-text.ts";
import { lineIndexAt } from "./paper-text.ts";
import type { Range } from "./reference-number.ts";

const NUMBERS = "\\d{1,3}(?:[,;\\s\\u2010-\\u2015\\u2212-]+\\d{1,3})*";
/** The marker after the full stop belongs to the sentence before it: "of rivers.12 The" and "of rivers. [12] The" */
const SENTENCE_END = regex.as<
  string,
  {
    names: { stop: string | undefined; marker: string | undefined };
  }
>(
  `(?<stop>[.!?])["”’')\\]]*(?<marker>\\s?\\[${NUMBERS}\\]|(?<!\\d\\.)${NUMBERS})?\\s+(?!\\(\\p{Ll})(?=[^\\s\\p{Ll},;)])|[。！？]["”』」)\\]]*(?:\\[${NUMBERS}\\])?\\s*`,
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
/** As a share of the next line. The record can have a full line in a paragraph as its end. */
const SHORT_LINE = 0.8;

const widthOf = ({ facts: { box } }: PaperLine) => box[2] - box[0];
const isShort = (line: PaperLine, next: PaperLine) =>
  widthOf(line) < SHORT_LINE * widthOf(next);

/** A heading and the lines of an address have no full stop. */
const isBlockEnd = (line: PaperLine, next: PaperLine): boolean =>
  !line.facts.hyphenDropped &&
  !LOWER_CASE_START.test(next.facts.text) &&
  (line.pageIndex === next.pageIndex
    ? line.facts.endsParagraph &&
      (CAPITAL_START.test(next.facts.text) || isShort(line, next))
    : line.facts.endsParagraph ||
      CAPITAL_START.test(next.facts.text) ||
      isShort(line, next));

/** The sentence that holds this marker. A paragraph, and a page that goes on with a capital, end it too. */
export function sentenceAround(paper: PaperText, marker: Range): Range {
  const { text, lines } = paper;
  const first = Math.max(0, marker.start - LONGEST_SENTENCE);
  const last = Math.min(text.length, marker.end + LONGEST_SENTENCE);
  const starts = [first];
  let end = last;
  const breakAt = (from: number, next: number) => {
    if (next <= marker.start) starts.push(next);
    else if (from >= marker.end) end = Math.min(end, from);
  };
  const near = text.slice(first, last);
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
    const from = first + index;
    breakAt(from + match.trimEnd().length, from + match.length);
  }
  for (
    let at = lineIndexAt(paper, first);
    at + 1 < lines.length && lines[at]!.start < last;
    at++
  )
    if (isBlockEnd(lines[at]!, lines[at + 1]!))
      breakAt(lines[at]!.end, lines[at + 1]!.start);
  starts.sort((a, b) => b - a);
  // After a long quotation the marker stands alone: "… to the sea. (Marsh, 2014, p. 50)"
  const start = starts.find(
    (from) =>
      countLetters(text.slice(from, marker.start)) +
        countLetters(text.slice(marker.end, end)) >=
      ENOUGH_LETTERS,
  );
  return { start: start ?? starts[0]!, end };
}
