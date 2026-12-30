export type Rect = readonly [number, number, number, number];

/** A character as Zotero's PDF.js gives it. */
export interface ZoteroChar {
  c: string;
  u: string;
  rect: Rect;
  fontSize: number;
  fontName: string;
  rotation: number;
  baseline: number;
}

export interface StructuredChar extends ZoteroChar {
  offset: number;
  inlineRect: Rect;
  pageIndex?: number;
  spaceAfter?: boolean;
  wordBreakAfter?: boolean;
  lineBreakAfter?: boolean;
  paragraphBreakAfter?: boolean;
  ignorable?: boolean;
}

/** Orders the characters and writes the fields of `StructuredChar` on the objects that it gets. */
export declare function getStructuredChars<Char extends ZoteroChar>(
  chars: readonly Char[],
): (Char & StructuredChar)[];

export interface PageLabelDocument {
  readonly catalog: {
    readonly numPages: number;
    readonly pageLabels: readonly string[] | null;
  };
  readonly pdfManager: {
    ensureCatalog(field: "pageLabels"): Promise<readonly string[] | null>;
  };
  getPage(pageIndex: number): Promise<{ readonly view: Rect }>;
}

export type StructuredCharsProvider = (
  pageIndex: number,
) => Promise<readonly StructuredChar[]>;

export declare function getPageLabels(
  pdfDocument: PageLabelDocument,
  structuredCharsProvider: StructuredCharsProvider,
): Promise<string[]>;

export declare function getNormalizedUnits(
  text: string | null | undefined,
): string[];

export declare function alignTextUnits(
  domUnits: readonly string[],
  readerUnits: readonly string[],
): number[];

export declare function buildReaderUnitMap(chars: readonly StructuredChar[]): {
  readerUnits: string[];
  readerStartOffsets: number[];
  readerEndOffsets: number[];
};

export declare function selectionTextMatches(
  selectionText: string,
  rangeText: string,
): boolean;
