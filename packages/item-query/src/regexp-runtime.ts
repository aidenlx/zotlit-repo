import type { RE2JS } from "re2js";
import { chargeEngineSteps, meterEngineSteps } from "re2js";

import type { WorkMeter } from "./work-budget.ts";
import { WORK_UNITS } from "./work-budget.ts";

/** Without the u flag, the text holds each surrogate code unit as this much higher, in U+E000 to U+E7FF. */
export const SURROGATE_SHIFT = 0x800;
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
const SURROGATE_UNIT = /[\uD800-\uDFFF]/;
const OTHER_LINE_END = /[\r\u2028\u2029]/g;

export interface Program {
  readonly source: string;
  readonly modes: string;
  readonly engine: RE2JS;
  readonly unicode: boolean;
  readonly lineEnds: boolean;
  readonly lookbehind: boolean;
  readonly captures: number;
  readonly names: ReadonlyMap<string, readonly number[]>;
}

export function modesOf(flags: string): string {
  let modes = "";
  for (const flag of "imsuv") if (flags.includes(flag)) modes += flag;
  return modes;
}

/** Each code unit stays at its own index. */
function engineText(input: string, program: Program): string {
  chargeEngineSteps(input.length >>> 3);
  let text = input;
  if (!program.unicode && SURROGATE_UNIT.test(input)) {
    chargeEngineSteps(input.length * WORK_UNITS.surrogate);
    text = input.replaceAll(/[\uD800-\uDFFF]/g, (unit) => {
      chargeEngineSteps(1);
      return String.fromCharCode(unit.charCodeAt(0) + SURROGATE_SHIFT);
    });
  }
  if (program.lineEnds && /[\r\u2028\u2029]/.test(input)) {
    chargeEngineSteps(input.length * WORK_UNITS.lineEnd);
    text = text.replaceAll(OTHER_LINE_END, "\n");
  }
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
  chargeEngineSteps(SEARCH_WORK);
  const found: unknown = program.engine
    .re2()
    .matchWithGroup(text, from, text.length, RE2_UNANCHORED, 0)[0];
  return found === true;
}

function search(program: Program, view: View, from: number): Found | null {
  const { text, matcher } = view;
  if (matcher !== undefined) {
    chargeEngineSteps(SEARCH_WORK);
    if (!matcher.find(from)) return null;
    const bounds: number[] = [];
    for (let group = 0; group <= program.captures; group++) {
      chargeEngineSteps(2 * WORK_UNITS.listElement);
      bounds.push(matcher.start(group), matcher.end(group));
    }
    return { start: bounds[0] ?? 0, bounds };
  }
  if (text.length > SHORT_TEXT && !exists(program, text, from)) return null;
  chargeEngineSteps(SEARCH_WORK + 2 * (program.captures + 1));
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
  chargeEngineSteps(names.size * WORK_UNITS.namedCapture);
  const groups = Object.create(null) as Record<string, T | undefined>;
  for (const [name, indexes] of names) {
    let member: T | undefined;
    for (const index of indexes) {
      member = value(index);
      if (member !== undefined) break;
    }
    groups[name] = member;
  }
  return groups;
}

function capturesOf(
  input: string,
  bounds: readonly number[],
): (string | undefined)[] {
  const captures: (string | undefined)[] = [];
  for (let k = 0; k < bounds.length; k += 2) {
    captures[k / 2] =
      (bounds[k] ?? -1) < 0 ? undefined : capture(input, bounds, k / 2);
  }
  return captures;
}

function capture(
  input: string,
  bounds: readonly number[],
  group: number,
): string {
  const start = bounds[2 * group] ?? -1;
  if (start < 0) return "";
  const end = bounds[2 * group + 1] ?? start;
  return portion(input, start, end);
}

function portion(input: string, start: number, end = input.length) {
  if (end === start) return "";
  chargeEngineSteps(end - start);
  return input.slice(start, end);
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
      out += portion(template, at);
      break;
    }
    out += portion(template, at, dollar);
    const next = template.charCodeAt(dollar + 1);
    at = dollar + 2;
    if (next === 0x24) out += "$";
    else if (next === 0x26) out += portion(input, start, end);
    else if (next === 0x60) out += portion(input, 0, start);
    else if (next === 0x27) out += portion(input, Math.min(end, input.length));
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
          : portion(template, dollar, at);
    } else if (next === 0x3c) {
      const close = named ? template.indexOf(">", at) : -1;
      if (close < 0) {
        named = false;
        out += "$<";
      } else {
        const name = portion(template, at, close);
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

  /** The species constructor of matchAll passes a LinearRegExp with its flags. */
  constructor(pattern: LinearRegExp | Program, flags: string) {
    const program =
      pattern instanceof LinearRegExp ? pattern.#program : pattern;
    chargeEngineSteps(program.source.length + flags.length);
    super(program.source, flags);
    this.#program = program;
    if (modesOf(flags) !== this.#program.modes) {
      chargeEngineSteps(flags.length + WORK_UNITS.call);
      throw new TypeError(
        `A linear pattern cannot change its flags ${this.#program.modes} to ${flags}`,
      );
    }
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
    chargeEngineSteps(WORK_UNITS.call);
    const view = this.#viewOf(String(string));
    if (view.last?.from === 0) return view.last.found !== null;
    return exists(this.#program, view.text, 0);
  }

  override exec(string: string): RegExpExecArray | null {
    chargeEngineSteps(WORK_UNITS.call);
    const view = this.#viewOf(String(string));
    chargeEngineSteps(WORK_UNITS.node);
    const found = this.#next(view);
    if (found === null) return null;
    chargeEngineSteps(found.bounds.length);
    return this.#result(view.newestInput, found);
  }

  /**
   * The steps of RegExp.prototype[Symbol.replace], which read each match from re2js and make no
   * exec array: on a short text, the host's steps through exec cost more than the search.
   */
  override [Symbol.replace](
    string: string,
    replaceValue: string | ((substring: string, ...args: unknown[]) => string),
  ): string {
    chargeEngineSteps(WORK_UNITS.call);
    const view = this.#viewOf(String(string));
    const { newestInput: input } = view;
    const replacer =
      typeof replaceValue === "function" ? replaceValue : undefined;
    const template = replacer === undefined ? String(replaceValue) : "";
    const substitute = template.includes("$");
    const matches: Found[] = [];
    if (this.global) this.lastIndex = 0;
    for (;;) {
      chargeEngineSteps(WORK_UNITS.node);
      const found = this.#next(view);
      if (found === null) break;
      chargeEngineSteps(WORK_UNITS.listElement);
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
        chargeEngineSteps(bounds.length);
        const captures = capturesOf(input, bounds);
        const named =
          names.size === 0 ? [] : [groupsOf(names, (group) => captures[group])];
        chargeEngineSteps(captures.length + names.size);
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
      out += portion(input, next, start) + replacement;
      next = end;
    }
    return out + portion(input, next);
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
    chargeEngineSteps(WORK_UNITS.node);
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
    chargeEngineSteps(WORK_UNITS.call);
    const view = this.#viewOf(String(string));
    const { newestInput: input } = view;
    const parts: (string | undefined)[] = [];
    const most = limit === undefined ? 2 ** 32 - 1 : limit >>> 0;
    if (most === 0) return [];
    chargeEngineSteps(WORK_UNITS.splitPart);
    if (input.length === 0)
      return this.#find(view, 0)?.start === 0 ? [] : [input];
    let end = 0;
    let at = 0;
    while (at < input.length) {
      chargeEngineSteps(WORK_UNITS.node);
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
      chargeEngineSteps(WORK_UNITS.splitPart + at - end);
      parts.push(input.slice(end, at));
      if (parts.length === most) return parts as string[];
      end = matchEnd;
      for (let k = 2; k < found.bounds.length; k += 2) {
        const start = found.bounds[k] ?? -1;
        chargeEngineSteps(WORK_UNITS.splitPart);
        parts.push(start < 0 ? undefined : capture(input, found.bounds, k / 2));
        if (parts.length === most) return parts as string[];
      }
      at = end;
    }
    chargeEngineSteps(WORK_UNITS.splitPart + input.length - end);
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
    const found = search(this.#program, view, from);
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
    chargeEngineSteps(this.#program.lookbehind ? SEARCH_WORK : WORK_UNITS.node);
    const matcher = this.#program.lookbehind
      ? this.#program.engine.matcher(text)
      : undefined;
    this.#view = { newestInput: input, text, matcher, last: undefined };
    return this.#view;
  }

  #result(input: string, found: Found): RegExpExecArray {
    const { bounds } = found;
    chargeEngineSteps(bounds.length);
    const captures = capturesOf(input, bounds);
    const indices: ([number, number] | undefined)[] = [];
    for (let k = 0; k < bounds.length; k += 2) {
      const start = bounds[k] ?? -1;
      indices[k / 2] = start < 0 ? undefined : [start, bounds[k + 1] ?? -1];
    }
    const { names } = this.#program;
    chargeEngineSteps(3 * WORK_UNITS.listElement);
    const result = Object.assign(captures, {
      index: found.start,
      input,
      groups:
        names.size === 0
          ? undefined
          : groupsOf(names, (group) => captures[group]),
    });
    if (!this.hasIndices) return result as RegExpExecArray;
    chargeEngineSteps(2 * WORK_UNITS.listElement);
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
