import { chargeEngineSteps } from "re2js";

import { searchFold } from "@zotlit/shared/search-fold";

import type { ErrorValue } from "./filter-error.ts";
import { errorValue } from "./filter-error.ts";
import { LinearRegExp } from "./regexp-runtime.ts";
import { WORK_UNITS } from "./work-budget.ts";

export const MAX_TEXT_LENGTH = 1_000_000;

/**
 * The longest text that a method searches for. With a longer text, one search in V8 can take
 * time that grows with the text times the searched text: 122 ms for 1,024 code units in a text of
 * 1,000,000, against 0.3 ms for 256.
 */
export const MAX_SEARCH_TEXT_LENGTH = 256;

export type SearchText = "plain" | "folded";

export function searchTextLength(text: string, search: SearchText): number {
  return (search === "folded" ? searchFold(text) : text).length;
}

export function searchTextTooLong(
  callee: string,
  index: number,
  search: SearchText,
): ErrorValue {
  return errorValue({
    code: "argument-out-of-range",
    callee,
    index,
    found: `a text longer than ${MAX_SEARCH_TEXT_LENGTH} UTF-16 code units${search === "folded" ? " after fold" : ""}`,
  });
}

export function textTooLong(callee: string, index: number): ErrorValue {
  return errorValue({
    code: "argument-out-of-range",
    callee,
    index,
    found: `a value that makes a text longer than ${MAX_TEXT_LENGTH} UTF-16 code units`,
  });
}

export function textReplacement(
  text: string,
  pattern: string,
  replacement: string,
): { readonly matches: number; readonly length: number } {
  let matches = 0;
  if (pattern === "") matches = text.length + 1;
  else
    for (
      let at = text.indexOf(pattern);
      at !== -1;
      at = text.indexOf(pattern, at + pattern.length)
    )
      matches++;
  return {
    matches,
    length: text.length + matches * (replacement.length - pattern.length),
  };
}

interface Template {
  readonly literal: number;
  readonly match: number;
  readonly before: number;
  readonly after: number;
  readonly captures: number;
}

const isDigit = (char: string | undefined) =>
  char !== undefined && char >= "0" && char <= "9";

function templateOf(replacement: string, regexp: LinearRegExp): Template {
  let named = regexp.hasNamedCaptures;
  let literal = 0;
  let match = 0;
  let before = 0;
  let after = 0;
  let captures = 0;
  for (let at = 0; at < replacement.length; at++) {
    const next = replacement[at + 1];
    if (replacement[at] !== "$" || next === undefined) {
      literal++;
      continue;
    }
    let width = 2;
    if (next === "$") literal++;
    else if (next === "&") match++;
    else if (next === "`") before++;
    else if (next === "'") after++;
    else if (next === "<" && named) {
      const end = replacement.indexOf(">", at + 2);
      if (end === -1) {
        named = false;
        literal += 2;
      } else {
        width = end - at + 1;
        captures++;
      }
    } else if (isDigit(next)) {
      let group = Number(next);
      if (isDigit(replacement[at + 2])) {
        const pair = group * 10 + Number(replacement[at + 2]);
        if (pair <= regexp.captureCount) {
          group = pair;
          width = 3;
        }
      }
      if (group > 0 && group <= regexp.captureCount) captures++;
      else literal += width;
    } else {
      literal++;
      width = 1;
    }
    at += width - 1;
  }
  return { literal, match, before, after, captures };
}

export function replacedRegExpLengthBound(
  text: string,
  regexp: RegExp,
  replacement: string,
): number {
  if (!(regexp instanceof LinearRegExp)) {
    chargeEngineSteps(WORK_UNITS.call);
    throw new TypeError("Expected a linear regular expression.");
  }
  const { literal, match, before, after, captures } = templateOf(
    replacement,
    regexp,
  );
  let length = text.length;
  regexp.lastIndex = 0;
  // LinearRegExp charges each capture and each copied part of the text.
  chargeEngineSteps(WORK_UNITS.call);
  text.replace(regexp, (found: string, ...rest: unknown[]) => {
    const offset = rest[regexp.captureCount] as number;
    let longest = 0;
    for (let index = 0; index < regexp.captureCount; index++) {
      const value = rest[index];
      if (typeof value === "string") longest = Math.max(longest, value.length);
    }
    length +=
      literal +
      match * found.length +
      before * offset +
      after * (text.length - offset - found.length) +
      captures * longest -
      found.length;
    return "";
  });
  regexp.lastIndex = 0;
  return length;
}
