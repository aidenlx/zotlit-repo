import { dynamicRegExp } from "@zotlit/config/regex";
import letters from "@zotlit/search-tokenizer/letters.json" with { type: "json" };

const ASCII = /^\p{ASCII}*$/u;
const MARKS = /[\u{300}-\u{36f}]/gu;
const LETTERS: Readonly<Record<string, string | undefined>> = letters;
const LETTER = dynamicRegExp(
  "each key of the letter table, which the Search Tokenizer reads too",
  `[${Object.keys(letters)
    .map((letter) => `\\u{${letter.codePointAt(0)?.toString(16)}}`)
    .join("")}]`,
  "gu",
);
const fold = (letter: string) => LETTERS[letter] ?? letter;

declare const folded: unique symbol;
/** A text that `searchFold` gave: compare it only with another `FoldedText`. */
export type FoldedText = string & { readonly [folded]: true };

/**
 * The fold of the Search Tokenizer (`zot_fold`): compatibility decomposition (NFKD), no marks U+0300 to U+036F, lower case, the letters of `packages/search-tokenizer/src/letters.json`, then canonical composition (NFC). So `cafe` finds `Café`, `muller` finds `Müller`, `lodz` finds `Łódź`, `strasse` finds `Straße` and `don't` finds `don’t`. Fold the text and the typed query, then compare.
 */
export function searchFold(text: string): FoldedText {
  if (ASCII.test(text))
    return text.toLowerCase().replaceAll(LETTER, fold) as FoldedText;
  return text
    .normalize("NFKD")
    .replaceAll(MARKS, "")
    .toLowerCase()
    .replaceAll(LETTER, fold)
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
