import type { ZoteroDatabase } from "#client/database.ts";
import type { CitableItem } from "#queries/citable-items.ts";
import type { UnitRange } from "#search/unit-search.ts";

import type { DurableAnchor, PdfLocator } from "@zotlit/shared/anchor";
import { quoteAt } from "@zotlit/shared/anchor-quote";

import type { Citation } from "./match-citations.ts";
import { mentionsOf, tellingMention } from "./mentions.ts";
import type { PageLabel } from "./page-label.ts";
import { mapPagesInSteps, storedLabels } from "./page-read.ts";
import type { PaperText } from "./paper-text.ts";
import { leftOutOfPageText, pageTextOf, paperText } from "./paper-text.ts";

interface PdfPaper {
  readonly paper: PaperText;
  readonly md5: string;
}

interface PlaceText {
  readonly pageIndex: number;
  readonly text: string;
  readonly ranges: readonly UnitRange[];
  /** The part of the sentence on the page, or the reference. */
  readonly anchor: DurableAnchor<PdfLocator>;
}

export type CitationText =
  | (PlaceText & {
      readonly _tag: "Mention";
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

const CHARACTERS_BEFORE = 120;
const CHARACTERS_AFTER = 400;

function anchorOf(
  { paper, md5 }: PdfPaper,
  pageIndex: number,
  range: UnitRange,
): DurableAnchor<PdfLocator> {
  const { quote, at } = quoteAt(pageTextOf(paper, pageIndex), range, {
    leftOut: leftOutOfPageText(paper, pageIndex),
  });
  return { ...quote, hint: { kind: "pdf", pageIndex, at, md5 } };
}

function referenceText(
  pdf: PdfPaper,
  { pageIndex, start, end }: CitedReference,
): PlaceText {
  const { pageStarts, text } = pdf.paper;
  const pageStart = pageStarts[pageIndex]!;
  const from = Math.max(0, start - CHARACTERS_BEFORE);
  return {
    pageIndex,
    text: text.slice(pageStart + from, pageStart + end + CHARACTERS_AFTER),
    ranges: [[start - from, end - from]],
    anchor: anchorOf(pdf, pageIndex, [start, end]),
  };
}

function citationText(pdf: PdfPaper, reference: CitedReference): CitationText {
  const mentions = mentionsOf(pdf.paper, reference, reference.item);
  const mention = tellingMention(mentions);
  if (mention === undefined)
    return { _tag: "Reference", ...referenceText(pdf, reference) };
  const { pageIndex, text, ranges, onPage } = mention;
  return {
    _tag: "Mention",
    pageIndex,
    text,
    ranges,
    anchor: anchorOf(pdf, pageIndex, onPage),
    count: mentions.length,
  };
}

/** Null when another window deleted the text of the PDF. */
export function* citationPlacesIn(
  db: ZoteroDatabase,
  pdf: {
    readonly textID: number;
    readonly pageCount: number;
    readonly md5: string;
  },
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
    const text = citationText({ paper, md5: pdf.md5 }, reference);
    places.push({
      ...text,
      ...labels[text.pageIndex]!,
      pageCount: pdf.pageCount,
    });
  }
  return places;
}
