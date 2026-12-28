import type { CitableItem } from "#queries/citable-items.ts";
import type { UnitRange } from "#search/unit-search.ts";

import { regex } from "@zotlit/config/regex";
import { PAGE_BREAK_IN_WORD } from "@zotlit/shared/passage";
import { sentenceAround } from "@zotlit/shared/sentence";
import { UNSPACED } from "@zotlit/shared/text-norm";

import { authorYearMarkers } from "./author-year-marker.ts";
import type { Citation } from "./match-citations.ts";
import { numberMarkers } from "./number-marker.ts";
import { PAGE_BREAK } from "./page-text.ts";
import type { PaperText } from "./paper-text.ts";
import { pageTextOf } from "./paper-text.ts";
import type { Range } from "./reference-number.ts";
import { referenceNumber } from "./reference-number.ts";

export interface Mention {
  readonly pageIndex: number;
  /** The marker, such as "[3–7]" or "Marsh et al., 2014", as offsets in the body of the page. */
  readonly start: number;
  readonly end: number;
  readonly text: string;
  /** The marker in `text`. */
  readonly ranges: readonly UnitRange[];
  /** The part of `text` that is on the page of the marker, as offsets in the body of that page. */
  readonly onPage: UnitRange;
  /** How many references the marker cites. */
  readonly references: number;
}

const YEARS = /(?:1[89]|20)\d\d[a-z]?/gu;
const LONGEST_GROUP = 400;

/** "(Marsh, 2014; Holt & Lind, 2016)" is one group. */
function referencesInGroup(text: string, { start, end }: Range): number {
  const before = text.slice(Math.max(0, start - LONGEST_GROUP), start);
  const open = before.lastIndexOf("(");
  if (open <= before.lastIndexOf(")")) return 1;
  const [after = ""] = text.slice(end, end + LONGEST_GROUP).split(")", 1);
  return 1 + ((before.slice(open) + after).match(YEARS)?.length ?? 0);
}

function markersOf(
  paper: PaperText,
  reference: Range,
  item: CitableItem,
): (Range & { readonly references: number })[] {
  const numbered = referenceNumber(paper, reference, item);
  if (numbered !== null) {
    const { number, list } = numbered;
    const markers = numberMarkers(paper, list)
      .filter(({ numbers }) => numbers.includes(number))
      .map(({ start, end, numbers }) => ({
        start,
        end,
        references: numbers.length,
      }));
    if (markers.length > 0) return markers;
  }
  return authorYearMarkers(paper, reference, item).map((marker) => ({
    ...marker,
    references: referencesInGroup(paper.text, marker),
  }));
}

const LONGEST_TEXT = 300;
/** The claim of a citation comes before its marker more often than after it. */
const SHARE_AFTER_MARKER = 0.25;
const CUT = "…";

const withoutPageBreaks = (text: string): string =>
  text.replaceAll(PAGE_BREAK_IN_WORD, "").replaceAll(PAGE_BREAK, " ");

const wordStartAfter = (text: string, at: number): number => {
  const space = text.slice(at, at + 20).indexOf(" ");
  return space === -1 ? at : at + space + 1;
};
const wordEndBefore = (text: string, at: number): number => {
  const space = text.slice(Math.max(0, at - 20), at).lastIndexOf(" ");
  return space === -1 ? at : at - Math.min(20, at) + space;
};

function excerpt(
  { text }: PaperText,
  sentence: Range,
  marker: Range,
): Pick<Mention, "text" | "ranges"> & { readonly shown: Range } {
  const free = Math.max(0, LONGEST_TEXT - (marker.end - marker.start));
  const before = marker.start - sentence.start;
  const after = sentence.end - marker.end;
  const keptAfter = Math.min(
    after,
    Math.max(free - before, Math.round(free * SHARE_AFTER_MARKER)),
  );
  const keptBefore = Math.min(before, free - keptAfter);
  const start =
    keptBefore === before
      ? sentence.start
      : Math.min(wordStartAfter(text, marker.start - keptBefore), marker.start);
  const end =
    keptAfter === after
      ? sentence.end
      : Math.max(wordEndBefore(text, marker.end + keptAfter), marker.end);
  const lead =
    (start === sentence.start ? "" : CUT) +
    withoutPageBreaks(text.slice(start, marker.start));
  const printed = withoutPageBreaks(text.slice(marker.start, marker.end));
  return {
    text:
      lead +
      printed +
      withoutPageBreaks(text.slice(marker.end, end)) +
      (end === sentence.end ? "" : CUT),
    ranges: [[lead.length, lead.length + printed.length]],
    shown: { start, end },
  };
}

export function mentionsOf(
  paper: PaperText,
  { pageIndex, start, end }: Pick<Citation, "pageIndex" | "start" | "end">,
  item: CitableItem,
): Mention[] {
  const pageStart = paper.pageStarts[pageIndex]!;
  const reference = { start: pageStart + start, end: pageStart + end };
  return markersOf(paper, reference, item).map(({ references, ...marker }) => {
    const page = paper.pageStarts.findLastIndex(
      (first) => first <= marker.start,
    );
    const first = paper.pageStarts[page]!;
    const { shown, ...marked } = excerpt(
      paper,
      sentenceAround(paper, marker),
      marker,
    );
    return {
      pageIndex: page,
      start: marker.start - first,
      end: marker.end - first,
      ...marked,
      onPage: [
        Math.max(shown.start - first, 0),
        Math.min(shown.end - first, pageTextOf(paper, page).length),
      ],
      references,
    };
  });
}

const WORD = /\p{L}[\p{L}'’-]*/gu;
const SMALL_WORD = /^\p{Ll}/u;
const UNSPACED_LETTER = regex.as(`[${UNSPACED}]`, "gu");

/** A cell of a table and a list of names have few small words. */
function isProse({ text }: Mention): boolean {
  if ((text.match(UNSPACED_LETTER)?.length ?? 0) > 12) return true;
  const words = text.match(WORD) ?? [];
  const small = words.filter((word) => SMALL_WORD.test(word));
  return small.length >= 5 && small.length >= 0.55 * words.length;
}

export const tellingMention = (
  mentions: readonly Mention[],
): Mention | undefined => {
  const prose = mentions.filter(isProse);
  const candidates = prose.length > 0 ? prose : mentions;
  return candidates.toSorted((a, b) => a.references - b.references)[0];
};
