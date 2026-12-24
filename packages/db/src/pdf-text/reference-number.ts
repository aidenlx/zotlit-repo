import type { CitableItem } from "#queries/citable-items.ts";

import { plain } from "./cited-work.ts";
import type { PaperText } from "./paper-text.ts";
import { lineIndexAt } from "./paper-text.ts";

type LabelForm = "brackets" | "parentheses" | "plain";

/** "12." and "12 Marsh" can stand in one list. */
const LABEL_FORMS: readonly (readonly [LabelForm, RegExp])[] = [
  ["brackets", /^\s*\[\d{1,3}\]/u],
  ["parentheses", /^\s*\(\d{1,3}\)/u],
  ["plain", /^\s*\d{1,3}\s?(?:\.(?!\d)|\)|(?=\s+[\p{L}"“‘*])|$)/u],
];

/** The number at the start of a line. */
interface Label {
  readonly number: number;
  readonly form: LabelForm;
  readonly line: number;
}

/** In widths of a letter. */
const MARGIN = 4;

/** A label alone in the margin can come after its reference in the text. */
function lineBeside({ lines }: PaperText, label: number): number {
  const { pageIndex, facts } = lines[label]!;
  const [, bottom, right, top] = facts.box;
  const middle = (bottom + top) / 2;
  let at = label;
  while (lines[at - 1]?.pageIndex === pageIndex) at--;
  for (; lines[at]?.pageIndex === pageIndex; at++) {
    const { box, rotation } = lines[at]!.facts;
    if (
      at !== label &&
      rotation === 0 &&
      box[1] <= middle &&
      box[3] >= middle &&
      box[0] >= right - 1 &&
      box[0] - right < MARGIN * facts.fontSize
    )
      return Math.min(at, label);
  }
  return label;
}

function labelsOf(paper: PaperText): Label[] {
  const labels = paper.lines.flatMap(({ facts }, line): Label[] => {
    const [raised] = facts.raised ?? [];
    if (raised?.span[0] === 0) {
      const text = facts.text.slice(...raised.span).trim();
      return /^\d{1,3}$/u.test(text)
        ? [{ number: Number(text), form: "plain", line }]
        : [];
    }
    for (const [form, pattern] of LABEL_FORMS) {
      const match = pattern.exec(facts.text);
      if (match === null) continue;
      const isAlone = match[0].trim() === facts.text.trim();
      return [
        {
          number: Number(/\d+/u.exec(match[0])![0]),
          form,
          line: isAlone ? lineBeside(paper, line) : line,
        },
      ];
    }
    return [];
  });
  return labels.toSorted((a, b) => a.line - b.line);
}

/** From one label to the next. A long abstract can be in the list. */
const LINES_OF_REFERENCE = 60;

/** The labels before and after this one that count on from it. */
function listAround(labels: readonly Label[], at: number): Label[] {
  const list = [labels[at]!];
  for (let before = at - 1; before >= 0; before--) {
    const label = labels[before]!;
    const first = list[0]!;
    if (first.line - label.line > LINES_OF_REFERENCE) break;
    if (label.form === first.form && label.number === first.number - 1)
      list.unshift(label);
  }
  for (let after = at + 1; after < labels.length; after++) {
    const label = labels[after]!;
    const last = list.at(-1)!;
    if (label.line - last.line > LINES_OF_REFERENCE) break;
    if (label.form === last.form && label.number === last.number + 1)
      list.push(label);
  }
  return list;
}

/** From the label to the place that names the paper, such as its title. A paper can print the names of hundreds of authors. */
const LINES_OF_AUTHORS = { most: 40, sure: 8 };
/** Two numbers in a row can be an accident, such as the numbers of two notes. */
const ENOUGH_LABELS = 3;
/** The notes of a page are a short list. */
const LABELS_OF_REFERENCES = 10;
const CHARACTERS_TO_AUTHOR = 160;
const LINES_OF_LAST_REFERENCE = 4;

export interface Range {
  readonly start: number;
  readonly end: number;
}

export interface NumberedList {
  readonly first: number;
  readonly last: number;
  /** The parts of the text that cite by the numbers of this list. */
  readonly citedIn: readonly Range[];
}

export interface ReferenceNumber {
  readonly number: number;
  readonly list: NumberedList;
}

const YEAR = /(?<!\d)(?:1[89]|20)\d\d(?!\d)/u;
const CHARACTERS_TO_YEAR = 400;
const SHARE_WITH_YEAR = 0.7;

/** Shorter lists are the steps or the recommendations of a paper more often than the references of a chapter. */
const LABELS_OF_CHAPTER = 20;

/** Each chapter of a book can have its own list. */
function otherLists(
  { text, lines }: PaperText,
  labels: readonly Label[],
  own: Range,
): Range[] {
  const startOf = ({ line }: Label) => lines[line]!.start;
  return labels.flatMap((label, at) => {
    if (label.number !== 1) return [];
    if (startOf(label) >= own.start && startOf(label) <= own.end) return [];
    const list = listAround(labels, at);
    const withYear = list.filter((one) =>
      YEAR.test(text.slice(startOf(one), startOf(one) + CHARACTERS_TO_YEAR)),
    );
    return list.length >= LABELS_OF_CHAPTER &&
      withYear.length >= SHARE_WITH_YEAR * list.length
      ? [{ start: startOf(label), end: lines[list.at(-1)!.line]!.end }]
      : [];
  });
}

/** The number that the reference list gives to the reference at this place. */
export function referenceNumber(
  paper: PaperText,
  { start, end }: Range,
  item: CitableItem,
): ReferenceNumber | null {
  const { text, lines } = paper;
  const labels = labelsOf(paper);
  const line = lineIndexAt(paper, start);
  const [first] = item.creators;
  const author = plain(first?.lastName.split(/\s+/u).at(-1) ?? "");
  const namesAuthor = (label: Label) => {
    const from = lines[label.line]!.start;
    return plain(
      text.slice(from, Math.min(start, from + CHARACTERS_TO_AUTHOR)),
    ).includes(author);
  };
  for (
    let at = labels.findLastIndex((label) => label.line <= line);
    at >= 0 && line - labels[at]!.line <= LINES_OF_AUTHORS.most;
    at--
  ) {
    const label = labels[at]!;
    const list = listAround(labels, at);
    if (list.length < ENOUGH_LABELS) continue;
    const isLast = list.at(-1) === label;
    if (isLast && line - label.line > LINES_OF_AUTHORS.sure) continue;
    if ((isLast || list.length < LABELS_OF_REFERENCES) && !namesAuthor(label))
      continue;
    const lastLine = Math.max(
      list.at(-1)!.line + LINES_OF_LAST_REFERENCE,
      isLast ? lineIndexAt(paper, end) : 0,
    );
    const own = {
      start: lines[list[0]!.line]!.start,
      end: lines[Math.min(lastLine, lines.length - 1)]!.end,
    };
    const others = otherLists(paper, labels, own);
    const before = others.findLast((other) => other.end <= own.start);
    return {
      number: label.number,
      list: {
        first: list[0]!.number,
        last: list.at(-1)!.number,
        citedIn:
          others.length === 0
            ? [
                { start: 0, end: own.start },
                { start: own.end, end: text.length },
              ]
            : [{ start: before?.end ?? 0, end: own.start }],
      },
    };
  }
  return null;
}
