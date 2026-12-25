import { regex } from "@zotlit/config/regex";
import ranges from "@zotlit/search-tokenizer/unspaced.json" with { type: "json" };

/** The inside of a regex character class: the characters that the Search Tokenizer makes a token each by their script. Korean is here too, although it has spaces. */
export const UNSPACED: string = Object.entries(ranges)
  .map(([first, last]) => `\\u{${first}}-\\u{${last}}`)
  .join("");

const UNSPACED_CHARACTER = regex.as(`[${UNSPACED}]`, "u");

export const isUnspaced = (codePoint: number): boolean =>
  UNSPACED_CHARACTER.test(String.fromCodePoint(codePoint));

/** The inside of a regex character class. */
export const CHINESE_JAPANESE = "\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}ー";
/** Marks with white space inside the character. "〉" and "·" are not here, because a formula uses them too, and "，" is not, because a PDF text has it as ",". */
const WIDE_MARK = "[、。」』】》]";
const UNSPACED_LINE_END = regex.as(
  `[${CHINESE_JAPANESE}]\\p{M}*\n[${CHINESE_JAPANESE}\\p{P}]|\\p{P}\n[${CHINESE_JAPANESE}]|${WIDE_MARK}\n(?!\\p{sc=Hangul})`,
  "u",
);
/** A letter and its mark, each with two UTF-16 units. */
const LINE_END_UNITS = 4;

export const lineJoin = (before: string, after: string): "" | " " =>
  UNSPACED_LINE_END.test(
    `${before.slice(-LINE_END_UNITS)}\n${after.slice(0, LINE_END_UNITS)}`,
  )
    ? ""
    : " ";
