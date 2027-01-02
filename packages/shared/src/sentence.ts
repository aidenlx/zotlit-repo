import { regex } from "@zotlit/config/regex";

export interface TextRange {
  readonly start: number;
  readonly end: number;
}

export interface PlacedLine extends TextRange {
  readonly pageIndex: number;
  readonly facts: {
    readonly text: string;
    readonly hyphenDropped: boolean;
    readonly endsParagraph: boolean;
    readonly box: readonly [number, number, number, number];
    readonly fontSize: number;
  };
}

export interface TextInLines {
  readonly text: string;
  readonly lines: readonly PlacedLine[];
}

export function lineIndexAt(
  { lines }: Pick<TextInLines, "lines">,
  offset: number,
): number {
  let first = 0;
  let last = lines.length - 1;
  while (first < last) {
    const middle = (first + last + 1) >> 1;
    if (lines[middle]!.start <= offset) first = middle;
    else last = middle - 1;
  }
  return first;
}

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
const SHORT_LINE = 0.8;

const widthOf = ({ facts: { box } }: PlacedLine) => box[2] - box[0];
const isShort = (line: PlacedLine, next: PlacedLine) =>
  widthOf(line) < SHORT_LINE * widthOf(next);

const OTHER_SIZE_POINTS = 1;
const isAllInOtherSize = (sentence: readonly PlacedLine[], next: PlacedLine) =>
  sentence.every(
    ({ facts }) =>
      Math.abs(facts.fontSize - next.facts.fontSize) >= OTHER_SIZE_POINTS,
  );

/** A heading and the lines of an address have no full stop. */
export const isBlockEnd = (line: PlacedLine, next: PlacedLine): boolean =>
  !line.facts.hyphenDropped &&
  !LOWER_CASE_START.test(next.facts.text) &&
  (line.pageIndex === next.pageIndex
    ? line.facts.endsParagraph &&
      (CAPITAL_START.test(next.facts.text) || isShort(line, next))
    : line.facts.endsParagraph ||
      CAPITAL_START.test(next.facts.text) ||
      isShort(line, next));

interface Break {
  readonly end: number;
  readonly nextStart: number;
}

function breaksIn(inLines: TextInLines, { start, end }: TextRange): Break[] {
  const { text, lines } = inLines;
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
      nextStart: from + match.length,
    });
  }
  const sentenceUpTo = (at: number) => {
    const from = breaks
      .map(({ nextStart }) => nextStart)
      .filter((nextStart) => nextStart < lines[at]!.end);
    return lines.slice(lineIndexAt(inLines, Math.max(start, ...from)), at + 1);
  };
  for (
    let at = lineIndexAt(inLines, start);
    at + 1 < lines.length && lines[at]!.start < end;
    at++
  ) {
    const line = lines[at]!;
    const next = lines[at + 1]!;
    if (
      isBlockEnd(line, next) ||
      (line.pageIndex !== next.pageIndex &&
        isAllInOtherSize(sentenceUpTo(at), next))
    )
      breaks.push({ end: line.end, nextStart: next.start });
  }
  return breaks.sort((a, b) => a.end - b.end);
}

export function sentencesOf(inLines: TextInLines): TextRange[] {
  const length = inLines.lines.at(-1)?.end ?? 0;
  const sentences: TextRange[] = [];
  let start = 0;
  for (const { end, nextStart } of [
    ...breaksIn(inLines, { start, end: length }),
    { end: length, nextStart: length },
  ]) {
    if (end > start) sentences.push({ start, end });
    start = Math.max(start, nextStart);
  }
  return sentences;
}

export function sentenceAround(
  inLines: TextInLines,
  marker: TextRange,
): TextRange {
  const { text } = inLines;
  const first = Math.max(0, marker.start - LONGEST_SENTENCE);
  const last = Math.min(text.length, marker.end + LONGEST_SENTENCE);
  const breaks = breaksIn(inLines, { start: first, end: last });
  const starts = [
    first,
    ...breaks
      .map(({ nextStart }) => nextStart)
      .filter((from) => from <= marker.start),
  ].sort((a, b) => b - a);
  const end = breaks.find((found) => found.end >= marker.end)?.end ?? last;
  // After a long quotation the marker stands alone: "… to the sea. (Marsh, 2014, p. 50)"
  const start = starts.find(
    (from) =>
      countLetters(text.slice(from, marker.start)) +
        countLetters(text.slice(marker.end, end)) >=
      ENOUGH_LETTERS,
  );
  return { start: start ?? starts[0]!, end };
}
