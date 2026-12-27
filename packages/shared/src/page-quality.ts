import { dynamicRegExp } from "@zotlit/config/regex";

import type { PageQualityStatus } from "./anchor.ts";

/** On 30 PDFs, each page of the one with a font of no Unicode has 0.70% to 2.0% such characters, and each other page 0.35% or less, all of them signs of formulas. */
const BROKEN_SHARE = 0.005;

/** Null: the page could not be read. */
export function pageQuality(
  counts: { readonly chars: number; readonly noUnicode: number } | null,
): PageQualityStatus {
  if (counts === null) return "failed";
  if (counts.chars === 0) return "scanned-no-text";
  return counts.noUnicode / counts.chars >= BROKEN_SHARE
    ? "broken-cmap"
    : "read";
}

/** A font with a wrong Unicode map often gives the numbers of its glyphs as characters. In a CJK font most of these are from U+0530 to U+1CFF, the range of these scripts. */
const GLYPH_NUMBER = /[\u{530}-\u{1cff}]/u;

const SCRIPTS = [
  "Arabic",
  "Armenian",
  "Balinese",
  "Batak",
  "Bengali",
  "Buginese",
  "Buhid",
  "Canadian_Aboriginal",
  "Cherokee",
  "Devanagari",
  "Ethiopic",
  "Georgian",
  "Gujarati",
  "Gurmukhi",
  "Hanunoo",
  "Hebrew",
  "Kannada",
  "Khmer",
  "Lao",
  "Lepcha",
  "Limbu",
  "Malayalam",
  "Mandaic",
  "Mongolian",
  "Myanmar",
  "New_Tai_Lue",
  "Nko",
  "Ol_Chiki",
  "Oriya",
  "Samaritan",
  "Sinhala",
  "Sundanese",
  "Syriac",
  "Tagalog",
  "Tagbanwa",
  "Tai_Le",
  "Tai_Tham",
  "Tamil",
  "Telugu",
  "Thaana",
  "Thai",
  "Tibetan",
].map((script) => `\\p{Script=${script}}+`);

const ofScripts = (source: string, flags: string) =>
  dynamicRegExp("a list of script names", source, flags);
const RUN_OF_ONE_SCRIPT = ofScripts(SCRIPTS.join("|"), "gu");
const EACH_SCRIPT = SCRIPTS.map((script) => ofScripts(script, "u"));

const LETTERS = /[\p{L}\p{M}]+/gu;

/** A real word of another language is longer, also in a Chinese or Japanese sentence with no spaces. */
const LONGEST_STRAY = 2;

/** The letters of a word that changes from script to script, such as "อᖃለ". */
function garbledLetters(word: string): number {
  const strays = (word.match(RUN_OF_ONE_SCRIPT) ?? []).filter(
    ({ length }) => length <= LONGEST_STRAY,
  );
  const scripts = new Set(
    strays.map((run) => EACH_SCRIPT.findIndex((script) => script.test(run))),
  );
  return scripts.size < 2 ? 0 : strays.join("").length;
}

/** Of 3,053 pages of 361 PDFs, 39 have garbled text: 5 finds 26 of them and no other page, 8 finds 19, and 1 finds 28. Below 5, a sentence that compares letters of two scripts counts too. */
const ENOUGH_GARBLED_LETTERS = 5;

export function isGarbled(lines: readonly string[]): boolean {
  const count = lines
    .filter((line) => GLYPH_NUMBER.test(line))
    .flatMap((line) => line.match(LETTERS) ?? [])
    .reduce((sum, word) => sum + garbledLetters(word), 0);
  return count >= ENOUGH_GARBLED_LETTERS;
}
