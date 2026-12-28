import { dynamicRegExp, regex } from "@zotlit/config/regex";
import chineseVariants from "@zotlit/search-tokenizer/chinese-variants.json" with { type: "json" };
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

/** Unit `i` of `text` comes from `source.slice(sourceStart[i], sourceEnd[i])`. */
export interface NormalizedText {
  readonly text: string;
  readonly sourceStart: Uint32Array;
  readonly sourceEnd: Uint32Array;
}

/** The inside of a regex character class: what a normalization can join to the character before it, such as U+3099 after "か", or a part of a Korean syllable. */
const JOINING =
  "\\p{M}\\u{1160}-\\u{11ff}\\u{3131}-\\u{318e}\\u{ff9e}-\\u{ffdc}\\u{16d63}-\\u{16d6a}";
const NORMALIZES_ALONE = regex.as(
  `[^${JOINING}]?[${JOINING}]+|[^\\p{ASCII}${JOINING}]`,
  "gsu",
);

export function normalizeRun(
  source: string,
  form: "NFC" | "NFKC",
): NormalizedText {
  const text = source.normalize(form);
  const sourceStart = new Uint32Array(text.length);
  const sourceEnd = new Uint32Array(text.length);
  let unit = 0;
  let at = 0;
  const copyTo = (end: number) => {
    for (; at < end; at++, unit++) {
      sourceStart[unit] = at;
      sourceEnd[unit] = at + 1;
    }
  };
  if (text !== source)
    for (const { 0: part, index } of source.matchAll(NORMALIZES_ALONE)) {
      const normalized = part.normalize(form);
      if (normalized === part) continue;
      copyTo(index);
      at += part.length;
      const end = unit + normalized.length;
      sourceStart.fill(index, unit, end);
      sourceEnd.fill(at, unit, end);
      unit = end;
    }
  copyTo(source.length);
  return { text, sourceStart, sourceEnd };
}

/** The flags of what a `MatchKey` leaves out before a unit. */
export const KEY_GAP = {
  space: 1,
  hyphen: 2,
  /** With `hyphen`: a line end follows it, so the same words in another layout can lack it. */
  lineEndHyphen: 4,
  /** With `hyphen`: it is U+2212. */
  minus: 8,
  spaceBeforeHyphen: 16,
} as const;

/** The NFKC form of a text with no white space and no hyphens: two layouts of the same words have the same `text`, and `gaps` tell "-10" from "10" and "3 5" from "35". */
export interface MatchKey extends NormalizedText {
  /** `gaps[i]` is before unit `i`. One more is after the last unit. */
  readonly gaps: Uint8Array;
}

const HYPHENS = "\\-\\u{ad}\\u{2010}\\u{2011}\\u{2212}";
const KEY_GAPS = regex.as(`[\\s${HYPHENS}]+`, "gu");
const LAST_HYPHEN = regex.as<
  string,
  {
    names: { before: string; space: string; hyphen: string; after: string };
  }
>(
  `^(?<before>\\s*).*?(?<space>\\s?)(?<hyphen>[${HYPHENS}])(?<after>\\s*)$`,
  "su",
);
const ENDS_WITH_LETTER = /[\p{L}\p{M}]$/u;
const STARTS_WITH_DIGIT = /^\p{Nd}/u;

/** For matching only. A line of `text` ends with "\n". */
export function matchKey(text: string): MatchKey {
  const normal = normalizeRun(text, "NFKC");
  const sourceStart = new Uint32Array(normal.text.length);
  const sourceEnd = new Uint32Array(normal.text.length);
  const gaps = new Uint8Array(normal.text.length + 1);
  const parts: string[] = [];
  let length = 0;
  let at = 0;
  const copyTo = (end: number) => {
    parts.push(normal.text.slice(at, end));
    sourceStart.set(normal.sourceStart.subarray(at, end), length);
    sourceEnd.set(normal.sourceEnd.subarray(at, end), length);
    length += end - at;
  };
  for (const { 0: gap, index } of normal.text.matchAll(KEY_GAPS)) {
    copyTo(index);
    at = index + gap.length;
    gaps[length] = gapFlags(gap, {
      afterLetter: ENDS_WITH_LETTER.test(
        normal.text.slice(Math.max(0, index - 2), index),
      ),
      beforeDigit: STARTS_WITH_DIGIT.test(normal.text.slice(at, at + 2)),
    });
  }
  copyTo(normal.text.length);
  return {
    text: parts.join(""),
    sourceStart: sourceStart.slice(0, length),
    sourceEnd: sourceEnd.slice(0, length),
    gaps: gaps.slice(0, length + 1),
  };
}

function gapFlags(
  gap: string,
  { afterLetter, beforeDigit }: { afterLetter: boolean; beforeDigit: boolean },
): number {
  const parts = LAST_HYPHEN.exec(gap)?.groups;
  if (!parts) return KEY_GAP.space;
  const { before, space, hyphen, after } = parts;
  const isMinus = hyphen === "\u{2212}";
  const joinsLines =
    !before &&
    !space &&
    after.startsWith("\n") &&
    !isMinus &&
    hyphen !== "\u{ad}";
  const canBeAbsent = joinsLines && (afterLetter || !beforeDigit);
  return (
    KEY_GAP.hyphen |
    (canBeAbsent ? KEY_GAP.lineEndHyphen : 0) |
    (isMinus ? KEY_GAP.minus : 0) |
    (before ? KEY_GAP.spaceBeforeHyphen : 0) |
    ((joinsLines ? after.slice(1) : after) ? KEY_GAP.space : 0)
  );
}

let toUsualForms: ((text: string) => string) | undefined;
function usualFormReplacer(): (text: string) => string {
  const usualForms = new Map(
    chineseVariants.flatMap(([usual, ...others]) =>
      others.map((other) => [other, usual!] as const),
    ),
  );
  const variant = dynamicRegExp(
    "each character of the variant table that is not the usual form of its group",
    `[${[...usualForms.keys()].join("")}]`,
    "gu",
  );
  return (text) =>
    text.replaceAll(variant, (character) => usualForms.get(character)!);
}

/** For matching only. One text for Traditional and Simplified Chinese. The length stays. */
export const foldChinese = (text: string): string =>
  (toUsualForms ??= usualFormReplacer())(text);

/** For matching only. One text for both cases, and for Traditional and Simplified Chinese. The length stays. */
export const foldVariants = (text: string): string =>
  foldChinese(text.replaceAll("İ", "i").toLowerCase().replaceAll("ς", "σ"));

/** For matching only: `foldVariants` of the text of `matchKey`, for a text whose places nobody asks for. */
export const foldedKey = (text: string): string =>
  foldVariants(text.normalize("NFKC").replaceAll(KEY_GAPS, ""));

/** The first unit of the key at or after a place in the source. */
export function unitFrom({ sourceStart }: MatchKey, source: number): number {
  let low = 0;
  let high = sourceStart.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sourceStart[middle]! < source) low = middle + 1;
    else high = middle;
  }
  return low;
}
