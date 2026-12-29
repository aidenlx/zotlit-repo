// SPDX-License-Identifier: AGPL-3.0-or-later

import { dynamicRegExp } from "@zotlit/config/regex";
import letters from "@zotlit/search-tokenizer/letters.json" with { type: "json" };

import { foldChinese } from "./text-norm.ts";

const ASCII = /^\p{ASCII}*$/u;
const MARKS_AND_JOINER = /[\u{300}-\u{36f}]/gu;
const MARK_RUN =
  /[\p{M}\u{ff9e}\u{ff9f}\u{16d67}]{30}(?=[\p{M}\u{ff9e}\u{ff9f}\u{16d67}])/gu;
const GRAPHEME_JOINER = "\u{34f}";
const LETTERS: Readonly<Record<string, string | undefined>> = letters;
const LETTER = dynamicRegExp(
  "each key of the letter table, which the Search Tokenizer reads too",
  `[${Object.keys(letters)
    .map((letter) => `\\u{${letter.codePointAt(0)?.toString(16)}}`)
    .join("")}]`,
  "gu",
);
const fold = (letter: string) => LETTERS[letter] ?? letter;
const ASCII_LETTERS = Object.entries(letters).filter(([letter]) =>
  isAsciiText(letter),
);

declare const folded: unique symbol;
/** A text that `searchFold` gave: compare it only with another `FoldedText`. */
export type FoldedText = string & { readonly [folded]: true };

/**
 * The fold of the Search Tokenizer (`zot_fold`): compatibility decomposition (NFKD), no marks U+0300 to U+036F, lower case, the letters of `packages/search-tokenizer/src/letters.json`, one form for the Chinese characters of each group of `chinese-variants.json` beside it, then canonical composition (NFC). So `cafe` finds `Café`, `muller` finds `Müller`, `lodz` finds `Łódź`, `strasse` finds `Straße`, `don't` finds `don’t` and `数据` finds `數據`. Fold the text and the typed query, then compare.
 * The fold takes linear time. A run of more than 30 marks that the fold keeps, such as Hebrew accents, keeps U+034F after each 30, and `zot_fold` gives no U+034F there.
 */
export function searchFold(text: string): FoldedText {
  if (isAsciiText(text)) {
    let lower = text.toLowerCase();
    for (const [letter, folded] of ASCII_LETTERS)
      if (lower.includes(letter)) lower = lower.split(letter).join(folded);
    return lower as FoldedText;
  }
  const unjoined = streamSafe(text)
    .normalize("NFKD")
    .replaceAll(MARKS_AND_JOINER, "")
    .toLowerCase()
    .replaceAll(LETTER, fold);
  return streamSafe(foldChinese(unjoined)).normalize("NFC") as FoldedText;
}

/**
 * The text with U+034F COMBINING GRAPHEME JOINER after each 30 code points in a row that a
 * normalization can join to the code point before them, as the Stream-Safe Text Format of Unicode
 * Standard Annex 15 does: the marks, U+FF9E and U+FF9F, which decompose to marks, and U+16D67,
 * which composes with the code point before it and with the one after it. Normalization and
 * collation take time quadratic in such a run; with runs of at most 30 they take linear time.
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
