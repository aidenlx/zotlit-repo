import letters from "@zotlit/search-tokenizer/letters.json" with { type: "json" };

const ASCII = /^\p{ASCII}*$/u;
const MARKS = /[\u{300}-\u{36f}]/gu;
const NOT_ASCII = /\P{ASCII}/gu;
const MARK_RUN = /\p{M}{30}(?=\p{M})/gu;
const GRAPHEME_JOINER = "\u{34f}";
const LETTERS: Readonly<Record<string, string | undefined>> = letters;

declare const folded: unique symbol;
/** A text that `searchFold` gave: compare it only with another `FoldedText`. */
export type FoldedText = string & { readonly [folded]: true };

/**
 * The fold of the Search Tokenizer (`zot_fold`): compatibility decomposition (NFKD), no marks U+0300 to U+036F, lower case, the letters of `packages/search-tokenizer/src/letters.json`, then canonical composition (NFC). So `cafe` finds `Café`, `muller` finds `Müller`, `lodz` finds `Łódź` and `strasse` finds `Straße`. Fold the text and the typed query, then compare.
 */
export function searchFold(text: string): FoldedText {
  if (isAsciiText(text)) return text.toLowerCase() as FoldedText;
  return streamSafe(text)
    .normalize("NFKD")
    .replaceAll(MARKS, "")
    .toLowerCase()
    .replaceAll(NOT_ASCII, (letter) => LETTERS[letter] ?? letter)
    .normalize("NFC") as FoldedText;
}

/**
 * The text with U+034F COMBINING GRAPHEME JOINER after each 30 combining marks in a row, as the
 * Stream-Safe Text Format of Unicode Standard Annex 15 does. Normalization and collation take time quadratic
 * in a run of marks; with runs of at most 30 they take linear time. No written language has a run
 * of more than 30 marks.
 */
export function streamSafe(text: string): string {
  return text.length <= 30
    ? text
    : text.replaceAll(MARK_RUN, (run) => run + GRAPHEME_JOINER);
}

export function isAsciiText(text: string): boolean {
  return ASCII.test(text);
}

/** A part of a text, from `start` up to, not including, `end`, in UTF-16 code units of the text. */
export type TextRange = readonly [start: number, end: number];

const GRAPHEMES = new Intl.Segmenter("und", { granularity: "grapheme" });

/**
 * The parts of `text` where the folded `query` occurs in the folded `text`, in the offsets of `text`. A part covers each whole character that a folded letter of the match comes from, so a match of `s` in `Straße` marks `ß`.
 */
export function searchRanges(text: string, query: string): TextRange[] {
  const needle = searchFold(query);
  if (needle === "") return [];
  const folded = searchFold(text);
  const sources = sourceOfEachFoldedLetter(text);
  const ranges: [number, number][] = [];
  for (
    let at = folded.indexOf(needle);
    at !== -1;
    at = folded.indexOf(needle, at + needle.length)
  ) {
    const start = sources[at]?.[0] ?? 0;
    const end = sources[at + needle.length - 1]?.[1] ?? text.length;
    const last = ranges.at(-1);
    if (last !== undefined && start < last[1]) last[1] = Math.max(last[1], end);
    else ranges.push([start, end]);
  }
  return ranges;
}

function sourceOfEachFoldedLetter(text: string): TextRange[] {
  const sources: TextRange[] = [];
  const close = (part: TextRange) => {
    const letters = searchFold(text.slice(...part)).length;
    for (let at = 0; at < letters; at++) sources.push(part);
  };
  let start = 0;
  for (const { segment, index } of GRAPHEMES.segment(text)) {
    const joined = searchFold(text.slice(start, index + segment.length));
    if (joined !== searchFold(text.slice(start, index)) + searchFold(segment))
      continue;
    close([start, index]);
    start = index;
  }
  close([start, text.length]);
  return sources;
}
