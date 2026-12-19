import { regex } from "@zotlit/config/regex";
import { searchFold } from "@zotlit/shared/search-fold";

import { compareStrings } from "./collation.ts";
import type { DateValue } from "./filter-dates.ts";
import {
  compareStarts,
  dateOnly,
  datePart,
  formatDate,
  parseDate,
  parseDuration,
  relativeDate,
  timeOfDay,
  timestamp,
  today,
} from "./filter-dates.ts";
import type { ErrorValue } from "./filter-error.ts";
import { errorValue, isError, quotedText } from "./filter-error.ts";
import type {
  FilterValue,
  FilterValueType,
  RegexpValue,
} from "./filter-values.ts";
import {
  isDate,
  isList,
  isRegexp,
  joinText,
  toText,
  truthy,
  typeOf,
} from "./filter-values.ts";
import type { Membership } from "./list-membership.ts";
import { membership, unique } from "./list-membership.ts";
import type { QueryClock } from "./query-clock.ts";
import { meteredSearches } from "./regexp-runtime.ts";
import type { SearchText } from "./text-limit.ts";
import {
  MAX_SEARCH_TEXT_LENGTH,
  MAX_TEXT_LENGTH,
  replaceRegExp,
  searchTextTooLong,
  textReplacement,
  textTooLong,
} from "./text-limit.ts";
import { containsTexts } from "./text-membership.ts";
import type { CallContext, WorkMeter } from "./work-budget.ts";
import {
  chargedCall,
  keyWork,
  comparisonWork,
  orderWork,
  literalSearchWork,
  WORK_UNITS,
} from "./work-budget.ts";

export type ParameterType =
  | "string"
  | "number"
  | "list"
  | "date"
  | "regexp"
  | "any";

export interface FunctionParameter {
  readonly name: string;
  readonly type: ParameterType | readonly ParameterType[];
  readonly nullable?: true;
  readonly values?: readonly string[];
  readonly search?: SearchText;
}

export interface FunctionDefinition {
  readonly membership?: Membership;
  readonly incremental?: true;
  readonly rateKey: string;
  readonly description: string;
  readonly diagnosticCorrection?: "membership" | "conversion";
  readonly parameters: readonly FunctionParameter[];
  readonly optional?: readonly FunctionParameter[];
  readonly rest?: FunctionParameter;
  readonly returns: Exclude<FilterValueType, "null"> | null;
  readonly scope?: readonly string[];
  readonly call: (
    subject: FilterValue,
    args: readonly FilterValue[],
    context: CallContext,
  ) => FilterValue;
}

type FunctionEntry = Omit<FunctionDefinition, "rateKey" | "membership">;
type MembershipEntry = Omit<FunctionEntry, "call"> & {
  readonly membership: Membership;
};

export interface PropertyDefinition {
  readonly rateKey: string;
  readonly description: string;
  readonly returns: Exclude<FilterValueType, "null">;
  readonly read: (subject: FilterValue, clock: QueryClock) => FilterValue;
}

type Registry<T> = ReadonlyMap<string, T>;

const functions =
  (owner: string) =>
  (
    entries: Record<string, FunctionEntry | MembershipEntry>,
  ): Registry<FunctionDefinition> =>
    new Map(
      Object.entries(entries).map(([name, entry]) => [
        name,
        {
          ...entry,
          call: "call" in entry ? entry.call : membership(entry.membership),
          rateKey: `${owner}.${name}`,
        },
      ]),
    );

const properties =
  (owner: string) =>
  (
    entries: Record<string, Omit<PropertyDefinition, "rateKey">>,
  ): Registry<PropertyDefinition> =>
    new Map(
      Object.entries(entries).map(([name, entry]) => [
        name,
        { ...entry, rateKey: `${owner}.${name}` },
      ]),
    );

const NONE: readonly FunctionParameter[] = [];

const string = (name: string): FunctionParameter => ({ name, type: "string" });
const searched = (
  name: string,
  search: SearchText = "plain",
): FunctionParameter => ({ name, type: "string", search });
const number = (name: string): FunctionParameter => ({ name, type: "number" });
const any = (name: string): FunctionParameter => ({ name, type: "any" });

function shortForm(values: string, description: string): FunctionEntry {
  return {
    description,
    parameters: NONE,
    rest: string(values),
    returns: "boolean",
    call: (_subject, _args, { clock }) => {
      clock.work?.charge(WORK_UNITS.call);
      throw new Error("The planner reads a short form as its long form.");
    },
  };
}

export function finite(value: number, operation: string): number | ErrorValue {
  return Number.isFinite(value)
    ? value
    : errorValue({ code: "not-finite", operation });
}

function blank(text: string): boolean {
  return !/\S/.test(text);
}

function unparseable(
  callee: "number" | "date" | "duration",
  text: string,
): ErrorValue {
  return errorValue({ code: "unparseable-text", callee, text });
}

function outOfRange(
  callee: string,
  index: number,
  found: FilterValue | undefined,
): ErrorValue {
  return errorValue({
    code: "argument-out-of-range",
    callee,
    index,
    found:
      typeof found === "string"
        ? found
        : String(typeof found === "number" ? found : null),
  });
}

const MAX_REPEAT = 10_000;

const MAX_PRECISION = 100;

const MAX_SPLIT_LIMIT = 0xff_ff_ff_ff;

const NAME_PARTS = /[^\p{L}\p{M}\p{N}]+/u;
const JOINED_NAME =
  /^[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]+$/u;

const ASCII = /^\p{ASCII}*$/u;

function foldedText(text: string, work?: WorkMeter) {
  work?.memory?.charge("fold", text);
  return searchFold(text);
}

function wordsOf(value: string, clock?: QueryClock): string[] {
  clock?.work?.charge((value.length + 1) * WORK_UNITS.namePart);
  clock?.work?.memory?.charge("entry", value.length + 1);
  const words = value.split(NAME_PARTS).filter((word) => word !== "");
  return words.length > 0 ? words : [value];
}

function nameQuery(typed: string, clock?: QueryClock) {
  const value = foldedText(typed, clock?.work);
  return {
    words: wordsOf(value, clock),
    joined: JOINED_NAME.test(value) ? value : undefined,
  };
}

function joinedForms(folded: string, clock?: QueryClock) {
  clock?.work?.charge((folded.length + 1) * WORK_UNITS.namePart);
  clock?.work?.memory?.charge("entry", folded.length + 1);
  const spaced = folded.split(" ");
  clock?.work?.charge(2 * folded.length + spaced.length);
  return [spaced.join(""), spaced.toReversed().join("")];
}

function wordSetKey(words: string[], length: number, work?: WorkMeter) {
  work?.charge(words.length);
  words.sort((a, b) => {
    work?.charge(WORK_UNITS.comparison + Math.min(a.length, b.length));
    return a < b ? -1 : a > b ? 1 : 0;
  });
  work?.charge(length + words.length);
  work?.memory?.charge("text", length + words.length);
  return words.join(" ");
}

function named(
  list: readonly FilterValue[],
  names: readonly string[],
  context?: CallContext,
): boolean {
  if (names.length === 0 || list.length === 0) return false;
  const clock = context?.clock;
  const work = clock?.work;
  type SparseNameBits = Map<number, number>;
  work?.charge(WORK_UNITS.record);
  const byWord = new Map<string, { bit: number; blocks: SparseNameBits }>();
  work?.charge(WORK_UNITS.record);
  const singles = new Set<string>();
  work?.charge(WORK_UNITS.record);
  const joined = new Set<string>();
  const requests: SparseNameBits[][] = [];
  work?.charge(WORK_UNITS.record);
  const seen = new Set<string>();
  for (const name of names) {
    const { words, joined: form } = nameQuery(name, clock);
    if (form !== undefined) {
      work?.charge(keyWork(form));
      joined.add(form);
    }
    if (words.length === 1) {
      work?.charge(keyWork(words[0]));
      singles.add(words[0]!);
      continue;
    }
    work?.charge(WORK_UNITS.record + words.length * WORK_UNITS.key);
    work?.memory?.charge("entry", words.length);
    const distinct = [...new Set(words)];
    const key = wordSetKey(distinct, name.length, work);
    work?.charge(keyWork(key));
    if (seen.has(key)) continue;
    work?.charge(WORK_UNITS.listElement);
    seen.add(key);
    const request: SparseNameBits[] = [];
    for (const word of distinct) {
      work?.charge(keyWork(word));
      let entry = byWord.get(word);
      if (!entry) {
        work?.charge(2 * WORK_UNITS.record);
        work?.memory?.charge("trieNode", 1);
        entry = { bit: 1 << byWord.size, blocks: new Map() };
        work?.charge(WORK_UNITS.listElement);
        byWord.set(word, entry);
      }
      work?.charge(WORK_UNITS.listElement);
      request.push(entry.blocks);
    }
    work?.charge(WORK_UNITS.listElement);
    requests.push(request);
  }
  work?.charge(WORK_UNITS.record);
  const indexed = new Set<string | number>();
  for (const element of list) {
    work?.charge(WORK_UNITS.listElement);
    if (typeof element !== "string") continue;
    work?.charge(WORK_UNITS.listElement);
    context?.chargeRescan(element);
    const folded = foldedText(element, work);
    if (joined.size > 0 && !ASCII.test(folded)) {
      for (const form of joinedForms(folded, clock)) {
        work?.charge(keyWork(form));
        if (joined.has(form)) return true;
      }
    }
    work?.charge(WORK_UNITS.record);
    const parts = new Set<string>();
    let requestedWordMask = 0;
    work?.charge((folded.length + 1) * WORK_UNITS.namePart);
    work?.memory?.charge("entry", folded.length + 1);
    const words = folded.split(NAME_PARTS);
    for (const part of words) {
      work?.charge(keyWork(part));
      if (singles.has(part)) return true;
      const entry = byWord.get(part);
      if (entry) {
        requestedWordMask |= entry.bit;
        work?.charge(WORK_UNITS.listElement);
        parts.add(part);
      }
    }
    if (parts.size === 0) continue;
    let key: number | string = requestedWordMask;
    if (byWord.size > 32) {
      work?.charge(parts.size);
      key = wordSetKey([...parts], folded.length, work);
    }
    const position = indexed.size;
    work?.charge(keyWork(key));
    indexed.add(key);
    if (indexed.size === position) continue;
    const block = position >>> 5;
    for (const part of parts) {
      work?.charge(keyWork(part));
      const { blocks } = byWord.get(part)!;
      work?.charge(WORK_UNITS.comparison);
      work?.memory?.charge("entry", 1);
      blocks.set(block, (blocks.get(block) ?? 0) | (1 << (position & 31)));
    }
  }
  if (indexed.size === 0) return false;
  for (const request of requests) {
    let shortest = request[0]!;
    for (const blocks of request) {
      work?.charge(WORK_UNITS.listElement);
      if (blocks.size < shortest.size) shortest = blocks;
    }
    for (const [block, mask] of shortest) {
      let matches = mask;
      for (const blocks of request) {
        work?.charge(WORK_UNITS.comparison);
        matches &= blocks.get(block) ?? 0;
        if (matches === 0) break;
      }
      if (matches !== 0) return true;
    }
  }
  return false;
}

export function isNamed(name: string, typed: string): boolean {
  return named([name], [typed]);
}

export function asciiNameWords(typed: string): readonly string[] | null {
  const words = wordsOf(searchFold(typed));
  return words.every((word) => ASCII.test(word)) ? words : null;
}

function sliceLength(length: number, start: number, end = length) {
  const offset = (at: number) => {
    const index = at < 0 ? Math.ceil(at) : Math.floor(at);
    return index < 0 ? Math.max(0, length + index) : Math.min(index, length);
  };
  return Math.max(0, offset(end) - offset(start));
}

function isCount(value: FilterValue | undefined, max: number): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= max
  );
}

function inRange(value: FilterValue | undefined, max: number): value is number {
  return typeof value === "number" && value >= 0 && value <= max;
}

function extreme(
  pick: (...values: number[]) => number,
  description: string,
): FunctionEntry {
  return {
    description,
    parameters: NONE,
    rest: { name: "values", type: "number", nullable: true },
    returns: "number",
    call: (_subject, args) => {
      let result: number | null = null;
      for (const value of args)
        if (typeof value === "number")
          result = result === null ? value : pick(result, value);
      return result;
    },
  };
}

export const GLOBAL_FUNCTIONS: Registry<FunctionDefinition> = functions(
  "function",
)({
  number: {
    description:
      "The value as a number: a text by the decimal number it starts with, a boolean as 1 or 0, and a date as its `timestamp`; an empty or blank text gives null, and a text that starts with no number an Error Value.",
    parameters: [any("value")],
    returns: "number",
    call: (_subject, [value = null], { clock }) => {
      if (value === null) return null;
      if (typeof value === "number") return value;
      if (typeof value === "boolean") return value ? 1 : 0;
      if (typeof value === "string") {
        if (blank(value)) return null;
        const parsed = Number.parseFloat(value);
        return Number.isNaN(parsed)
          ? unparseable("number", value)
          : finite(parsed, "number");
      }
      if (isDate(value)) return datePart(value, "timestamp", clock);
      return errorValue({
        code: "wrong-argument-type",
        callee: "number",
        index: 0,
        found: typeOf(value),
        expected: ["a number", "a string", "a boolean", "a date"],
      });
    },
  },
  min: extreme(
    Math.min,
    "The smallest number among the arguments, or null when no argument is a number.",
  ),
  max: extreme(
    Math.max,
    "The largest number among the arguments, or null when no argument is a number.",
  ),
  now: {
    description:
      "The instant of the Query Clock as a date with a time, the same for every call in one query.",
    parameters: NONE,
    returns: "date",
    call: (_subject, _args, { clock }) => timestamp(clock.now),
  },
  today: {
    description:
      "The calendar day of the Query Clock in the query time zone, as a date.",
    parameters: NONE,
    returns: "date",
    call: (_subject, _args, { clock }) => today(clock),
  },
  date: {
    description:
      "The text read as a date, or a date unchanged; an empty or blank text gives null, and a text that is not a date an Error Value.",
    diagnosticCorrection: "conversion",
    parameters: [{ name: "text", type: ["string", "date"] }],
    returns: "date",
    call: (_subject, [text], { clock }) => {
      if (typeof text !== "string") return text!;
      if (blank(text)) return null;
      clock.work?.charge(WORK_UNITS.parseTemporal);
      return parseDate(text, clock) ?? unparseable("date", text);
    },
  },
  duration: {
    description:
      'The text read as a duration, such as `"7d"` or `"PT1H30M"`; an empty or blank text gives null, and a text that is not a duration an Error Value.',
    diagnosticCorrection: "conversion",
    parameters: [string("text")],
    returns: "duration",
    call: (_subject, [text], { clock }) => {
      const value = text as string;
      if (blank(value)) return null;
      clock.work?.charge(WORK_UNITS.parseTemporal);
      return parseDuration(value, clock.work) ?? unparseable("duration", value);
    },
  },
  list: {
    description:
      "The value as a list: a list unchanged, null as the empty list, and any other value as a list of that one element.",
    parameters: [any("value")],
    returns: "list",
    call: (_subject, [value = null], { clock }) => {
      if (isList(value)) return value;
      clock.work?.memory?.charge("list", value === null ? 0 : 1);
      return value === null ? [] : [value];
    },
  },
  hasTag: shortForm(
    "names",
    'Whether the row or a record in its line has one of the tags, by the exact name, such as hasTag("to-read"): on Items the Item, one of its Attachments or one of its Annotations; on Attachments the Attachment, its Item or one of its Annotations; on Annotations the Annotation, its Attachment or its Item.',
  ),
  hasColor: shortForm(
    "colors",
    'Whether an Annotation has one of the colors, a color name such as "red" or a hex value such as "#ff6666": on Items and Attachments one of its Annotations, on Annotations the Annotation.',
  ),
});

export const IF_FUNCTION = {
  description:
    "The `then` value when the condition is truthy, otherwise the `else` value or null; only the selected branch is evaluated.",
  parameters: [any("condition"), any("then")],
  optional: [any("else")],
} as const satisfies Pick<
  FunctionDefinition,
  "description" | "parameters" | "optional"
>;

const isEmpty = (
  empty: (subject: FilterValue) => boolean,
  description: string,
): FunctionEntry => ({
  description,
  parameters: NONE,
  returns: "boolean",
  call: (subject) => empty(subject),
});

const rounding = (
  round: (value: number) => number,
  description: string,
): FunctionEntry => ({
  description,
  parameters: NONE,
  returns: "number",
  call: (subject) => round(subject as number),
});

const SORT_GROUPS: Readonly<Record<FilterValueType, number>> = {
  boolean: 0,
  number: 1,
  string: 2,
  date: 3,
  duration: 4,
  list: 5,
  regexp: 6,
  record: 7,
  error: 8,
  null: 9,
};

function containsText(
  text: string,
  needle: string,
  clock: QueryClock,
): boolean {
  clock.work?.charge(literalSearchWork(text, needle));
  return text.includes(needle);
}

function sortOrder(
  a: FilterValue,
  b: FilterValue,
  context: CallContext,
): number {
  const { clock, chargeRescan } = context;
  clock.work?.charge(orderWork(a, b));
  const group = SORT_GROUPS[typeOf(a)] - SORT_GROUPS[typeOf(b)];
  if (group !== 0) return group;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "string" && typeof b === "string") {
    chargeRescan(a, b);
    return compareStrings(a, b);
  }
  if (typeof a === "boolean" && typeof b === "boolean") {
    return Number(a) - Number(b);
  }
  if (isDate(a) && isDate(b)) return compareStarts(a, b, clock);
  return 0;
}

const elementMethod = (
  entry: Pick<FunctionDefinition, "description" | "returns" | "scope"> & {
    readonly after?: FunctionParameter;
  },
): FunctionEntry => ({
  description: entry.description,
  parameters: entry.after
    ? [any("expression"), entry.after]
    : [any("expression")],
  returns: entry.returns,
  scope: entry.scope,
  call: (_subject, _args, { clock }) => {
    clock.work?.charge(WORK_UNITS.call);
    throw new Error("An element expression runs in the evaluator.");
  },
});

const METHODS: Readonly<Record<FilterValueType, Registry<FunctionDefinition>>> =
  {
    null: functions("null")({
      isEmpty: isEmpty(() => true, "True: null is empty."),
    }),
    boolean: functions("boolean")({}),
    record: functions("record")({}),
    number: functions("number")({
      isEmpty: isEmpty(() => false, "False: a number is never empty."),
      round: {
        description:
          "The number rounded to the nearest integer, or to `digits` decimal places.",
        parameters: NONE,
        optional: [number("digits")],
        returns: "number",
        call: (subject, [digits]) => {
          const factor = typeof digits === "number" ? 10 ** digits : 1;
          if (factor === 0 || !Number.isFinite(factor)) {
            return outOfRange("round", 0, digits);
          }
          return finite(
            Math.round((subject as number) * factor) / factor,
            "round",
          );
        },
      },
      ceil: rounding(Math.ceil, "The number rounded up to an integer."),
      floor: rounding(Math.floor, "The number rounded down to an integer."),
      abs: rounding(Math.abs, "The absolute value of the number."),
      toFixed: {
        description: `The number as text with \`precision\` decimal places, from 0 to ${MAX_PRECISION}.`,
        parameters: [number("precision")],
        returns: "string",
        call: (subject, [precision], { clock }) => {
          if (!inRange(precision, MAX_PRECISION))
            return outOfRange("toFixed", 0, precision);
          clock.work?.charge(precision + 24);
          clock.work?.memory?.charge("text", precision + 24);
          return (subject as number).toFixed(precision);
        },
      },
    }),
    string: functions("string")({
      isEmpty: isEmpty(
        (subject) => subject === "",
        "Whether the text is the empty text.",
      ),
      lower: {
        description: "The text in lower case.",
        parameters: NONE,
        returns: "string",
        call: (subject, _args, { clock }) => {
          const text = subject as string;
          clock.work?.charge(3 * text.length);
          clock.work?.memory?.charge("text", 3 * text.length);
          return text.toLowerCase();
        },
      },
      fold: {
        description:
          "The text as the search compares it: in lower case and with no accents, so that Müller gives muller, Łódź gives lodz and Straße gives strasse.",
        parameters: NONE,
        returns: "string",
        call: (subject, _args, { clock }) =>
          foldedText(subject as string, clock.work),
      },
      startsWith: {
        description: "Whether the text starts with `prefix`.",
        parameters: [string("prefix")],
        returns: "boolean",
        call: (subject, [prefix]) =>
          (subject as string).startsWith(prefix as string),
      },
      endsWith: {
        description: "Whether the text ends with `suffix`.",
        parameters: [string("suffix")],
        returns: "boolean",
        call: (subject, [suffix]) =>
          (subject as string).endsWith(suffix as string),
      },
      contains: {
        description: "Whether `text` occurs in the text.",
        parameters: [searched("text")],
        returns: "boolean",
        call: (subject, [text], { clock }) =>
          containsText(subject as string, text as string, clock),
      },
      icontains: {
        description:
          "Whether `text` occurs in the text, ignoring letter case and accents, so that muller finds Müller and lodz finds Łódź.",
        parameters: [searched("text", "folded")],
        returns: "boolean",
        call: (subject, [text], { clock }) =>
          foldedText(subject as string, clock.work).includes(
            foldedText(text as string, clock.work),
          ),
      },
      containsAny: {
        incremental: true,
        description: "Whether the text contains at least one of `texts`.",
        parameters: NONE,
        rest: searched("texts"),
        returns: "boolean",
        call: (subject, texts, context) =>
          containsTexts(
            subject as string,
            { needles: texts as readonly string[], all: false },
            context,
          ),
      },
      containsAll: {
        incremental: true,
        description: "Whether the text contains every one of `texts`.",
        parameters: NONE,
        rest: searched("texts"),
        returns: "boolean",
        call: (subject, texts, context) =>
          containsTexts(
            subject as string,
            { needles: texts as readonly string[], all: true },
            context,
          ),
      },
      trim: {
        description: "The text without its leading and trailing whitespace.",
        parameters: NONE,
        returns: "string",
        call: (subject, _args, { clock }) => {
          const text = subject as string;
          clock.work?.charge(text.length);
          clock.work?.memory?.charge("text", text.length);
          return text.trim();
        },
      },
      title: {
        description:
          "The text with its first code point and each code point after whitespace in upper case.",
        parameters: NONE,
        returns: "string",
        call: (subject, _args, { clock }) => {
          const text = subject as string;
          clock.work?.charge(3 * text.length);
          clock.work?.memory?.charge("entry", Math.ceil(text.length / 2));
          clock.work?.memory?.charge("text", 3 * text.length);
          return text.replaceAll(
            regex("(^|\\s)(\\S)", "gu"),
            (_match, before: string, first: string) => {
              clock.work?.charge(WORK_UNITS.titledWord);
              return before + first.toUpperCase();
            },
          );
        },
      },
      repeat: {
        description: `The text repeated \`count\` times, for a count from 0 to ${MAX_REPEAT} and a result of at most ${MAX_TEXT_LENGTH} UTF-16 code units.`,
        parameters: [number("count")],
        returns: "string",
        call: (subject, [count], { clock }) => {
          const text = subject as string;
          if (
            !isCount(count, MAX_REPEAT) ||
            text.length * count > MAX_TEXT_LENGTH
          )
            return outOfRange("repeat", 0, count);
          clock.work?.charge(text.length * count);
          clock.work?.memory?.charge("text", text.length * count);
          return text.repeat(count);
        },
      },
      reverse: {
        description: "The text with its code points in reverse order.",
        parameters: NONE,
        returns: "string",
        call: (subject, _args, { clock }) => {
          const text = subject as string;
          clock.work?.charge(text.length * (WORK_UNITS.listElement + 1));
          clock.work?.memory?.charge("list", text.length);
          clock.work?.memory?.charge("text", text.length);
          return Array.from(text).reverse().join("");
        },
      },
      slice: {
        description:
          "The part of the text from index `start` up to, not including, `end`, counted in UTF-16 code units; a negative index counts from the end.",
        parameters: [number("start")],
        optional: [number("end")],
        returns: "string",
        call: (subject, [start, end], { clock }) => {
          const text = subject as string;
          clock.work?.charge(text.length >>> 6);
          clock.work?.memory?.charge(
            "text",
            sliceLength(
              text.length,
              start as number,
              end as number | undefined,
            ),
          );
          return text.slice(start as number, end as number | undefined);
        },
      },
      replace: {
        incremental: true,
        description:
          "The text with every occurrence of a text pattern replaced, or with the matches of a regexp pattern replaced as JavaScript does.",
        parameters: [
          { name: "pattern", type: ["string", "regexp"], search: "plain" },
          string("replacement"),
        ],
        returns: "string",
        call: (
          subject,
          [pattern = null, replacement],
          { clock, chargeRescan, setTextRateFromSources },
        ) => {
          const text = subject as string;
          chargeRescan(text);
          if (isRegexp(pattern)) {
            const template = replacement as string;
            const output = meteredSearches(clock.work, () =>
              replaceRegExp(text, pattern.regexp, template),
            );
            if (
              typeof output === "string" &&
              output.length > text.length + template.length
            )
              setTextRateFromSources?.(text, template);
            return output;
          }
          clock.work?.charge(2 * literalSearchWork(text, pattern as string));
          const length = textReplacement(
            text,
            { pattern: pattern as string, replacement: replacement as string },
            clock.work,
          );
          if (length > MAX_TEXT_LENGTH) return textTooLong("replace", 1);
          let emitted = 0;
          clock.work?.charge(length);
          clock.work?.memory?.charge("text", length);
          return text.replaceAll(pattern as string, () => {
            if (++emitted % 128 === 0) clock.work?.charge(0);
            return replacement as string;
          });
        },
      },
      split: {
        description:
          "The list of the parts of the text between occurrences of `separator`, with the captures of a regexp separator between them (null for a group that does not take part), keeping the first `n` elements when `n` is given.",
        parameters: [
          { name: "separator", type: ["string", "regexp"], search: "plain" },
        ],
        optional: [number("n")],
        returns: "list",
        call: (subject, [separator = null, n], { clock }) => {
          if (n !== undefined && !isCount(n, Infinity)) {
            return outOfRange("split", 1, n);
          }
          const text = subject as string;
          const limit =
            n === undefined ? MAX_SPLIT_LIMIT : Math.min(n, MAX_SPLIT_LIMIT);
          if (isRegexp(separator)) {
            const parts = meteredSearches(clock.work, () => {
              clock.work?.charge(WORK_UNITS.call);
              return separator.regexp[Symbol.split](text, limit);
            });
            clock.work?.charge(parts.length * WORK_UNITS.listElement);
            clock.work?.memory?.charge("list", parts.length);
            return parts.map((part) => part ?? null);
          }
          const delimiter = separator as string;
          const bound =
            delimiter === ""
              ? text.length
              : Math.floor(text.length / delimiter.length) + 1;
          clock.work?.charge(
            Math.min(bound, limit) * WORK_UNITS.splitPart +
              literalSearchWork(text, delimiter),
          );
          let count = Math.min(bound, limit);
          let units = count;
          if (delimiter !== "" && count > 0 && clock.work?.memory) {
            count = 1;
            let start = 0;
            let at = text.indexOf(delimiter);
            while (at >= 0 && count < limit) {
              if (++count % 128 === 0) clock.work.charge(128);
              start = at + delimiter.length;
              at = text.indexOf(delimiter, start);
            }
            units =
              (at < 0 ? text.length : at) - (count - 1) * delimiter.length;
            clock.work.memory.charge("fragment", count);
          }
          clock.work?.memory?.charge("list", count);
          clock.work?.memory?.charge("text", units);
          return text.split(delimiter, limit);
        },
      },
    }),
    list: functions("list")({
      isEmpty: isEmpty(
        (subject) => (subject as readonly unknown[]).length === 0,
        "Whether the list has no elements.",
      ),
      contains: {
        description: "Whether the list has an element equal to `value`.",
        diagnosticCorrection: "membership",
        parameters: [any("value")],
        returns: "boolean",
        membership: "one",
      },
      icontains: {
        description:
          "Whether the list has a string element equal to `text`, ignoring letter case and accents.",
        parameters: [string("text")],
        returns: "boolean",
        call: (subject, [text], { clock }) => {
          const needle = foldedText(text as string, clock.work);
          return (subject as readonly FilterValue[]).some((value) => {
            if (typeof value !== "string") return false;
            clock.work?.charge(comparisonWork(value, needle));
            return foldedText(value, clock.work) === needle;
          });
        },
      },
      containsAny: {
        description:
          "Whether the list has an element equal to at least one of the values, or of the elements of a single list argument.",
        parameters: NONE,
        rest: any("values"),
        returns: "boolean",
        membership: "some",
      },
      containsAll: {
        description:
          "Whether the list has an element equal to each of the values, or to each element of a single list argument.",
        parameters: NONE,
        rest: any("values"),
        returns: "boolean",
        membership: "every",
      },
      flat: {
        description:
          "The list with each element that is a list replaced by its elements, one level deep.",
        parameters: NONE,
        returns: "list",
        call: (subject, _args, { clock }) => {
          const list = subject as readonly FilterValue[];
          let count = 0;
          for (const value of list) {
            const size = isList(value) ? value.length : 1;
            clock.work?.charge(size * WORK_UNITS.listElement);
            count += size;
          }
          clock.work?.memory?.charge("list", count);
          const result: FilterValue[] = [];
          result.length = count;
          let index = 0;
          for (const value of list) {
            if (isList(value)) {
              for (const child of value) result[index++] = child;
            } else result[index++] = value;
          }
          return result;
        },
      },
      join: {
        description:
          "The elements of the list as text joined by `separator`, with null as the empty text.",
        parameters: [string("separator")],
        returns: "string",
        call: (subject, [separator], { clock }) =>
          joinText(
            subject as readonly FilterValue[],
            { separator: separator as string, callee: "join" },
            clock.work,
          ),
      },
      reverse: {
        description: "The list with its elements in reverse order.",
        parameters: NONE,
        returns: "list",
        call: (subject, _args, { clock }) => {
          const list = subject as readonly FilterValue[];
          clock.work?.charge(list.length * WORK_UNITS.listElement);
          clock.work?.memory?.charge("list", list.length);
          return list.toReversed();
        },
      },
      slice: {
        description:
          "The elements of the list from index `start` up to, not including, `end`; a negative index counts from the end.",
        parameters: [number("start")],
        optional: [number("end")],
        returns: "list",
        call: (subject, [start, end], { clock }) => {
          const list = subject as readonly FilterValue[];
          clock.work?.charge(list.length * WORK_UNITS.listElement);
          clock.work?.memory?.charge(
            "list",
            sliceLength(
              list.length,
              start as number,
              end as number | undefined,
            ),
          );
          return list.slice(start as number, end as number | undefined);
        },
      },
      sort: {
        description:
          "The list in ascending order: numbers by value, texts in the ZotLit Query collation, dates by their start, false before true, and elements of different types grouped by type.",
        parameters: NONE,
        returns: "list",
        call: (subject, _args, context) => {
          const list = subject as readonly FilterValue[];
          context.clock.work?.charge(list.length * WORK_UNITS.listElement);
          context.clock.work?.memory?.charge("list", 2 * list.length);
          return list.toSorted((a, b) => sortOrder(a, b, context));
        },
      },
      unique: {
        incremental: true,
        description:
          "The list with only the first of each group of equal elements.",
        parameters: NONE,
        returns: "list",
        call: unique,
      },
      filter: elementMethod({
        description:
          "The elements of the list for which the expression, with `value` and `index` bound, is truthy.",
        returns: "list",
        scope: ["value", "index"],
      }),
      map: elementMethod({
        description:
          "The list of the results of the expression for each element, with `value` and `index` bound.",
        returns: "list",
        scope: ["value", "index"],
      }),
      reduce: elementMethod({
        description:
          "The result of the expression run on each element in turn, with `value`, `index`, and `acc` bound, where `acc` is the previous result, starting from `initial`.",
        returns: null,
        scope: ["value", "index", "acc"],
        after: any("initial"),
      }),
      named: {
        incremental: true,
        description:
          'Whether the list has a name with each word of one of `names`, in any order and with no letter case and no accents as the search compares words, such as `creators.named("Posner")`; a value in Chinese, Japanese or Korean script also finds the name with no space, family part first or given part first.',
        parameters: NONE,
        rest: searched("names", "folded"),
        returns: "boolean",
        call: (subject, names, context) =>
          named(
            subject as readonly FilterValue[],
            names as readonly string[],
            context,
          ),
      },
      within: {
        description:
          "Whether the list of Collection paths holds the Collection at `path` or a Collection below it.",
        parameters: [string("path")],
        returns: "boolean",
        call: (subject, [path], { clock, chargeRescan }) => {
          clock.work?.memory?.charge("text", (path as string).length + 1);
          const below = `${path as string}/`;
          return (subject as readonly FilterValue[]).some((element) => {
            if (typeof element !== "string") return false;
            clock.work?.charge(comparisonWork(element, below));
            if (element.length >= below.length) chargeRescan(below);
            return element === path || element.startsWith(below);
          });
        },
      },
    }),
    date: functions("date")({
      isEmpty: isEmpty(() => false, "False: a date is never empty."),
      date: {
        description:
          "The calendar day of a timestamp in the query time zone, or a calendar date unchanged.",
        parameters: NONE,
        returns: "date",
        call: (subject, _args, { clock }) =>
          dateOnly(subject as DateValue, clock),
      },
      time: {
        description:
          "The time of day of the date in the query time zone, as `HH:MM:SS` text.",
        parameters: NONE,
        returns: "string",
        call: (subject, _args, { clock }) =>
          timeOfDay(subject as DateValue, clock),
      },
      format: {
        description:
          "The date as text, with the tokens `YYYY`, `MM`, `DD`, `HH`, `mm`, and `ss` of `pattern` replaced by its parts in the query time zone.",
        parameters: [string("pattern")],
        returns: "string",
        call: (subject, [pattern], { clock }) =>
          formatDate(subject as DateValue, pattern as string, clock),
      },
      relative: {
        description:
          "The date as text relative to the Query Clock, such as `3 days ago` or `in 2 hours`.",
        parameters: NONE,
        returns: "string",
        call: (subject, _args, { clock }) =>
          relativeDate(subject as DateValue, clock),
      },
    }),
    duration: functions("duration")({}),
    regexp: functions("regexp")({
      matches: {
        description:
          "Whether the regexp matches somewhere in `text`, or at its start for a regexp with the `y` flag.",
        parameters: [string("text")],
        returns: "boolean",
        call: (subject, [text], { clock }) => {
          const { regexp } = subject as RegexpValue;
          regexp.lastIndex = 0;
          return meteredSearches(clock.work, () => regexp.test(text as string));
        },
      },
    }),
    error: functions("error")({}),
  };

export const VALUE_TYPES = Object.keys(METHODS) as FilterValueType[];

const TYPE_NAMES = ["any", ...VALUE_TYPES];

const ANY_METHODS: Registry<FunctionDefinition> = functions("any")({
  toString: {
    description: "The value as text.",
    parameters: NONE,
    returns: "string",
    call: (subject, _args, { clock }) => toText(subject, clock.work),
  } satisfies FunctionEntry,
  isType: {
    description:
      "Whether the value has the named value type; `any` names every type.",
    parameters: [{ name: "type", type: "string", values: TYPE_NAMES }],
    returns: "boolean",
    call: (subject, [type]) => type === "any" || type === typeOf(subject),
  },
  isTruthy: {
    description:
      "Whether the value is truthy: false for null, false, 0, the empty text, the empty list, an empty duration, and an Error Value.",
    parameters: NONE,
    returns: "boolean",
    call: (subject) => truthy(subject),
  },
});

const length = (description: string): Omit<PropertyDefinition, "rateKey"> => ({
  description,
  returns: "number",
  read: (subject) => (subject as string | readonly FilterValue[]).length,
});

const datePartProperty = (
  part: Parameters<typeof datePart>[1],
  description: string,
): Omit<PropertyDefinition, "rateKey"> => ({
  description,
  returns: "number",
  read: (subject, clock) => datePart(subject as DateValue, part, clock),
});

const PROPERTIES: Readonly<
  Record<FilterValueType, Registry<PropertyDefinition>>
> = {
  null: properties("null")({}),
  boolean: properties("boolean")({}),
  record: properties("record")({}),
  number: properties("number")({}),
  string: properties("string")({
    length: length("The number of UTF-16 code units in the text."),
  }),
  list: properties("list")({
    length: length("The number of elements in the list."),
  }),
  date: properties("date")({
    year: datePartProperty(
      "year",
      "The year of the date, in the query time zone for a timestamp.",
    ),
    month: datePartProperty(
      "month",
      "The month of the date from 1 to 12, in the query time zone for a timestamp, or null for a date of only a year.",
    ),
    day: datePartProperty(
      "day",
      "The day of the month of the date, in the query time zone for a timestamp, or null for a date without a day.",
    ),
    hour: datePartProperty(
      "hour",
      "The hour of the date from 0 to 23 in the query time zone, 0 for a calendar date.",
    ),
    minute: datePartProperty(
      "minute",
      "The minute of the date in the query time zone, 0 for a calendar date.",
    ),
    second: datePartProperty(
      "second",
      "The second of the date in the query time zone, 0 for a calendar date.",
    ),
    millisecond: datePartProperty(
      "millisecond",
      "The millisecond of the date in the query time zone, 0 for a calendar date.",
    ),
    timestamp: datePartProperty(
      "timestamp",
      "The Unix time in milliseconds of a timestamp, or of the start of a calendar date in the query time zone.",
    ),
  }),
  duration: properties("duration")({}),
  error: properties("error")({}),
  regexp: properties("regexp")({}),
};

export function methodOf(
  type: FilterValueType,
  name: string,
): FunctionDefinition | undefined {
  return METHODS[type].get(name) ?? ANY_METHODS.get(name);
}

export function propertyOf(
  type: FilterValueType,
  name: string,
): PropertyDefinition | undefined {
  return PROPERTIES[type].get(name);
}

export const GLOBAL_FUNCTION_NAMES: readonly string[] = [
  "if",
  ...GLOBAL_FUNCTIONS.keys(),
];

export const METHOD_NAMES: readonly string[] = [
  ...new Set([
    ...ANY_METHODS.keys(),
    ...VALUE_TYPES.flatMap((type) => [...METHODS[type].keys()]),
  ]),
];

export const PROPERTY_NAMES: readonly string[] = [
  ...new Set(VALUE_TYPES.flatMap((type) => [...PROPERTIES[type].keys()])),
];

export const METHOD_ENTRIES: readonly (readonly [
  FilterValueType | "any",
  string,
  FunctionDefinition,
])[] = [
  ...[...ANY_METHODS].map(([name, method]) => ["any", name, method] as const),
  ...VALUE_TYPES.flatMap((type) =>
    [...METHODS[type]].map(([name, method]) => [type, name, method] as const),
  ),
];

export const PROPERTY_ENTRIES: readonly (readonly [
  FilterValueType,
  string,
  PropertyDefinition,
])[] = VALUE_TYPES.flatMap((type) =>
  [...PROPERTIES[type]].map(
    ([name, property]) => [type, name, property] as const,
  ),
);

export function invoke(
  definition: FunctionDefinition,
  {
    name,
    subject,
    args,
  }: {
    readonly name: string;
    readonly subject: FilterValue;
    readonly args: readonly FilterValue[];
  },
  clock: QueryClock,
): FilterValue {
  const incremental =
    definition.incremental || definition.membership !== undefined;
  const reads: FilterValue[] = incremental ? [] : [subject];
  const searched: FilterValue[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (isError(arg)) return arg;
    const parameter = parameterAt(definition, index);
    if (incremental && !parameter?.search) {
      clock.work?.charge(WORK_UNITS.listElement);
      continue;
    }
    const target = parameter?.search ? searched : reads;
    clock.work?.charge(WORK_UNITS.listElement);
    target.push(arg);
  }
  const result = chargedCall(
    clock,
    { rateKey: definition.rateKey, reads, searched },
    (context) => checkedCall(definition, { name, subject, args }, context),
  );
  if (typeof result === "string" && result.length > MAX_TEXT_LENGTH)
    return textTooLong(name, Math.max(0, args.length - 1));
  return typeof result === "number" ? finite(result, name) : result;
}

function checkedCall(
  definition: FunctionDefinition,
  {
    name,
    subject,
    args,
  }: {
    readonly name: string;
    readonly subject: FilterValue;
    readonly args: readonly FilterValue[];
  },
  context: CallContext,
): FilterValue {
  for (let index = 0; index < args.length; index++) {
    const value = args[index]!;
    if (index > 0 && index % 8 === 0) context.clock.work?.charge(0);
    const parameter = parameterAt(definition, index);
    if (!parameter) return null;
    if (value === null) {
      if (takesType(parameter, "null")) continue;
      return null;
    }
    if (!takesType(parameter, typeOf(value))) {
      context.clock.work?.charge(
        parameterTypes(parameter).length * WORK_UNITS.listElement,
      );
      return errorValue({
        code: "wrong-argument-type",
        callee: name,
        index,
        found: typeOf(value),
        expected: parameterTypes(parameter).map((type) => `a ${type}`),
      });
    }
    if (
      parameter.values &&
      typeof value === "string" &&
      !parameter.values.includes(value)
    ) {
      return outOfRange(name, index, quotedText(value, context.clock.work));
    }
    if (parameter.search !== undefined && typeof value === "string") {
      const searched =
        parameter.search === "folded"
          ? foldedText(value, context.clock.work)
          : value;
      if (searched.length > MAX_SEARCH_TEXT_LENGTH)
        return searchTextTooLong(name, index, parameter.search);
    }
  }
  if (definition.returns === "date" || definition.returns === "duration")
    context.clock.work?.memory?.charge("temporal", 1);
  context.clock.work?.charge(WORK_UNITS.node);
  return definition.call(subject, args, context);
}

export function takesType(
  parameter: FunctionParameter,
  type: FilterValueType,
): boolean {
  if (type === "null" && parameter.nullable) return true;
  return parameterTypes(parameter).some(
    (taken) => taken === "any" || taken === type,
  );
}

export function parameterTypes(
  parameter: FunctionParameter,
): readonly ParameterType[] {
  return typeof parameter.type === "string" ? [parameter.type] : parameter.type;
}

export function parameterAt(
  definition: Pick<FunctionDefinition, "parameters" | "optional" | "rest">,
  index: number,
): FunctionParameter | undefined {
  const { parameters, optional, rest } = definition;
  return parameters[index] ?? optional?.[index - parameters.length] ?? rest;
}
