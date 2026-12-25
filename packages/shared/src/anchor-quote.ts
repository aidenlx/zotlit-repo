import type { PdfLocator, TextQuote } from "./anchor.ts";
import { matchKey, unitFrom } from "./text-norm.ts";

/** With it, none of 26,758 links to a word or a short text of 30 PDFs opens another copy. */
const CONTEXT_UNITS = 32;

/** `text` is the text of the page, or as much of it as the writer has. */
export function quoteAt(
  text: string,
  start: number,
  end: number,
): { readonly quote: TextQuote } & Required<Pick<PdfLocator, "at">> {
  const key = matchKey(text);
  const units = key.text.length;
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
    at: units === 0 ? 0 : first / units,
  };
}
