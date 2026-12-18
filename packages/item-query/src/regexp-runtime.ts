import { RE2JS, chargeEngineSteps, meterEngineSteps } from "re2js";

import { replacementTemplate } from "./replacement.ts";
import type { WorkMeter } from "./work-budget.ts";
import { comparisonWork, WORK_UNITS } from "./work-budget.ts";

export const LEGACY_SURROGATE_SHIFT = 0x800;
const RE2_UNANCHORED = 0;
const MAX_DIRECT_CAPTURE_INPUT_LENGTH = 1000;
const SEARCH_OVERHEAD_UNITS = 160;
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
  readonly empty: ReadonlySet<number>;
  readonly sourceParts: readonly string[];
  readonly maxWidth: number;
  readonly names: ReadonlyMap<string, readonly number[]>;
}

export function modesOf(flags: string): string {
  let modes = "";
  for (const flag of "imsuv") if (flags.includes(flag)) modes += flag;
  return modes;
}

function indexPreservingText(input: string, program: Program): string {
  chargeEngineSteps(input.length >>> 3);
  let text = input;
  if (!program.unicode && SURROGATE_UNIT.test(input)) {
    chargeEngineSteps(input.length * WORK_UNITS.surrogate);
    text = input.replaceAll(/[\uD800-\uDFFF]/g, (unit) => {
      chargeEngineSteps(1);
      return String.fromCharCode(unit.charCodeAt(0) + LEGACY_SURROGATE_SHIFT);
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
  readonly engine: RE2JS;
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

function matchesWithoutCaptures(
  engine: RE2JS,
  text: string,
  from: number,
): boolean {
  chargeEngineSteps(SEARCH_OVERHEAD_UNITS);
  const found: unknown = engine
    .re2()
    .matchWithGroup(text, from, text.length, RE2_UNANCHORED, 0)[0];
  return found === true;
}

function search(
  program: Program,
  view: View,
  { from, captures }: { from: number; captures: number },
): Found | null {
  const { text, matcher } = view;
  if (matcher !== undefined) {
    chargeEngineSteps(SEARCH_OVERHEAD_UNITS);
    if (!matcher.find(from)) return null;
    const bounds: number[] = [];
    for (let group = 0; group <= captures; group++) {
      chargeEngineSteps(2 * WORK_UNITS.listElement);
      bounds.push(matcher.start(group), matcher.end(group));
    }
    return { start: bounds[0] ?? 0, bounds };
  }
  function find(input: string, offset: number): Found | null {
    chargeEngineSteps(SEARCH_OVERHEAD_UNITS + 2 * (captures + 1));
    const result: unknown[] = view.engine
      .re2()
      .matchWithGroup(
        input,
        from - offset,
        input.length,
        RE2_UNANCHORED,
        captures + 1,
      );
    const [found, bounds] = result;
    if (found !== true || !Array.isArray(bounds)) return null;
    const groups = bounds as number[];
    if (offset > 0) {
      for (let i = 0; i < groups.length; i++) {
        if (groups[i]! >= 0) groups[i] = groups[i]! + offset;
      }
    }
    return { start: groups[0] ?? 0, bounds: groups };
  }
  if (text.length > MAX_DIRECT_CAPTURE_INPUT_LENGTH) {
    // Reuse a local match only when every alternative fits, including
    // one code point on either side for anchors and word boundaries.
    if (
      program.captures > 0 &&
      program.maxWidth + 4 <= MAX_DIRECT_CAPTURE_INPUT_LENGTH
    ) {
      const offset = Math.max(0, from - 2);
      const end = Math.min(
        text.length,
        from + 2 * program.maxWidth + 2,
        offset + MAX_DIRECT_CAPTURE_INPUT_LENGTH,
      );
      chargeEngineSteps(
        WORK_UNITS.listElement + Math.ceil((end - offset) / 16),
      );
      const local = find(text.slice(offset, end), offset);
      if (
        end >= text.length ||
        (local && local.start + program.maxWidth + 2 <= end)
      )
        return local;
    }
    if (!matchesWithoutCaptures(view.engine, text, from)) return null;
  }
  return find(text, 0);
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

type Replacement = string | ((substring: string, ...args: unknown[]) => string);

export class LinearRegExp extends RegExp {
  readonly #program: Program;
  #view: View | undefined;
  #projection: { key: string; engine: RE2JS } | undefined;

  #project(view: View, groups: readonly number[]): View {
    if (groups.length === this.#program.captures) return view;
    chargeEngineSteps(groups.length * WORK_UNITS.listElement);
    const key = groups.join(",");
    if (this.#projection?.key !== key) {
      const { sourceParts } = this.#program;
      let source = sourceParts[0]!;
      let next = 0;
      for (let i = 1; i < sourceParts.length; i++) {
        chargeEngineSteps(WORK_UNITS.call + sourceParts[i]!.length);
        if (groups[next] === i) {
          next++;
          source += "(";
        } else source += "(?:";
        source += sourceParts[i]!;
      }
      chargeEngineSteps(WORK_UNITS.call + source.length);
      const engine = RE2JS.compile(source, RE2JS.LOOKBEHINDS);
      this.#projection = { key, engine };
    }
    const { engine } = this.#projection;
    chargeEngineSteps(WORK_UNITS.record);
    return {
      ...view,
      engine,
      matcher: view.matcher ? engine.matcher(view.text) : undefined,
      last: undefined,
    };
  }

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

  override test(string: string): boolean {
    if (this.global || this.sticky || this.#program.lookbehind)
      return super.test(string);
    chargeEngineSteps(WORK_UNITS.call);
    const view = this.#viewOf(String(string));
    if (view.last?.from === 0) return view.last.found !== null;
    return matchesWithoutCaptures(view.engine, view.text, 0);
  }

  override exec(string: string): RegExpExecArray | null {
    chargeEngineSteps(WORK_UNITS.call);
    const view = this.#viewOf(String(string));
    chargeEngineSteps(WORK_UNITS.node);
    const found = this.#execWithLastIndex(view);
    if (found === null) return null;
    chargeEngineSteps(found.bounds.length);
    return this.#result(view.newestInput, found);
  }

  override [Symbol.replace](string: string, replaceValue: Replacement): string {
    chargeEngineSteps(WORK_UNITS.call);
    return this.replaceWithin(string, replaceValue, Infinity)!;
  }

  replaceWithin(
    string: string,
    replaceValue: Replacement,
    limit: number,
  ): string | undefined {
    chargeEngineSteps(WORK_UNITS.call);
    let view = this.#viewOf(String(string));
    const { newestInput: input } = view;
    const replacer =
      typeof replaceValue === "function" ? replaceValue : undefined;
    const template = replacer === undefined ? String(replaceValue) : "";
    let substitute: ReturnType<typeof replacementTemplate>;
    let length = input.length;
    let captures = this.#program.captures;
    const matches: Found[] = [];
    if (this.global) this.lastIndex = 0;
    if (!replacer) {
      const start = this.lastIndex;
      chargeEngineSteps(WORK_UNITS.node);
      const first = this.#execWithLastIndex(view, 0);
      if (!first) return input.length > limit ? undefined : input;
      this.lastIndex = start;
      substitute = replacementTemplate(template, this.#program);
      const groups = substitute?.groups ?? [];
      chargeEngineSteps(WORK_UNITS.node);
      view = this.#project(view, groups);
      captures = groups.length;
    }
    for (;;) {
      chargeEngineSteps(WORK_UNITS.node);
      const found = this.#execWithLastIndex(view, captures);
      if (found === null) break;
      if (limit !== Infinity) {
        const { bounds, start } = found;
        const end = bounds[1]!;
        chargeEngineSteps(bounds.length);
        length +=
          (substitute?.bound(input.length, bounds) ?? template.length) -
          (end - start);
        if (length - (input.length - end) > limit) {
          if (this.global) this.lastIndex = 0;
          return undefined;
        }
      }
      chargeEngineSteps(WORK_UNITS.listElement);
      matches.push(found);
      if (!this.global) break;
      if (found.bounds[1] === found.start)
        this.lastIndex = advance(input, toLength(this.lastIndex), this.unicode);
    }
    if (length > limit) return undefined;
    if (limit !== Infinity) chargeEngineSteps(length);
    const { names } = this.#program;
    let out = "";
    let next = 0;
    for (const { start, bounds } of matches) {
      const end = bounds[1] ?? start;
      let replacement: string;
      if (replacer === undefined) {
        chargeEngineSteps(WORK_UNITS.node);
        replacement = substitute?.expand(input, bounds) ?? template;
      } else {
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

  #execWithLastIndex(
    view: View,
    captures = this.#program.captures,
  ): Found | null {
    const { newestInput: input } = view;
    const advancing = this.global || this.sticky;
    let from = advancing ? toLength(this.lastIndex) : 0;
    if (from > input.length) {
      this.lastIndex = 0;
      return null;
    }
    if (this.#program.unicode && from > 0 && splitsPair(input, from)) from -= 1;
    chargeEngineSteps(WORK_UNITS.node);
    const found = this.#find(view, from, captures);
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
    if (input.length === 0) {
      chargeEngineSteps(WORK_UNITS.splitPart);
      return this.#find(view, 0)?.start === 0 ? [] : [input];
    }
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

  #find(
    view: View,
    from: number,
    captures = this.#program.captures,
  ): Found | null {
    const { last } = view;
    if (
      last !== undefined &&
      last.from <= from &&
      (last.found === null ||
        (from <= last.found.start &&
          last.found.bounds.length >= 2 * (captures + 1)))
    )
      return last.found;
    const found = search(this.#program, view, { from, captures });
    view.last = { from, found };
    return found;
  }

  #viewOf(input: string): View {
    const held = this.#view;
    if (held !== undefined) {
      heldTextCompares += 1;
      chargeEngineSteps(comparisonWork(held.newestInput, input));
      if (held.newestInput === input) {
        held.newestInput = input;
        return held;
      }
    }
    const text = indexPreservingText(input, this.#program);
    chargeEngineSteps(
      this.#program.lookbehind ? SEARCH_OVERHEAD_UNITS : WORK_UNITS.node,
    );
    const matcher = this.#program.lookbehind
      ? this.#program.engine.matcher(text)
      : undefined;
    this.#view = {
      engine: this.#program.engine,
      newestInput: input,
      text,
      matcher,
      last: undefined,
    };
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
