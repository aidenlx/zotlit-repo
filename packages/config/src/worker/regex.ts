import { regex as arkRegex } from "arkregex";
import type { Flags, Regex, RegexContext } from "arkregex/internal/regex.ts";

declare const escaped: unique symbol;

/** Text that went through `RegExp.escape`, so a pattern that holds it matches the text itself. */
export type EscapedText = string & { readonly [escaped]: true };

declare global {
  interface RegExpConstructor {
    escape(text: string): EscapedText;
  }
}

type IsWide<T extends string> = string extends T
  ? true
  : `${number}` extends T
    ? true
    : `${bigint}` extends T
      ? true
      : false;

type HasWideHole<S extends string> = S extends `${infer Head}${infer Tail}`
  ? IsWide<Head> extends true
    ? true
    : HasWideHole<Tail>
  : IsWide<S>;

type WideHole =
  "Put a const fragment or RegExp.escape(text) in each hole of the pattern. Only a pattern that is dynamic on purpose (one that a user wrote, or constant data that must stay unescaped) goes through dynamicRegExp(reason, source, flags), with its reason.";

export type SafeSource<S extends string, F extends Flags> =
  HasWideHole<S> extends true ? WideHole : arkRegex.validate<S, F>;

export interface RegexBuilder {
  <const S extends string, F extends Flags = "">(
    src: SafeSource<S, F>,
    flags?: F,
  ): arkRegex.parse<S, F>;
  /** Types the groups of a pattern by hand, where inference reports "Type is excessively deep". */
  as: <
    Pattern extends string = string,
    Context extends RegexContext = RegexContext,
  >(
    src: string,
    flags?: Flags,
  ) => Regex<Pattern, Context>;
}

/**
 * arkregex's `regex`, which types the groups of a pattern and accepts only a const fragment or `RegExp.escape(text)` in each hole.
 * The assertion narrows the parameter type only: the value is arkregex's function, so the bundles hold no wrapper.
 */
export const regex: RegexBuilder = arkRegex as RegexBuilder;

/**
 * Builds a pattern that is dynamic on purpose, such as one that a user wrote; `reason` says why at the call.
 * Give `Pattern` and `Context` as for `regex.as` when code reads a group.
 */
export function dynamicRegExp<
  Pattern extends string = string,
  Context extends RegexContext = RegexContext,
>(reason: string, source: string, flags?: string): Regex<Pattern, Context>;
export function dynamicRegExp(
  reason: string,
  source: string,
  flags?: string,
): RegExp {
  return new RegExp(source, flags);
}
