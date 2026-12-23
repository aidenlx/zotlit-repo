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

type TextChar = Omit<ZoteroChar, "rect"> & { readonly rect: readonly number[] };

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

export interface StructuredPage {
  readonly pageIndex: number;
  readonly viewBox: Rect;
  readonly chars: readonly StructuredChar[];
}

export function structureChars(
  pageIndex: number,
  viewBox: Rect,
  zoteroChars: readonly ZoteroChar[],
): StructuredPage {
  const chars = getStructuredChars(zoteroChars);
  for (const char of chars) char.pageIndex = pageIndex;
  return { pageIndex, viewBox, chars };
}

/** The characters of a page's text content from the pdf.js fork, as new objects: `structureChars` writes on them. */
export function zoteroChars({
  items,
}: {
  readonly items: readonly object[];
}): ZoteroChar[] {
  return items.flatMap((item) =>
    ((item as { readonly chars?: readonly TextChar[] }).chars ?? []).map(
      ({ c, u, rect, fontSize, fontName, rotation, baseline }) => {
        const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = rect;
        return {
          c,
          u,
          rect: [x1, y1, x2, y2],
          fontSize,
          fontName,
          rotation,
          baseline,
        } satisfies ZoteroChar;
      },
    ),
  );
}
