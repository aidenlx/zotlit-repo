import type { Rect } from "#chars.ts";

import type { DoiLinks } from "@zotlit/db/pdf-record";

import type { PdfAnnotation } from "./source.ts";
import { point, rectOf } from "./source.ts";

const PRINTABLE_CODE = /%[2-7][\da-f]/gi;

/** A `%` that is left is a code of no DOI character, such as a byte order mark. */
const DOI = /(?<![\d.])10\.\d{4,9}\/[^\s?#&%"]+/;

/** Publishers add the name of a view of the paper to the address. */
const VIEW = /\/(?:full|abstract|meta|e?pdf)$/;

const PUNCTUATION_AT_END = /[.,;:'\]}]$/;

const countOf = (text: string, char: string): number =>
  text.split(char).length - 1;

function withoutPunctuationAtEnd(doi: string): string {
  const isOver =
    PUNCTUATION_AT_END.test(doi) ||
    // A DOI can end with a bracket: 10.1016/s0140-6736(05)
    (doi.endsWith(")") && countOf(doi, ")") > countOf(doi, "("));
  return isOver ? withoutPunctuationAtEnd(doi.slice(0, -1)) : doi;
}

/** The DOI in a web address, such as one of doi.org or of a publisher. */
export function doiOf(url: string): string | null {
  const plain = url.replaceAll(PRINTABLE_CODE, (code) =>
    String.fromCodePoint(Number.parseInt(code.slice(1), 16)),
  );
  const found = DOI.exec(plain)?.[0].toLowerCase();
  return found === undefined
    ? null
    : withoutPunctuationAtEnd(found).replace(VIEW, "");
}

export function doiLinks(annotations: readonly PdfAnnotation[]): DoiLinks[] {
  const rectsOf = new Map<string, Rect[]>();
  for (const { subtype, rect, url } of annotations) {
    const doi = subtype === "Link" && url ? doiOf(url) : null;
    if (doi === null) continue;
    const [x1, y1, x2, y2] = rectOf(rect);
    const rects = rectsOf.get(doi) ?? [];
    rects.push([point(x1), point(y1), point(x2), point(y2)]);
    rectsOf.set(doi, rects);
  }
  return Array.from(rectsOf, ([doi, rects]) => ({ doi, rects }));
}
