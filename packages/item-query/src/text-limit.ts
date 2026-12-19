import { chargeEngineSteps } from "re2js";

import { searchFold } from "@zotlit/shared/search-fold";

import type { ErrorValue } from "./filter-error.ts";
import { errorValue } from "./filter-error.ts";
import { LinearRegExp } from "./regexp-runtime.ts";
import type { WorkMeter } from "./work-budget.ts";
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
  { pattern, replacement }: { pattern: string; replacement: string },
  work: WorkMeter | undefined,
): number {
  let matches = 0;
  if (pattern === "") matches = text.length + 1;
  else
    for (
      let at = text.indexOf(pattern);
      at !== -1;
      at = text.indexOf(pattern, at + pattern.length)
    ) {
      matches++;
      if (matches % 128 === 0) work?.charge(128 * WORK_UNITS.replacedText);
    }
  work?.charge(
    (pattern === "" ? matches : matches % 128) * WORK_UNITS.replacedText,
  );
  const checkSize = work?.valueLimits?.checkSize;
  checkSize?.(matches);
  return text.length + matches * (replacement.length - pattern.length);
}

export function linearPattern(regexp: RegExp): LinearRegExp {
  if (regexp instanceof LinearRegExp) return regexp;
  chargeEngineSteps(WORK_UNITS.call);
  throw new TypeError("Expected a linear regular expression.");
}

export function replaceRegExp(
  text: string,
  regexp: LinearRegExp,
  { template, limits }: { template: string; limits: WorkMeter["valueLimits"] },
): string | ErrorValue {
  regexp.lastIndex = 0;
  chargeEngineSteps(WORK_UNITS.call);
  return (
    regexp.replaceWithin(text, template, {
      limit: MAX_TEXT_LENGTH,
      checkSize: limits?.checkSize,
    }) ?? textTooLong("replace", 1)
  );
}
