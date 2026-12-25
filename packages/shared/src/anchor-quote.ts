import type { PdfLocator, TextQuote } from "./anchor.ts";
import { matchKey, unitFrom } from "./text-norm.ts";

/** On each side of the text, in units of `matchKey`. */
const CONTEXT_UNITS = 32;

/** `text` is the text of the page, or as much of it as the writer has. It can go on with the next page after `pageEnd`. */
export function quoteAt(
  text: string,
  [start, end]: readonly [start: number, end: number],
  pageEnd = text.length,
): { readonly quote: TextQuote } & Required<Pick<PdfLocator, "at">> {
  const key = matchKey(text);
  const units = key.text.length;
  const pageUnits = unitFrom(key, pageEnd);
  const first = unitFrom(key, start);
  const last = unitFrom(key, end);
  return {
    quote: {
      exact: text.slice(start, end),
      prefix: text.slice(
        key.sourceStart[Math.max(0, first - CONTEXT_UNITS)] ?? start,
        start,
      ),
      suffix: text.slice(
        end,
        key.sourceEnd[Math.min(units, last + CONTEXT_UNITS) - 1] ?? end,
      ),
    },
    at: pageUnits === 0 ? 0 : first / pageUnits,
  };
}
