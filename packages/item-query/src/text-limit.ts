import type { ErrorValue } from "./filter-error.ts";
import { errorValue } from "./filter-error.ts";

export const MAX_TEXT_LENGTH = 1_000_000;

export function textTooLong(callee: string, index: number): ErrorValue {
  return errorValue({
    code: "argument-out-of-range",
    callee,
    index,
    found: `a value that makes a text longer than ${MAX_TEXT_LENGTH} UTF-16 code units`,
  });
}

/** The matches of `pattern` in `text`, and the length of the text with each match replaced by `replacement`. */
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
  /** The width of each `$n`, `$nn` and `$<name>`: its text when it names no capture. */
  readonly captures: readonly number[];
}

const isDigit = (char: string | undefined) =>
  char !== undefined && char >= "0" && char <= "9";

function templateOf(replacement: string): Template {
  let literal = 0;
  let match = 0;
  let before = 0;
  let after = 0;
  const captures: number[] = [];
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
    else if (next === "<") {
      const end = replacement.indexOf(">", at);
      if (end !== -1) width = end - at + 1;
      captures.push(width);
    } else if (isDigit(next)) {
      if (isDigit(replacement[at + 2])) width = 3;
      captures.push(width);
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
  const { literal, match, before, after, captures } = templateOf(replacement);
  let length = text.length;
  regexp.lastIndex = 0;
  text.replace(regexp, (found: string, ...rest: unknown[]) => {
    const offsetAt = rest.findIndex((value) => typeof value === "number");
    const offset = rest[offsetAt] as number;
    const longest = Math.max(
      0,
      ...rest
        .slice(0, offsetAt)
        .map((capture) => (typeof capture === "string" ? capture.length : 0)),
    );
    length +=
      literal +
      match * found.length +
      before * offset +
      after * (text.length - offset - found.length) +
      captures.reduce((total, width) => total + Math.max(width, longest), 0) -
      found.length;
    return "";
  });
  regexp.lastIndex = 0;
  return length;
}
