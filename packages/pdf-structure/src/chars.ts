import type * as Port from "@zotlit/zotero-pdf-structure/port";
import { getStructuredChars } from "@zotlit/zotero-pdf-structure/port";

export type Rect = Port.Rect;

export interface ZoteroChar extends Port.ZoteroChar {
  clipped: boolean;
  readonly renderingMode?: number | undefined;
}

type TextChar = Omit<ZoteroChar, "rect"> & { readonly rect: readonly number[] };

export type StructuredChar = ZoteroChar & Port.StructuredChar;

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
  const chars = getStructuredChars(zoteroChars);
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
      ({
        c,
        u,
        rect,
        fontSize,
        fontName,
        rotation,
        baseline,
        clipped,
        renderingMode,
      }) => {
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
          renderingMode,
        } satisfies ZoteroChar;
      },
    ),
  );
}

/** Some files have the prefix of two producers. */
const SUBSET_PREFIX = /^(?:[A-Z]{6}\+)+/;

/** What a producer adds after the name: an object number, the encoding, or the character block of an Arbortext "Adv" font. */
const PRODUCER_SUFFIX =
  /(?:\*\d+|-Identity-[HV]|(?:-|--)(?:GBK|GB|KSC|B5|SJIS)\w*-[\w-]+|(?<=^\w*Adv.*)\+[\da-f]{2})$/;

/** The names of the TeX fonts tell the style: CMBX is bold and CMTI is italic. */
const TEX_BOLD = /^(?:(?:CM|SF|EC)(?:BX|BI|SX)|CMB\d|CMSSBX|CMMIB|CMBSY)/i;
const BOLD =
  /bold|black(?!board)|heavy|demi(?!light)|-medi(?:ital)?$|[-.,]BI?$|-(?:Sm)?Bd/i;

export function fontWeight(name: string) {
  const plain = name.replace(SUBSET_PREFIX, "").replace(PRODUCER_SUFFIX, "");
  return { plain, bold: BOLD.test(plain) || TEX_BOLD.test(plain) };
}
