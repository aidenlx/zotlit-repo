import type { StructuredChar, ZoteroChar } from "#chars.ts";

import type { FontFacts, LineFacts, TextQuality } from "@zotlit/db/pdf-record";

import { fontFacts } from "./fonts.ts";
import type { PdfChar, PdfTextItem } from "./source.ts";
import { mcidOf, rectOf, tenth } from "./source.ts";

import { linesOfChars, median } from "#printed-lines.ts";

export interface TaggedChar extends ZoteroChar, Omit<PdfChar, "rect"> {
  readonly mcid: number | null;
}

/** Each character with the marked-content ID that is the nearest around it. */
export function taggedChars(items: readonly PdfTextItem[]): TaggedChar[] {
  const chars: TaggedChar[] = [];
  const around: (number | null)[] = [];
  let mcid: number | null = null;
  for (const { type, id, chars: glyphs } of items) {
    if (type === undefined) {
      for (const glyph of glyphs ?? [])
        chars.push({ ...glyph, rect: rectOf(glyph.rect), mcid });
    } else if (type === "endMarkedContent") {
      mcid = around.pop() ?? null;
    } else {
      around.push(mcid);
      mcid = mcidOf(id) ?? mcid;
    }
  }
  return chars;
}

/** The value that most entries have. The first one wins a tie. */
function dominant<T>(values: readonly T[]): T {
  const counts = new Map<T, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  let most: readonly [T, number] = [values[0]!, 0];
  for (const entry of counts) if (entry[1] > most[1]) most = entry;
  return most[0];
}

/** The fonts of the lines of a document, each one time, in the order of their first line. */
export class FontList {
  readonly fonts: FontFacts[] = [];
  readonly #indexes = new Map<string, number>();

  indexOf(char: TaggedChar): number {
    const known = this.#indexes.get(char.fontName);
    if (known !== undefined) return known;
    const index = this.fonts.push(fontFacts(char.fontName, char)) - 1;
    this.#indexes.set(char.fontName, index);
    return index;
  }
}

/** The even modes fill the glyphs: 0, 2, 4 and 6. */
const paintedFill = ({ renderingMode, fillColor }: TaggedChar): number | null =>
  renderingMode % 2 === 0 ? fillColor : null;

export interface PageLines {
  readonly lines: readonly LineFacts[];
  /** The lines of each marked-content ID, in their order. */
  readonly linesOfMcid: ReadonlyMap<number, ReadonlySet<number>>;
}

export function pageLines(
  structured: readonly (StructuredChar & TaggedChar)[],
  fonts: FontList,
): PageLines {
  const linesOfMcid = new Map<number, Set<number>>();
  const lines = linesOfChars(structured).map(
    ({ printed, chars }, index): LineFacts => {
      for (const { mcid } of chars)
        if (mcid !== null)
          linesOfMcid.set(
            mcid,
            (linesOfMcid.get(mcid) ?? new Set()).add(index),
          );
      const fontName = dominant(chars.map((char) => char.fontName));
      return {
        text: printed.text,
        hyphenDropped: printed.hyphenDropped,
        endsParagraph: printed.endsParagraph,
        box: [
          tenth(Math.min(...chars.map(({ rect }) => rect[0]))),
          tenth(Math.min(...chars.map(({ rect }) => rect[1]))),
          tenth(Math.max(...chars.map(({ rect }) => rect[2]))),
          tenth(printed.y),
        ],
        font: fonts.indexOf(chars.find((char) => char.fontName === fontName)!),
        fontSize: tenth(printed.fontSize),
        rotation: chars[0]!.rotation,
        baseline: tenth(median(chars.map(({ baseline }) => baseline))),
        fill: dominant(chars.map(paintedFill)),
        mcid: dominant(chars.map(({ mcid }) => mcid)),
      };
    },
  );
  return { lines, linesOfMcid };
}

const NO_UNICODE = /[\u{fffd}\p{Co}\p{Cc}]/u;

const count = (values: readonly boolean[]): number =>
  values.filter(Boolean).length;

export const textQuality = (chars: readonly TaggedChar[]): TextQuality => ({
  chars: chars.length,
  invisible: count(
    chars.map(
      ({ renderingMode }) => renderingMode === 3 || renderingMode === 7,
    ),
  ),
  noUnicode: count(chars.map(({ c }) => NO_UNICODE.test(c))),
});
