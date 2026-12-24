import type { ZoteroDatabase } from "#client/database.ts";
import type { CitableItem } from "#queries/citable-items.ts";
import type { UnitRange } from "#search/unit-search.ts";

import type { Citation } from "./match-citations.ts";
import type { Mention } from "./mentions.ts";
import { mentionsOf, tellingMention } from "./mentions.ts";
import type { PageLabel } from "./page-label.ts";
import { mapPagesInSteps, storedLabels } from "./page-read.ts";
import type { PaperText } from "./paper-text.ts";
import { paperText } from "./paper-text.ts";

interface PlaceText {
  readonly pageIndex: number;
  readonly text: string;
  readonly ranges: readonly UnitRange[];
}

/** Where a PDF cites a paper: in a sentence of its body, or in its reference list when no sentence is sure. */
export type CitationText =
  | (PlaceText & {
      readonly _tag: "Mention";
      /** The part of `text` that is on the page of the marker. */
      readonly onPage: UnitRange;
      /** How many times the body cites the paper. */
      readonly count: number;
    })
  | (PlaceText & { readonly _tag: "Reference" });

export type CitationPlaceInPdf = CitationText &
  PageLabel & { readonly pageCount: number };

export interface CitedReference extends Pick<
  Citation,
  "pageIndex" | "start" | "end"
> {
  readonly item: CitableItem;
}

const CUT = "…";

/** The text of a mention has one character for each character of the page, and for the page break before it none or one. */
function partOnPage(
  { pageStarts, text: whole }: PaperText,
  { pageIndex, start, end, text, ranges }: Mention,
): UnitRange {
  const [[markerStart, markerEnd]] = ranges as readonly [UnitRange];
  const pageEnd =
    (pageStarts[pageIndex + 1] ?? whole.length) - pageStarts[pageIndex]! - 1;
  return [
    Math.max(text.startsWith(CUT) ? 1 : 0, markerStart - start),
    Math.min(
      text.length - (text.endsWith(CUT) ? 1 : 0),
      markerEnd + Math.max(0, pageEnd - end),
    ),
  ];
}

const CHARACTERS_BEFORE = 120;
const CHARACTERS_AFTER = 400;

function referenceText(
  { pageStarts, text }: PaperText,
  { pageIndex, start, end }: CitedReference,
): PlaceText {
  const pageStart = pageStarts[pageIndex]!;
  const from = Math.max(0, start - CHARACTERS_BEFORE);
  return {
    pageIndex,
    text: text.slice(pageStart + from, pageStart + end + CHARACTERS_AFTER),
    ranges: [[start - from, end - from]],
  };
}

function citationText(
  paper: PaperText,
  reference: CitedReference,
): CitationText {
  const mentions = mentionsOf(paper, reference, reference.item);
  const mention = tellingMention(mentions);
  if (mention === undefined)
    return { _tag: "Reference", ...referenceText(paper, reference) };
  const { pageIndex, text, ranges } = mention;
  return {
    _tag: "Mention",
    pageIndex,
    text,
    ranges,
    onPage: partOnPage(paper, mention),
    count: mentions.length,
  };
}

/** For each reference, its place. Null when another window deleted the text of the PDF. */
export function* citationPlacesIn(
  db: ZoteroDatabase,
  pdf: { readonly textID: number; readonly pageCount: number },
  {
    references,
    inflate,
  }: {
    readonly references: readonly CitedReference[];
    readonly inflate: (data: Uint8Array) => string;
  },
): Generator<void, CitationPlaceInPdf[] | null> {
  const pages = yield* mapPagesInSteps(db, pdf, {
    inflate,
    use: (page) => page,
  });
  yield;
  const labels = storedLabels(db, pdf);
  if (pages.length < pdf.pageCount || labels.length < pdf.pageCount)
    return null;
  const paper = paperText(pages);
  const places: CitationPlaceInPdf[] = [];
  for (const reference of references) {
    yield;
    const text = citationText(paper, reference);
    places.push({
      ...text,
      ...labels[text.pageIndex]!,
      pageCount: pdf.pageCount,
    });
  }
  return places;
}
