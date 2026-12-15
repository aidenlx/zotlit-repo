import letters from "@zotlit/search-tokenizer/letters.json" with { type: "json" };

const ASCII = /^\p{ASCII}*$/u;
const MARKS = /[\u{300}-\u{36f}]/gu;
const NOT_ASCII = /\P{ASCII}/gu;
const LETTERS: Readonly<Record<string, string | undefined>> = letters;

declare const folded: unique symbol;
/** A text that `searchFold` gave: compare it only with another `FoldedText`. */
export type FoldedText = string & { readonly [folded]: true };

/**
 * The fold of the Search Tokenizer (`zot_fold`, `packages/search-tokenizer/src/unicode.rs`), which is the rule of Zotero's `normalizeForSearch` with ħ from Obsidian's search: compatibility decomposition (NFKD), no marks U+0300 to U+036F, lower case, the letters of `packages/search-tokenizer/src/letters.json`, then canonical composition (NFC). So `cafe` finds `Café`, `muller` finds `Müller`, `lodz` finds `Łódź` and `strasse` finds `Straße`. Fold the text and the typed query, then compare.
 */
export function searchFold(text: string): FoldedText {
  if (ASCII.test(text)) return text.toLowerCase() as FoldedText;
  return text
    .normalize("NFKD")
    .replaceAll(MARKS, "")
    .toLowerCase()
    .replaceAll(NOT_ASCII, (letter) => LETTERS[letter] ?? letter)
    .normalize("NFC") as FoldedText;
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
  const starts: number[] = [];
  const ends: number[] = [];
  let parts = "";
  for (const { segment, index } of GRAPHEMES.segment(text)) {
    const part = searchFold(segment);
    parts += part;
    for (let at = 0; at < part.length; at++) {
      starts.push(index);
      ends.push(index + segment.length);
    }
  }
  const whole = searchFold(text);
  const folded = whole.length === parts.length ? whole : parts;
  const ranges: [number, number][] = [];
  for (
    let at = folded.indexOf(needle);
    at !== -1;
    at = folded.indexOf(needle, at + needle.length)
  ) {
    const start = starts[at] ?? 0;
    const end = ends[at + needle.length - 1] ?? text.length;
    const last = ranges.at(-1);
    if (last !== undefined && start < last[1]) last[1] = Math.max(last[1], end);
    else ranges.push([start, end]);
  }
  return ranges;
}
