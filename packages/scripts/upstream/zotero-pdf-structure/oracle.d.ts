import type { Rect, StructuredChar, ZoteroChar } from "./port.js";

export type { Rect, StructuredChar, ZoteroChar } from "./port.js";
export { getPageLabels, getStructuredChars } from "./port.js";

export interface PdfDocument {
  readonly numPages: number;
  getPageLabels(): Promise<string[] | null>;
  getPage(pageNumber: number): Promise<{
    readonly view: Rect;
    getTextContent(): Promise<{
      readonly items: readonly { readonly chars?: readonly ZoteroChar[] }[];
    }>;
  }>;
}

/** Zotero's PDF.js, with its worker code on the same thread. */
export declare function getDocument(options: {
  readonly data: Uint8Array;
  readonly useWorkerFetch?: boolean;
  readonly isEvalSupported?: boolean;
}): { readonly promise: Promise<PdfDocument> };

export interface SelectionPage {
  readonly viewBox: Rect;
  readonly chars: readonly StructuredChar[];
}

export type SelectionPages = Readonly<Record<number, SelectionPage>>;

export interface SelectionRange {
  anchorOffset: number;
  headOffset: number;
  anchor?: boolean;
  head?: boolean;
  collapsed?: boolean;
  position: { pageIndex: number; rects: Rect[] };
  text: string;
}

export interface TextOffset {
  readonly pageIndex: number;
  readonly offset: number;
}

export declare function extractRange(options: {
  chars: readonly StructuredChar[];
  pageIndex: number;
  anchor: number;
  head: number;
}): { position: { rects: Rect[] }; text: string } | null;

export declare function extractRangeByRects(options: {
  chars: readonly StructuredChar[];
  pageIndex: number;
  rects: readonly Rect[];
}): { from: number; to: number } | null;

export declare function getSelectionRanges(
  pdfPages: SelectionPages,
  anchor: TextOffset,
  head: TextOffset,
): (SelectionRange & { readonly sortIndex: string })[];

export declare function getSelectionRangesByPosition(
  pdfPages: SelectionPages,
  position: { readonly pageIndex: number; readonly rects: readonly Rect[] },
): SelectionRange[];

export declare function getReversedSelectionRanges(
  ranges: SelectionRange[],
): SelectionRange[];

export declare function getModifiedSelectionRanges(
  pdfPages: SelectionPages,
  ranges: SelectionRange[],
  head:
    | { readonly pageIndex: number; readonly rects: readonly Rect[] }
    | "left"
    | "right"
    | "up"
    | "down",
): SelectionRange[];
