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
  clipped: boolean;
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

export interface StructuredPage<Char extends ZoteroChar = ZoteroChar> {
  readonly pageIndex: number;
  readonly viewBox: Rect;
  readonly chars: readonly (StructuredChar & Char)[];
}

const NO_UNICODE = /[\u{fffd}\p{Co}\p{Cc}]/u;

const PICTURE_FONT = /wingdings|webdings/iu;
/** The other glyphs of the font Symbol are mostly letters and signs of formulas. */
const SYMBOL_BULLET = "\u{f0b7}";

export const isLostText = ({
  c,
  fontName,
}: Pick<ZoteroChar, "c" | "fontName">): boolean =>
  NO_UNICODE.test(c) && c !== SYMBOL_BULLET && !PICTURE_FONT.test(fontName);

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

export function zoteroChars({
  items,
}: {
  readonly items: readonly object[];
}): ZoteroChar[] {
  return items.flatMap((item) =>
    ((item as { readonly chars?: readonly TextChar[] }).chars ?? []).map(
      ({ c, u, rect, fontSize, fontName, rotation, baseline, clipped }) => {
        const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = rect;
        return {
          c,
          u,
          rect: [x1, y1, x2, y2],
          fontSize,
          fontName,
          rotation,
          baseline,
          clipped,
        } satisfies ZoteroChar;
      },
    ),
  );
}
