import { getStructuredChars } from "#vendor/structure.js";

export type Rect = readonly [number, number, number, number];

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

export interface StructuredPage<Char extends ZoteroChar = ZoteroChar> {
  readonly pageIndex: number;
  readonly viewBox: Rect;
  readonly chars: readonly (StructuredChar & Char)[];
}

export function structureChars<Char extends ZoteroChar>(
  pageIndex: number,
  viewBox: Rect,
  zoteroChars: readonly Char[],
): StructuredPage<Char> {
  // The port puts its fields on the objects that it gets, so the other fields stay.
  const chars = getStructuredChars(zoteroChars) as (StructuredChar & Char)[];
  for (const char of chars) char.pageIndex = pageIndex;
  return { pageIndex, viewBox, chars };
}
