import type { AST } from "@eslint-community/regexpp";
import { RegExpParser, RegExpSyntaxError } from "@eslint-community/regexpp";
import { RE2JS } from "re2js";

import type { Program } from "./regexp-runtime.ts";
import {
  LinearRegExp,
  modesOf,
  LEGACY_SURROGATE_SHIFT,
} from "./regexp-runtime.ts";
import tables from "./regexp-unicode.json" with { type: "json" };

export type RegExpProblem =
  | ["duplicate-flag", string]
  | ["flags"]
  | ["unterminated-group"]
  | ["unterminated-class"]
  | ["unmatched-close"]
  | ["nothing-to-repeat"]
  | ["reversed-range"]
  | ["reversed-bounds"]
  | ["duplicate-name"]
  | ["invalid-name"]
  | ["unknown-reference"]
  | ["invalid-reference"]
  | ["invalid-property"]
  | ["invalid-escape"]
  | ["invalid-unicode-escape"]
  | ["syntax", number]
  | ["host"];

export function regexpProblem(literal: string): RegExpProblem {
  try {
    new RegExpParser({ ecmaVersion: 2025 }).parseLiteral(literal);
  } catch (error) {
    if (!(error instanceof RegExpSyntaxError)) return ["host"];
    const cause = error.message.slice(error.message.lastIndexOf(": ") + 2);
    if (cause.startsWith("Duplicated flag")) {
      const flags = literal.slice(error.index);
      const repeated = Array.from(flags).find(
        (flag, i) => flags.indexOf(flag) < i,
      );
      return repeated ? ["duplicate-flag", repeated] : ["flags"];
    }
    switch (cause) {
      case "Invalid regular expression flags":
        return ["flags"];
      case "Unterminated group":
        return ["unterminated-group"];
      case "Unterminated character class":
        return ["unterminated-class"];
      case "Unmatched ')'":
        return ["unmatched-close"];
      case "Nothing to repeat":
        return ["nothing-to-repeat"];
      case "Range out of order in character class":
        return ["reversed-range"];
      case "numbers out of order in {} quantifier":
        return ["reversed-bounds"];
      case "Duplicate capture group name":
        return ["duplicate-name"];
      case "Invalid capture group name":
        return ["invalid-name"];
      case "Invalid named capture referenced":
        return ["unknown-reference"];
      case "Invalid named reference":
        return ["invalid-reference"];
      case "Invalid property name":
        return ["invalid-property"];
      case "Invalid escape":
        return ["invalid-escape"];
      case "Invalid unicode escape":
        return ["invalid-unicode-escape"];
      default:
        return ["syntax", error.index];
    }
  }
  return ["host"];
}

type RegExpRule =
  | ["v-flag"]
  | ["parse"]
  | ["compile"]
  | ["property-limit"]
  | ["program-size", number]
  | ["surrogate", string]
  | ["line-ends", string]
  | ["repeat-limit", string]
  | ["empty-repeat", string]
  | ["skipped-capture", string, string]
  | ["word-boundary", string]
  | ["lookahead", string]
  | ["case-change", string]
  | ["backreference", string]
  | ["lookbehind-capture", string];
export interface UnsupportedRegExp {
  readonly unsupported: RegExpRule;
}
export function regexpRule({ unsupported }: UnsupportedRegExp): string {
  const [code, part, skipped] = unsupported;
  switch (code) {
    case "v-flag":
      return "it has the v flag";
    case "parse":
      return "the parser of the linear engine does not read it";
    case "compile":
      return "the linear engine does not take it";
    case "property-limit":
      return `its Unicode properties expand beyond the limit of ${PROPERTY_RANGE_LIMIT} ranges`;
    case "program-size":
      return `its program has ${part} instructions, above the limit of ${PROGRAM_LIMIT}`;
    case "surrogate":
      return `without the u flag, it names a surrogate code unit or a private-use character from U+E000 to U+E7FF (${JSON.stringify(part)})`;
    case "line-ends":
      return `with the m flag, it tells the line ends \\n, \\r, U+2028 and U+2029 apart (${JSON.stringify(part)})`;
    case "repeat-limit":
      return `it repeats a part more than 1,000 times (${JSON.stringify(part)})`;
    case "empty-repeat":
      return `it repeats a part that can match empty text (${JSON.stringify(part)})`;
    case "skipped-capture":
      return `a repetition can leave out its capture group ${JSON.stringify(skipped)} (${JSON.stringify(part)})`;
    case "word-boundary":
      return `it has ${JSON.stringify(part)} with the i and u flags`;
    case "lookahead":
      return `it holds a lookahead (${JSON.stringify(part)})`;
    case "case-change":
      return `with the i and u flags, it has ${JSON.stringify(part)} after a group that turns off the i flag`;
    case "backreference":
      return `it holds a backreference (${JSON.stringify(part)})`;
    case "lookbehind-capture":
      return `it holds a capture group inside a lookbehind (${JSON.stringify(part)})`;
  }
}

/**
 * The NFA visits each live instruction once per character. Copying the capture
 * slots for a live thread costs additional units, even at this instruction limit.
 */
export const PROGRAM_LIMIT = 200;

/** The largest count of a repetition that RE2 takes. */
const REPEAT_LIMIT = 1000;

/** Bound expansion before RE2 can count instructions. One property can contribute over 900 ranges. */
const PROPERTY_RANGE_LIMIT = 32_768;

const LAST_UNIT = 0xffff;
const LAST_CODE_POINT = 0x10ffff;
const NEWLINE = 0x0a;

/** A set of code points: sorted, disjoint, non-adjacent inclusive ranges, as [low, high, low, high, ...]. */
type CodeSet = readonly number[];

const LINE_ENDS: CodeSet = [0x0a, 0x0a, 0x0d, 0x0d, 0x2028, 0x2029];
const DIGITS: CodeSet = [0x30, 0x39];
const WORD: CodeSet = [0x30, 0x39, 0x41, 0x5a, 0x5f, 0x5f, 0x61, 0x7a];

function normalize(bounds: readonly number[]): CodeSet {
  const ranges: (readonly [number, number])[] = [];
  for (let k = 0; k < bounds.length; k += 2)
    ranges.push([bounds[k] ?? 0, bounds[k + 1] ?? 0]);
  ranges.sort((a, b) => a[0] - b[0]);
  const out: number[] = [];
  for (const [low, high] of ranges) {
    const last = out.length - 1;
    if (last > 0 && low <= (out[last] ?? 0) + 1)
      out[last] = Math.max(out[last] ?? 0, high);
    else out.push(low, high);
  }
  return out;
}

function complement(set: CodeSet, last: number): CodeSet {
  const out: number[] = [];
  let next = 0;
  for (let k = 0; k < set.length; k += 2) {
    const low = set[k] ?? 0;
    if (low > next) out.push(next, low - 1);
    next = (set[k + 1] ?? 0) + 1;
  }
  if (next <= last) out.push(next, last);
  return out;
}

function has(set: CodeSet, codePoint: number): boolean {
  let low = 0;
  let high = set.length / 2 - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (codePoint < (set[2 * middle] ?? 0)) high = middle - 1;
    else if (codePoint > (set[2 * middle + 1] ?? 0)) low = middle + 1;
    else return true;
  }
  return false;
}

function within(set: CodeSet, low: number, high: number): CodeSet {
  const out: number[] = [];
  for (let k = 0; k < set.length; k += 2) {
    const from = Math.max(set[k] ?? 0, low);
    const to = Math.min(set[k + 1] ?? 0, high);
    if (from <= to) out.push(from, to);
  }
  return out;
}

function without(set: CodeSet, low: number, high: number): CodeSet {
  return within(set, 0, low - 1).concat(within(set, high + 1, LAST_CODE_POINT));
}

const STEP_DIGITS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Decodes what `scripts/write-unicode.mjs` writes. Each list is its length, its first number, then the steps to the next. Each number is 5-bit digits, low first, one `STEP_DIGITS` character each, with 32 added to every digit but the last. */
function stepLists(text: string): CodeSet[] {
  const numbers: number[] = [];
  let number = 0;
  let shift = 0;
  for (const char of text) {
    const digit = STEP_DIGITS.indexOf(char);
    number += (digit & 31) * 2 ** shift;
    shift += 5;
    if (digit < 32) {
      numbers.push(number);
      number = 0;
      shift = 0;
    }
  }
  const lists: CodeSet[] = [];
  for (let at = 0; at < numbers.length;) {
    const length = numbers[at++]!;
    let bound = 0;
    lists.push(
      numbers.slice(at, (at += length)).map((step) => (bound += step)),
    );
  }
  return lists;
}

let propertySets: readonly CodeSet[] | undefined;
const propertyIndexes: Readonly<Record<string, number>> = tables.aliases;

function propertySet(name: string): CodeSet {
  propertySets ??= stepLists(tables.sets);
  return propertySets[propertyIndexes[name]!]!;
}

const foldClasses: {
  unicode?: readonly CodeSet[];
  legacy?: readonly CodeSet[];
} = {};

function closeOverCase(set: CodeSet, unicode: boolean): CodeSet {
  const added: number[] = [];
  const classes = unicode
    ? (foldClasses.unicode ??= stepLists(tables.unicodeFold))
    : (foldClasses.legacy ??= stepLists(tables.legacyFold));
  for (const members of classes)
    if (members.some((member) => has(set, member)))
      for (const member of members) added.push(member, member);
  return added.length === 0 ? set : normalize(set.concat(added));
}

interface Mode {
  readonly ignoreCase: boolean;
  readonly dotAll: boolean;
  readonly multiline: boolean;
}

interface Translation {
  readonly unicode: boolean;
  /** The text holds U+000D, U+2028 and U+2029 as U+000A, so that RE2's (?m) sees each line end. */
  readonly lineEnds: boolean;
  propertyRangesLeft: number;
  captures: number;
  readonly empty: Set<number>;
  readonly names: Map<string, number[]>;
  lookbehinds: number;
  insideLookbehind: boolean;
  /** A group that turns off the i flag came before: V8 then runs a later \\W with the i and u flags on another set. */
  caseTurnedOff: boolean;
  unsupported: RegExpRule | undefined;
}

function unsupported(translation: Translation, clause: RegExpRule): string {
  translation.unsupported ??= clause;
  return "";
}

function withModifiers(mode: Mode, modifiers: AST.Modifiers | null): Mode {
  if (modifiers === null) return mode;
  const pick = (flag: "ignoreCase" | "dotAll" | "multiline"): boolean =>
    modifiers.add[flag]
      ? true
      : modifiers.remove?.[flag] === true
        ? false
        : mode[flag];
  return {
    ignoreCase: pick("ignoreCase"),
    dotAll: pick("dotAll"),
    multiline: pick("multiline"),
  };
}

function usesLineEnds(
  node: AST.Alternative | AST.Element,
  mode: Mode,
): boolean {
  switch (node.type) {
    case "Alternative":
      return node.elements.some((element) => usesLineEnds(element, mode));
    case "Group":
    case "CapturingGroup": {
      const inner =
        node.type === "Group" ? withModifiers(mode, node.modifiers) : mode;
      return node.alternatives.some((alternative) =>
        usesLineEnds(alternative, inner),
      );
    }
    case "Quantifier":
      return usesLineEnds(node.element, mode);
    case "Assertion":
      switch (node.kind) {
        case "start":
        case "end":
          return mode.multiline;
        case "word":
          return false;
        default:
          return node.alternatives.some((alternative) =>
            usesLineEnds(alternative, mode),
          );
      }
    default:
      return false;
  }
}

function maxWidth(node: AST.Pattern | AST.Alternative | AST.Element): number {
  switch (node.type) {
    case "Pattern":
    case "Group":
    case "CapturingGroup":
      return node.alternatives.reduce(
        (n, alt) => Math.max(n, maxWidth(alt)),
        0,
      );
    case "Alternative":
      return node.elements.reduce((n, element) => n + maxWidth(element), 0);
    case "Quantifier":
      return node.max === Infinity
        ? Infinity
        : node.max * maxWidth(node.element);
    case "Assertion":
      return 0;
    default:
      return 2;
  }
}

function nullable(node: AST.Alternative | AST.Element): boolean {
  switch (node.type) {
    case "Alternative":
      return node.elements.every(nullable);
    case "Group":
    case "CapturingGroup":
      return node.alternatives.some(nullable);
    case "Quantifier":
      return node.min === 0 || nullable(node.element);
    case "Assertion":
    case "Backreference":
      return true;
    default:
      return false;
  }
}

function skippableCapture(
  node: AST.Element,
  required: boolean,
): AST.CapturingGroup | undefined {
  switch (node.type) {
    case "Group":
    case "CapturingGroup": {
      if (node.type === "CapturingGroup" && !required) return node;
      const inner = required && node.alternatives.length === 1;
      for (const alternative of node.alternatives)
        for (const element of alternative.elements) {
          const found = skippableCapture(element, inner);
          if (found !== undefined) return found;
        }
      return undefined;
    }
    case "Quantifier":
      return skippableCapture(node.element, required && node.min >= 1);
    default:
      return undefined;
  }
}

function hexEscape(codePoint: number): string {
  return `\\x{${codePoint.toString(16)}}`;
}

function re2Class(set: CodeSet): string {
  if (set.length === 0) return "[^\\x{0}-\\x{10ffff}]";
  if (set.length === 2 && set[0] === set[1]) return hexEscape(set[0] ?? 0);
  let out = "[";
  for (let k = 0; k < set.length; k += 2) {
    const low = set[k] ?? 0;
    const high = set[k + 1] ?? 0;
    out +=
      low === high ? hexEscape(low) : `${hexEscape(low)}-${hexEscape(high)}`;
  }
  return `${out}]`;
}

function sameOnSurrogates(set: CodeSet): boolean {
  const shifted = within(set, 0xd800, 0xdfff).map(
    (bound) => bound + LEGACY_SURROGATE_SHIFT,
  );
  const images = within(
    set,
    0xd800 + LEGACY_SURROGATE_SHIFT,
    0xdfff + LEGACY_SURROGATE_SHIFT,
  );
  return (
    shifted.length === images.length &&
    shifted.every((bound, k) => bound === images[k])
  );
}

function sameOnLineEnds(set: CodeSet): boolean {
  const inside = has(set, NEWLINE);
  return [0x0d, 0x2028, 0x2029].every(
    (codePoint) => has(set, codePoint) === inside,
  );
}

function atom(node: AST.Node, set: CodeSet, translation: Translation): string {
  let matched = set;
  if (!translation.unicode) {
    if (!sameOnSurrogates(matched))
      return unsupported(translation, ["surrogate", node.raw]);
    matched = without(matched, 0xd800, 0xdfff);
  }
  if (translation.lineEnds && !sameOnLineEnds(matched))
    return unsupported(translation, ["line-ends", node.raw]);
  return re2Class(matched);
}

function lastOf(translation: Translation): number {
  return translation.unicode ? LAST_CODE_POINT : LAST_UNIT;
}

function wordSet(mode: Mode, translation: Translation): CodeSet {
  return mode.ignoreCase && translation.unicode
    ? closeOverCase(WORD, true)
    : WORD;
}

function escapeSet(
  node: AST.CharacterSet,
  mode: Mode,
  translation: Translation,
): CodeSet {
  switch (node.kind) {
    case "any":
      return mode.dotAll
        ? [0, lastOf(translation)]
        : complement(LINE_ENDS, lastOf(translation));
    case "property": {
      const { key, value } = node;
      const name =
        key === "Script" || key === "sc"
          ? `sc=${value}`
          : key === "Script_Extensions" || key === "scx"
            ? `scx=${value}`
            : (value ?? key);
      const set = propertySet(name);
      translation.propertyRangesLeft -= set.length / 2 + (node.negate ? 1 : 0);
      if (translation.propertyRangesLeft < 0) {
        unsupported(translation, ["property-limit"]);
        return [];
      }
      return node.negate ? complement(set, LAST_CODE_POINT) : set;
    }
    default: {
      const base =
        node.kind === "digit"
          ? DIGITS
          : node.kind === "word"
            ? wordSet(mode, translation)
            : propertySet("\\s");
      return node.negate ? complement(base, lastOf(translation)) : base;
    }
  }
}

function caseClosed(
  set: CodeSet,
  mode: Mode,
  translation: Translation,
): CodeSet {
  return mode.ignoreCase ? closeOverCase(set, translation.unicode) : set;
}

function characterClass(
  node: AST.ClassRangesCharacterClass,
  mode: Mode,
  translation: Translation,
): CodeSet {
  const bounds: number[] = [];
  const escapes = new Set<string>();
  for (const element of node.elements) {
    if (element.type === "Character") bounds.push(element.value, element.value);
    else if (element.type === "CharacterClassRange")
      bounds.push(element.min.value, element.max.value);
    else if (!escapes.has(element.raw)) {
      escapes.add(element.raw);
      for (const bound of escapeSet(element, mode, translation))
        bounds.push(bound);
      if (translation.unsupported !== undefined) return [];
    }
  }
  const members = caseClosed(normalize(bounds), mode, translation);
  return node.negate ? complement(members, lastOf(translation)) : members;
}

function count(min: number, max: number): string {
  if (max === Number.POSITIVE_INFINITY)
    return min === 0 ? "*" : min === 1 ? "+" : `{${min},}`;
  if (min === 0 && max === 1) return "?";
  return min === max ? `{${min}}` : `{${min},${max}}`;
}

function quantifier(
  node: AST.Quantifier,
  mode: Mode,
  translation: Translation,
): string {
  const { min, max, greedy, element } = node;
  if (
    min > REPEAT_LIMIT ||
    (max !== Number.POSITIVE_INFINITY && max > REPEAT_LIMIT)
  )
    return unsupported(translation, ["repeat-limit", node.raw]);
  if (max > min && nullable(element))
    return unsupported(translation, ["empty-repeat", node.raw]);
  if (max > 1) {
    const skipped = skippableCapture(element, true);
    if (skipped !== undefined)
      return unsupported(translation, [
        "skipped-capture",
        node.raw,
        skipped.raw,
      ]);
  }
  return `(?:${translate(element, mode, translation)})${count(min, max)}${greedy ? "" : "?"}`;
}

function assertion(
  node: AST.Assertion,
  mode: Mode,
  translation: Translation,
): string {
  switch (node.kind) {
    case "start":
      return mode.multiline ? "(?m:^)" : "\\A";
    case "end":
      return mode.multiline ? "(?m:$)" : "\\z";
    case "word":
      if (mode.ignoreCase && translation.unicode)
        return unsupported(translation, ["word-boundary", node.raw]);
      return node.negate ? "\\B" : "\\b";
    case "lookahead":
      return unsupported(translation, ["lookahead", node.raw]);
    case "lookbehind": {
      const outside = translation.insideLookbehind;
      translation.insideLookbehind = true;
      translation.lookbehinds += 1;
      const inner = alternatives(node.alternatives, mode, translation);
      translation.insideLookbehind = outside;
      return `(?${node.negate ? "<!" : "<="}${inner})`;
    }
  }
}

function translate(
  node: AST.Element,
  mode: Mode,
  translation: Translation,
): string {
  switch (node.type) {
    case "Character":
      return atom(
        node,
        caseClosed([node.value, node.value], mode, translation),
        translation,
      );
    case "CharacterSet":
      if (
        node.kind === "word" &&
        node.negate &&
        mode.ignoreCase &&
        translation.unicode &&
        translation.caseTurnedOff
      )
        return unsupported(translation, ["case-change", node.raw]);
      return atom(
        node,
        caseClosed(escapeSet(node, mode, translation), mode, translation),
        translation,
      );
    case "CharacterClass":
      return node.unicodeSets
        ? unsupported(translation, ["v-flag"])
        : atom(node, characterClass(node, mode, translation), translation);
    case "ExpressionCharacterClass":
      return unsupported(translation, ["v-flag"]);
    case "Backreference":
      return unsupported(translation, ["backreference", node.raw]);
    case "Assertion":
      return assertion(node, mode, translation);
    case "Group":
      if (node.modifiers?.remove?.ignoreCase === true)
        translation.caseTurnedOff = true;
      return `(?:${alternatives(node.alternatives, withModifiers(mode, node.modifiers), translation)})`;
    case "CapturingGroup": {
      if (translation.insideLookbehind)
        return unsupported(translation, ["lookbehind-capture", node.raw]);
      translation.captures += 1;
      if (maxWidth(node) === 0) translation.empty.add(translation.captures);
      if (node.name !== null) {
        const indexes = translation.names.get(node.name) ?? [];
        indexes.push(translation.captures);
        translation.names.set(node.name, indexes);
      }
      return `(${alternatives(node.alternatives, mode, translation)})`;
    }
    case "Quantifier":
      return quantifier(node, mode, translation);
  }
}

function alternatives(
  nodes: readonly AST.Alternative[],
  mode: Mode,
  translation: Translation,
): string {
  let source = "";
  for (const alternative of nodes) {
    if (source !== "") source += "|";
    if (alternative.elements.length === 0) source += "(?:)";
    for (const element of alternative.elements) {
      source += translate(element, mode, translation);
      if (translation.unsupported !== undefined) return "";
    }
  }
  return source;
}

function compile(source: string, flags: string): Program | UnsupportedRegExp {
  if (flags.includes("v")) return { unsupported: ["v-flag"] };
  const unicode = flags.includes("u");
  let pattern: AST.Pattern;
  try {
    pattern = new RegExpParser({ ecmaVersion: 2025 }).parsePattern(
      source,
      0,
      source.length,
      {
        unicode,
        unicodeSets: false,
      },
    );
  } catch {
    return { unsupported: ["parse"] };
  }
  const mode: Mode = {
    ignoreCase: flags.includes("i"),
    dotAll: flags.includes("s"),
    multiline: flags.includes("m"),
  };
  const translation: Translation = {
    unicode,
    lineEnds: pattern.alternatives.some((alternative) =>
      usesLineEnds(alternative, mode),
    ),
    propertyRangesLeft: PROPERTY_RANGE_LIMIT,
    captures: 0,
    empty: new Set(),
    names: new Map(),
    lookbehinds: 0,
    insideLookbehind: false,
    caseTurnedOff: false,
    unsupported: undefined,
  };
  const translated = alternatives(pattern.alternatives, mode, translation);
  if (translation.unsupported !== undefined)
    return { unsupported: translation.unsupported };
  let engine: RE2JS;
  try {
    engine = RE2JS.compile(translated, RE2JS.LOOKBEHINDS);
  } catch {
    return { unsupported: ["compile"] };
  }
  const size = engine.programSize();
  if (size > PROGRAM_LIMIT)
    return {
      unsupported: ["program-size", size],
    };
  return {
    source,
    modes: modesOf(flags),
    engine,
    unicode,
    lineEnds: translation.lineEnds,
    lookbehind: translation.lookbehinds > 0,
    captures: translation.captures,
    empty: translation.empty,
    maxWidth: maxWidth(pattern),
    names: translation.names,
  };
}

/**
 * The RegExp that a regular expression literal of a query runs: one whose searches each take time
 * linear in the text and give the results of the host's RegExp, or the rule of the pattern that
 * the linear engine does not run. The pattern is valid for the host's RegExp. split and a global
 * replace search once for each match.
 */
export function linearRegExp(
  source: string,
  flags: string,
): LinearRegExp | UnsupportedRegExp {
  const program = compile(source, flags);
  return "unsupported" in program ? program : new LinearRegExp(program, flags);
}
