import type { AST } from "@eslint-community/regexpp";
import { RegExpParser } from "@eslint-community/regexpp";
import { chargeEngineSteps, meterEngineSteps, RE2JS } from "re2js";

import { dynamicRegExp } from "@zotlit/config/regex";

import type { WorkMeter } from "./work-budget.ts";
import { WORK_UNITS } from "./work-budget.ts";

/** Why the linear engine does not run a pattern, as a clause: "it holds a backreference (\\1)". */
export interface UnsupportedRegExp {
  readonly unsupported: string;
}

/**
 * The most instructions that the re2js program of one pattern may hold. The NFA of re2js steps
 * each live instruction once for each character, so a call costs at most about this many steps
 * per character of its text.
 */
export const PROGRAM_LIMIT = 200;

/** The largest count of a repetition that RE2 takes. */
const REPEAT_LIMIT = 1000;

const LAST_UNIT = 0xffff;
const LAST_CODE_POINT = 0x10ffff;
/** No code point above this one has a case mapping (a test checks it for each code point). */
const LAST_CASED = 0x1ffff;
/** Without the u flag, the text holds each surrogate code unit as this much higher, in U+E000 to U+E7FF. */
const SURROGATE_SHIFT = 0x800;
const NEWLINE = 0x0a;
const RE2_UNANCHORED = 0;
/**
 * Up to 262,144 / PROGRAM_LIMIT = 1,310 characters, re2js finds the captures with its backtracker,
 * which is fast. On a longer text it steps its NFA, so a search there first asks the DFA whether a
 * match exists.
 */
const SHORT_TEXT = 1000;
/**
 * The work units of each search, for the steps of this class around the engine and of replace and
 * split between two searches: replace(/a/g) on a text of a's took 1.1 µs for each
 * search in Node. Each step of the re2js engines is one unit (the patch of ZotLit counts them): a
 * step of the DFA, the backtracker, the NFA or the one-pass engine took 8 to 14 ns in Node.
 */
const SEARCH_WORK = 100;

/** A set of code points: sorted, disjoint, non-adjacent inclusive ranges, as [low, high, low, high, ...]. */
type CodeSet = readonly number[];

const LINE_ENDS: CodeSet = [0x0a, 0x0a, 0x0d, 0x0d, 0x2028, 0x2029];
const DIGITS: CodeSet = [0x30, 0x39];
const WORD: CodeSet = [0x30, 0x39, 0x41, 0x5a, 0x5f, 0x5f, 0x61, 0x7a];

const SURROGATE_UNIT = /[\uD800-\uDFFF]/g;
const OTHER_LINE_END = /[\r\u2028\u2029]/g;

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
  return normalize([
    ...within(set, 0, low - 1),
    ...within(set, high + 1, LAST_CODE_POINT),
  ]);
}

function hostEscape(codePoint: number, unicode: boolean): string {
  const hex = codePoint.toString(16);
  return unicode ? `\\u{${hex}}` : `\\u${hex.padStart(4, "0")}`;
}

const foldTables = new Map<boolean, readonly (readonly number[])[]>();

function foldClasses(unicode: boolean): readonly (readonly number[])[] {
  const known = foldTables.get(unicode);
  if (known !== undefined) return known;
  const candidates: number[] = [];
  for (
    let codePoint = 0;
    codePoint <= (unicode ? LAST_CASED : LAST_UNIT);
    codePoint++
  ) {
    const text = String.fromCodePoint(codePoint);
    if (text.toLowerCase() !== text || text.toUpperCase() !== text)
      candidates.push(codePoint);
  }
  const haystack = String.fromCodePoint(...candidates);
  const seen = new Set<number>();
  const classes: number[][] = [];
  for (const codePoint of candidates) {
    if (seen.has(codePoint)) continue;
    const one = dynamicRegExp(
      "one character, to read its case folding class from the host's RegExp",
      `[${hostEscape(codePoint, unicode)}]`,
      unicode ? "giu" : "gi",
    );
    const members = Array.from(
      haystack.matchAll(one),
      ([match]) => match.codePointAt(0) ?? 0,
    );
    for (const member of members) seen.add(member);
    if (members.length > 1) classes.push(members);
  }
  foldTables.set(unicode, classes);
  return classes;
}

function closeOverCase(set: CodeSet, unicode: boolean): CodeSet {
  const added: number[] = [];
  for (const members of foldClasses(unicode))
    if (members.some((member) => has(set, member)))
      for (const member of members) added.push(member, member);
  return added.length === 0 ? set : normalize([...set, ...added]);
}

function codePointText(low: number, high: number): string {
  const parts: string[] = [];
  for (let from = low; from <= high; from += 4096) {
    const points: number[] = [];
    for (
      let codePoint = from;
      codePoint <= Math.min(high, from + 4095);
      codePoint++
    )
      points.push(codePoint);
    parts.push(String.fromCodePoint(...points));
  }
  return parts.join("");
}

/** Blocks whose code points stand alone in a string: no high surrogate is followed by a low one. */
const UNICODE_BLOCKS: readonly (readonly [number, number])[] = [
  [0, 0xd7ff],
  [0xd800, 0xdbff],
  [0xdc00, 0xdfff],
  [0xe000, 0xffff],
  ...Array.from({ length: 16 }, (_, plane): readonly [number, number] => [
    (plane + 1) * 0x10000,
    (plane + 1) * 0x10000 + 0xffff,
  ]),
];

const scannedSets = new Map<string, CodeSet>();

function scanSet(escape: string, unicode: boolean): CodeSet {
  const key = `${unicode ? "u" : ""}${escape}`;
  const known = scannedSets.get(key);
  if (known !== undefined) return known;
  const reason =
    "a character class escape of a pattern, to read its set from the host's RegExp";
  const next = dynamicRegExp(reason, escape, unicode ? "gu" : "g");
  const run = dynamicRegExp(reason, `(?:${escape})+`, unicode ? "yu" : "y");
  const bounds: number[] = [];
  for (const [low, high] of unicode
    ? UNICODE_BLOCKS
    : [[0, LAST_UNIT] as const]) {
    const text = codePointText(low, high);
    const width = low > LAST_UNIT ? 2 : 1;
    next.lastIndex = 0;
    for (let found = next.exec(text); found !== null; found = next.exec(text)) {
      run.lastIndex = found.index;
      run.exec(text);
      bounds.push(low + found.index / width, low + run.lastIndex / width - 1);
      next.lastIndex = run.lastIndex;
    }
  }
  const set = normalize(bounds);
  scannedSets.set(key, set);
  return set;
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
  captures: number;
  readonly names: Map<string, number[]>;
  lookbehinds: number;
  insideLookbehind: boolean;
  /** A group that turns off the i flag came before: V8 then runs a later \\W with the i and u flags on another set. */
  caseTurnedOff: boolean;
  unsupported: string | undefined;
}

function unsupported(translation: Translation, clause: string): string {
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
    (bound) => bound + SURROGATE_SHIFT,
  );
  const images = within(
    set,
    0xd800 + SURROGATE_SHIFT,
    0xdfff + SURROGATE_SHIFT,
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
      return unsupported(
        translation,
        `without the u flag, it names a surrogate code unit or a private-use character from U+E000 to U+E7FF (${node.raw})`,
      );
    matched = without(matched, 0xd800, 0xdfff);
  }
  if (translation.lineEnds && !sameOnLineEnds(matched))
    return unsupported(
      translation,
      `with the m flag, it tells the line ends \\n, \\r, U+2028 and U+2029 apart (${node.raw})`,
    );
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
    case "property":
      return scanSet(node.raw, true);
    default: {
      const base =
        node.kind === "digit"
          ? DIGITS
          : node.kind === "word"
            ? wordSet(mode, translation)
            : scanSet("\\s", translation.unicode);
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
  for (const element of node.elements) {
    if (element.type === "Character") bounds.push(element.value, element.value);
    else if (element.type === "CharacterClassRange")
      bounds.push(element.min.value, element.max.value);
    else bounds.push(...escapeSet(element, mode, translation));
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
    return unsupported(
      translation,
      `it repeats a part more than 1,000 times (${node.raw})`,
    );
  if (max > min && nullable(element))
    return unsupported(
      translation,
      `it repeats a part that can match empty text (${node.raw})`,
    );
  if (max > 1) {
    const skipped = skippableCapture(element, true);
    if (skipped !== undefined)
      return unsupported(
        translation,
        `a repetition can leave out its capture group ${skipped.raw} (${node.raw})`,
      );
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
        return unsupported(
          translation,
          `it has ${node.raw} with the i and u flags`,
        );
      return node.negate ? "\\B" : "\\b";
    case "lookahead":
      return unsupported(translation, `it holds a lookahead (${node.raw})`);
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
        return unsupported(
          translation,
          `with the i and u flags, it has ${node.raw} after a group that turns off the i flag`,
        );
      return atom(
        node,
        caseClosed(escapeSet(node, mode, translation), mode, translation),
        translation,
      );
    case "CharacterClass":
      return node.unicodeSets
        ? unsupported(translation, "it has the v flag")
        : atom(node, characterClass(node, mode, translation), translation);
    case "ExpressionCharacterClass":
      return unsupported(translation, "it has the v flag");
    case "Backreference":
      return unsupported(translation, `it holds a backreference (${node.raw})`);
    case "Assertion":
      return assertion(node, mode, translation);
    case "Group":
      if (node.modifiers?.remove?.ignoreCase === true)
        translation.caseTurnedOff = true;
      return `(?:${alternatives(node.alternatives, withModifiers(mode, node.modifiers), translation)})`;
    case "CapturingGroup": {
      if (translation.insideLookbehind)
        return unsupported(
          translation,
          `it holds a capture group inside a lookbehind (${node.raw})`,
        );
      translation.captures += 1;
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
  return nodes
    .map((alternative) =>
      alternative.elements.length === 0
        ? "(?:)"
        : alternative.elements
            .map((element) => translate(element, mode, translation))
            .join(""),
    )
    .join("|");
}

interface Program {
  readonly source: string;
  readonly modes: string;
  readonly engine: RE2JS;
  readonly unicode: boolean;
  readonly lineEnds: boolean;
  readonly lookbehind: boolean;
  readonly captures: number;
  readonly names: ReadonlyMap<string, readonly number[]>;
}

function modesOf(flags: string): string {
  return flags
    .split("")
    .filter((flag) => "imsuv".includes(flag))
    .sort()
    .join("");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function compile(source: string, flags: string): Program | UnsupportedRegExp {
  if (flags.includes("v")) return { unsupported: "it has the v flag" };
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
  } catch (error) {
    return {
      unsupported: `the parser of the linear engine does not read it (${messageOf(error)})`,
    };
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
    captures: 0,
    names: new Map(),
    lookbehinds: 0,
    insideLookbehind: false,
    caseTurnedOff: false,
    unsupported: undefined,
  };
  const re2Source = alternatives(pattern.alternatives, mode, translation);
  if (translation.unsupported !== undefined)
    return { unsupported: translation.unsupported };
  let engine: RE2JS;
  try {
    engine = RE2JS.compile(re2Source, RE2JS.LOOKBEHINDS);
  } catch (error) {
    return {
      unsupported: `the linear engine does not take it (${messageOf(error)})`,
    };
  }
  const size = engine.programSize();
  if (size > PROGRAM_LIMIT)
    return {
      unsupported: `its program has ${size} instructions, above the limit of ${PROGRAM_LIMIT}`,
    };
  return {
    source,
    modes: modesOf(flags),
    engine,
    unicode,
    lineEnds: translation.lineEnds,
    lookbehind: translation.lookbehinds > 0,
    captures: translation.captures,
    names: translation.names,
  };
}

/** Each code unit stays at its own index. */
function engineText(input: string, program: Program): string {
  let text = input;
  if (!program.unicode)
    text = text.replaceAll(SURROGATE_UNIT, (unit) =>
      String.fromCharCode(unit.charCodeAt(0) + SURROGATE_SHIFT),
    );
  if (program.lineEnds) text = text.replaceAll(OTHER_LINE_END, "\n");
  return text;
}

interface Found {
  readonly start: number;
  /** The start and end of the match, then of each capture group (-1 when it does not take part). */
  readonly bounds: readonly number[];
}

interface View {
  newestInput: string;
  readonly text: string;
  /** Only for a program with a lookbehind: the matcher keeps the lookbehind state from one search to the next. */
  readonly matcher: ReturnType<RE2JS["matcher"]> | undefined;
  last: Search | undefined;
}

interface Search {
  readonly from: number;
  readonly found: Found | null;
}

let heldTextCompares = 0;

export function textCompares(): number {
  return heldTextCompares;
}

/** re2js's DFA takes no captures and so runs faster than its NFA. RE2.matchWithGroup is an internal of re2js 2.10.0 (a test pins it). */
function exists(program: Program, text: string, from: number): boolean {
  const found: unknown = program.engine
    .re2()
    .matchWithGroup(text, from, text.length, RE2_UNANCHORED, 0)[0];
  return found === true;
}

function search(program: Program, view: View, from: number): Found | null {
  const { text, matcher } = view;
  if (matcher !== undefined) {
    if (!matcher.find(from)) return null;
    const bounds: number[] = [];
    for (let group = 0; group <= program.captures; group++)
      bounds.push(matcher.start(group), matcher.end(group));
    return { start: bounds[0] ?? 0, bounds };
  }
  if (text.length > SHORT_TEXT && !exists(program, text, from)) return null;
  const result: unknown[] = program.engine
    .re2()
    .matchWithGroup(
      text,
      from,
      text.length,
      RE2_UNANCHORED,
      program.captures + 1,
    );
  const [found, bounds] = result;
  if (found !== true || !Array.isArray(bounds)) return null;
  const groups = bounds as number[];
  return { start: groups[0] ?? 0, bounds: groups };
}

function toLength(value: unknown): number {
  const number = Number(value);
  if (!(number > 0)) return 0;
  return Math.min(Math.floor(number), Number.MAX_SAFE_INTEGER);
}

function advance(input: string, index: number, unicode: boolean): number {
  if (!unicode || index + 1 >= input.length) return index + 1;
  return splitsPair(input, index + 1) ? index + 2 : index + 1;
}

function splitsPair(input: string, index: number): boolean {
  const unit = input.charCodeAt(index);
  const before = input.charCodeAt(index - 1);
  return (
    unit >= 0xdc00 && unit <= 0xdfff && before >= 0xd800 && before <= 0xdbff
  );
}

function groupsOf<T>(
  names: Program["names"],
  value: (group: number) => T | undefined,
): Record<string, T | undefined> {
  const groups = Object.create(null) as Record<string, T | undefined>;
  for (const [name, indexes] of names)
    groups[name] = indexes.map(value).find((member) => member !== undefined);
  return groups;
}

function capturesOf(
  input: string,
  bounds: readonly number[],
): (string | undefined)[] {
  const captures: (string | undefined)[] = [];
  for (let k = 0; k < bounds.length; k += 2) {
    const start = bounds[k] ?? -1;
    captures.push(start < 0 ? undefined : input.slice(start, bounds[k + 1]));
  }
  return captures;
}

function capture(
  input: string,
  bounds: readonly number[],
  group: number,
): string {
  const start = bounds[2 * group] ?? -1;
  return start < 0 ? "" : input.slice(start, bounds[2 * group + 1]);
}

function isDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

interface Matched {
  readonly input: string;
  readonly bounds: readonly number[];
  readonly names: Program["names"];
}

/** GetSubstitution of the spec. */
function substitution(
  template: string,
  { input, bounds, names }: Matched,
): string {
  const start = bounds[0] ?? 0;
  const end = bounds[1] ?? start;
  const groups = bounds.length / 2 - 1;
  chargeEngineSteps(WORK_UNITS.templateUnit * template.length);
  let out = "";
  let at = 0;
  let named = names.size > 0;
  while (at < template.length) {
    const dollar = template.indexOf("$", at);
    if (dollar < 0 || dollar === template.length - 1) {
      out += template.slice(at);
      break;
    }
    out += template.slice(at, dollar);
    const next = template.charCodeAt(dollar + 1);
    at = dollar + 2;
    if (next === 0x24) out += "$";
    else if (next === 0x26) out += input.slice(start, end);
    else if (next === 0x60) out += input.slice(0, start);
    else if (next === 0x27) out += input.slice(Math.min(end, input.length));
    else if (isDigit(next)) {
      let group = next - 0x30;
      const second = template.charCodeAt(dollar + 2);
      if (isDigit(second) && group * 10 + second - 0x30 <= groups) {
        group = group * 10 + second - 0x30;
        at += 1;
      }
      out +=
        group >= 1 && group <= groups
          ? capture(input, bounds, group)
          : template.slice(dollar, at);
    } else if (next === 0x3c) {
      const close = named ? template.indexOf(">", at) : -1;
      if (close < 0) {
        named = false;
        out += "$<";
      } else {
        const name = template.slice(at, close);
        const indexes = names.get(name) ?? [];
        if (indexes.length > 1) chargeEngineSteps(indexes.length);
        const group = indexes.find((index) => (bounds[2 * index] ?? -1) >= 0);
        out += group === undefined ? "" : capture(input, bounds, group);
        at = close + 1;
      }
    } else {
      out += "$";
      at = dollar + 1;
    }
  }
  return out;
}

/** The host's match and matchAll call exec as the spec says; test, replace and split take the spec's steps here. */
export class LinearRegExp extends RegExp {
  readonly #program: Program;
  #view: View | undefined;

  #search<T>(run: () => T): T {
    const result = run();
    chargeEngineSteps(SEARCH_WORK);
    return result;
  }

  /** The species constructor of matchAll passes a LinearRegExp with its flags. */
  constructor(pattern: LinearRegExp | Program, flags: string) {
    super(LinearRegExp.#programOf(pattern).source, flags);
    this.#program = LinearRegExp.#programOf(pattern);
    if (modesOf(flags) !== this.#program.modes)
      throw new TypeError(
        `A linear pattern cannot change its flags ${this.#program.modes} to ${flags}`,
      );
  }

  static #programOf(pattern: LinearRegExp | Program): Program {
    return pattern instanceof LinearRegExp ? pattern.#program : pattern;
  }

  get captureCount() {
    return this.#program.captures;
  }

  get hasNamedCaptures() {
    return this.#program.names.size > 0;
  }

  override test(string: string): boolean {
    if (this.global || this.sticky || this.#program.lookbehind)
      return super.test(string);
    const view = this.#viewOf(String(string));
    if (view.last?.from === 0) return view.last.found !== null;
    return this.#search(() => exists(this.#program, view.text, 0));
  }

  override exec(string: string): RegExpExecArray | null {
    const view = this.#viewOf(String(string));
    const found = this.#next(view);
    return found === null ? null : this.#result(view.newestInput, found);
  }

  /**
   * The steps of RegExp.prototype[Symbol.replace], which read each match from re2js and make no
   * exec array: on a short text, the host's steps through exec cost more than the search.
   */
  override [Symbol.replace](
    string: string,
    replaceValue: string | ((substring: string, ...args: unknown[]) => string),
  ): string {
    const view = this.#viewOf(String(string));
    const { newestInput: input } = view;
    const replacer =
      typeof replaceValue === "function" ? replaceValue : undefined;
    const template = replacer === undefined ? String(replaceValue) : "";
    const substitute = template.includes("$");
    const matches: Found[] = [];
    if (this.global) this.lastIndex = 0;
    for (;;) {
      const found = this.#next(view);
      if (found === null) break;
      matches.push(found);
      if (!this.global) break;
      if (found.bounds[1] === found.start)
        this.lastIndex = advance(input, toLength(this.lastIndex), this.unicode);
    }
    const { names } = this.#program;
    let out = "";
    let next = 0;
    for (const { start, bounds } of matches) {
      const end = bounds[1] ?? start;
      let replacement: string;
      if (replacer === undefined)
        replacement = substitute
          ? substitution(template, { input, bounds, names })
          : template;
      else {
        const captures = capturesOf(input, bounds);
        const named =
          names.size === 0 ? [] : [groupsOf(names, (group) => captures[group])];
        replacement = String(
          replacer(
            captures[0] ?? "",
            ...captures.slice(1),
            start,
            input,
            ...named,
          ),
        );
      }
      out += input.slice(next, start) + replacement;
      next = end;
    }
    return out + input.slice(next);
  }

  /** The next match as exec finds it, with lastIndex set as exec sets it. */
  #next(view: View): Found | null {
    const { newestInput: input } = view;
    const advancing = this.global || this.sticky;
    let from = advancing ? toLength(this.lastIndex) : 0;
    if (from > input.length) {
      this.lastIndex = 0;
      return null;
    }
    if (this.#program.unicode && from > 0 && splitsPair(input, from)) from -= 1;
    const found = this.#find(view, from);
    if (found === null || (this.sticky && found.start !== from)) {
      if (advancing) this.lastIndex = 0;
      return null;
    }
    if (advancing) this.lastIndex = found.bounds[1] ?? 0;
    return found;
  }

  /**
   * The steps of RegExp.prototype[Symbol.split], with one change: where the spec runs a sticky
   * exec at each index up to the next match, this moves to the start of that match, since no
   * index between can match. V8's own loop costs about 0.1 s for each 1,000,000 indexes.
   */
  override [Symbol.split](string: string, limit?: number): string[] {
    const view = this.#viewOf(String(string));
    const { newestInput: input } = view;
    const parts: (string | undefined)[] = [];
    const most = limit === undefined ? 2 ** 32 - 1 : limit >>> 0;
    if (most === 0) return [];
    if (input.length === 0)
      return this.#find(view, 0)?.start === 0 ? [] : [input];
    let end = 0;
    let at = 0;
    while (at < input.length) {
      const found = this.#find(view, at);
      if (found === null || found.start >= input.length) break;
      if (found.start > at) {
        at = found.start;
        continue;
      }
      const matchEnd = Math.min(found.bounds[1] ?? 0, input.length);
      if (matchEnd === end) {
        at = advance(input, at, this.#program.unicode);
        continue;
      }
      parts.push(input.slice(end, at));
      if (parts.length === most) return parts as string[];
      end = matchEnd;
      for (let k = 2; k < found.bounds.length; k += 2) {
        const start = found.bounds[k] ?? -1;
        parts.push(
          start < 0 ? undefined : input.slice(start, found.bounds[k + 1]),
        );
        if (parts.length === most) return parts as string[];
      }
      at = end;
    }
    parts.push(input.slice(end));
    return parts as string[];
  }

  #find(view: View, from: number): Found | null {
    const { last } = view;
    if (
      last !== undefined &&
      last.from <= from &&
      (last.found === null || from <= last.found.start)
    )
      return last.found;
    const found = this.#search(() => search(this.#program, view, from));
    view.last = { from, found };
    return found;
  }

  #viewOf(input: string): View {
    const held = this.#view;
    if (held !== undefined) {
      heldTextCompares += 1;
      if (held.newestInput === input) {
        held.newestInput = input;
        return held;
      }
    }
    const text = engineText(input, this.#program);
    chargeEngineSteps(input.length >>> 3);
    const matcher = this.#program.lookbehind
      ? this.#program.engine.matcher(text)
      : undefined;
    this.#view = { newestInput: input, text, matcher, last: undefined };
    return this.#view;
  }

  #result(input: string, found: Found): RegExpExecArray {
    const { bounds } = found;
    const captures = capturesOf(input, bounds);
    const indices: ([number, number] | undefined)[] = [];
    for (let k = 0; k < bounds.length; k += 2) {
      const start = bounds[k] ?? -1;
      indices.push(start < 0 ? undefined : [start, bounds[k + 1] ?? -1]);
    }
    const { names } = this.#program;
    const result = Object.assign(captures, {
      index: found.start,
      input,
      groups:
        names.size === 0
          ? undefined
          : groupsOf(names, (group) => captures[group]),
    });
    if (!this.hasIndices) return result as RegExpExecArray;
    return Object.assign(result, {
      indices: Object.assign(indices, {
        groups:
          names.size === 0
            ? undefined
            : groupsOf(names, (group) => indices[group]),
      }),
    }) as RegExpExecArray;
  }
}

export function meteredSearches<T>(
  meter: WorkMeter | undefined,
  call: () => T,
): T {
  if (meter === undefined) return call();
  meterEngineSteps(meter.charge);
  try {
    const result = call();
    chargeEngineSteps();
    return result;
  } finally {
    meterEngineSteps(null);
  }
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
): RegExp | UnsupportedRegExp {
  const program = compile(source, flags);
  return "unsupported" in program ? program : new LinearRegExp(program, flags);
}
