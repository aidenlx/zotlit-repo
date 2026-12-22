/** A range of the text layer: the item and the offset of its start, then those of its end. */
export type TextRange = readonly [number, number, number, number];

const NOT_LETTER_OR_NUMBER = /[^\p{L}\p{N}]/gu;

const letters = (text: string) =>
  text.normalize("NFKD").toLowerCase().replaceAll(NOT_LETTER_OR_NUMBER, "");

interface Letters {
  readonly text: string;
  /** For each letter, the place of its character: item, start, end. */
  readonly places: readonly (readonly [number, number, number])[];
}

function lettersOf(items: readonly string[]): Letters {
  const places: [number, number, number][] = [];
  let text = "";
  for (const [item, content] of items.entries()) {
    let offset = 0;
    for (const char of content) {
      const found = letters(char);
      text += found;
      for (let at = 0; at < found.length; at++)
        places.push([item, offset, offset + char.length]);
      offset += char.length;
    }
  }
  return { text, places };
}

function commonEnd(text: string, end: number, before: string): number {
  let length = 0;
  while (
    length < before.length &&
    length < end &&
    text[end - 1 - length] === before[before.length - 1 - length]
  )
    length++;
  return length;
}

/**
 * Finds a quote in the text layer of a page. Only its letters and its numbers
 * count: a quote joins the words that a line end divides, and its spaces are
 * not those of the text layer. Of several occurrences, the one with the most
 * of `before` in front of it wins.
 */
export function findQuote(
  items: readonly string[],
  quote: string,
  before = "",
): TextRange | null {
  const wanted = letters(quote);
  if (wanted === "") return null;
  const page = lettersOf(items);
  const lead = letters(before);
  let best: { readonly at: number; readonly lead: number } | null = null;
  for (
    let at = page.text.indexOf(wanted);
    at !== -1;
    at = page.text.indexOf(wanted, at + 1)
  ) {
    const found = commonEnd(page.text, at, lead);
    if (best === null || found > best.lead) best = { at, lead: found };
  }
  if (best === null) return null;
  const [startItem, startOffset] = page.places[best.at]!;
  const [endItem, , endOffset] = page.places[best.at + wanted.length - 1]!;
  return [startItem, startOffset, endItem, endOffset];
}
