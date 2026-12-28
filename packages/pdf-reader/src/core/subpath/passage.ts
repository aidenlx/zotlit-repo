import type { PdfRect } from "#/core/types.ts";

import type {
  AnchorResolution,
  DurableAnchor,
  PdfLocator,
  PdfSpan,
  StructuredChar,
  UnresolvableReason,
} from "@zotlit/pdf-structure";
import { sentencesAround, textRange } from "@zotlit/pdf-structure";

export type PassageNotice =
  | { readonly kind: "searching" }
  | { readonly kind: "cancelled"; readonly pastEnd: boolean }
  | {
      readonly kind: "moved";
      readonly pageIndex: number;
      readonly linkedPageIndex: number;
    }
  | { readonly kind: "changed" }
  | { readonly kind: "text-around-changed" }
  | {
      readonly kind: "ambiguous";
      readonly current: number;
      readonly total: number;
    }
  | { readonly kind: "unresolvable"; readonly reason: UnresolvableReason }
  /** Not found, and the open PDF ends before the page of the link. */
  | {
      readonly kind: "past-end";
      readonly linkedPageIndex: number;
      readonly pageCount: number;
    };

export interface FoundPassage {
  /** In reading order. */
  readonly places: readonly PdfSpan[];
  readonly current: number;
  /** Null: the passage is as the link says. */
  readonly notice: PassageNotice | null;
}

export function foundPassage(
  { hint }: DurableAnchor<PdfLocator>,
  resolution: AnchorResolution<PdfSpan>,
  pageCount: number,
): FoundPassage {
  switch (resolution.status) {
    case "exact":
      return { places: [resolution.place], current: 0, notice: null };
    case "relocated": {
      const { place, isVerbatim } = resolution;
      const [{ pageIndex }] = place;
      return {
        places: [place],
        current: 0,
        notice:
          pageIndex === hint.pageIndex
            ? { kind: isVerbatim ? "text-around-changed" : "changed" }
            : { kind: "moved", pageIndex, linkedPageIndex: hint.pageIndex },
      };
    }
    case "ambiguous": {
      const places = resolution.candidates.toSorted(([a], [b]) =>
        a.pageIndex === b.pageIndex
          ? a.start - b.start
          : a.pageIndex - b.pageIndex,
      );
      const pagesAway = places.map(([{ pageIndex }]) =>
        Math.abs(pageIndex - hint.pageIndex),
      );
      return atPlace(places, pagesAway.indexOf(Math.min(...pagesAway)));
    }
    case "unresolvable":
      return {
        places: [],
        current: 0,
        notice:
          hint.pageIndex < pageCount
            ? { kind: "unresolvable", reason: resolution.reason }
            : { kind: "past-end", linkedPageIndex: hint.pageIndex, pageCount },
      };
  }
}

export const cancelledNotice = (
  { hint }: DurableAnchor<PdfLocator>,
  pageCount: number,
): PassageNotice => ({
  kind: "cancelled",
  pastEnd: hint.pageIndex >= pageCount,
});

const atPlace = (
  places: readonly PdfSpan[],
  current: number,
): FoundPassage => ({
  places,
  current,
  notice: { kind: "ambiguous", current, total: places.length },
});

export const besidePassage = (
  { places, current }: FoundPassage,
  by: 1 | -1,
): FoundPassage =>
  atPlace(places, (current + by + places.length) % places.length);

export interface PassageMark {
  readonly kind: "passage" | "term";
  readonly rect: PdfRect;
}

export function passageMarks(
  place: PdfSpan,
  charsOf: (pageIndex: number) => readonly StructuredChar[],
): ReadonlyMap<number, readonly PassageMark[]> {
  const marksOf = (kind: PassageMark["kind"], runs: readonly PdfSpan[0][]) =>
    runs.flatMap(({ pageIndex, start, end }) =>
      textRange(charsOf(pageIndex), start, end).rects.map((rect) => ({
        pageIndex,
        mark: { kind, rect },
      })),
    );
  const passage = sentencesAround(place, charsOf);
  const lengthOf = (span: PdfSpan) =>
    span.reduce((sum, { start, end }) => sum + end - start, 0);
  const marks = [
    ...marksOf("passage", passage),
    ...(lengthOf(passage) > lengthOf(place) ? marksOf("term", place) : []),
  ];
  return new Map(
    Array.from(
      Map.groupBy(marks, ({ pageIndex }) => pageIndex),
      ([pageIndex, onPage]) => [pageIndex, onPage.map(({ mark }) => mark)],
    ),
  );
}
