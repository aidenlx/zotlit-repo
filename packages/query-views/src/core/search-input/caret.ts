import { regex } from "@zotlit/config/regex";
import { readSearch, searchValueParts } from "@zotlit/item-query";
import { searchFold } from "@zotlit/shared/search-fold";
import type { SearchKey, SearchMark } from "@zotlit/shared/search-string";
import {
  parseSearch,
  SEARCH_KEYS,
  searchMarks,
} from "@zotlit/shared/search-string";

interface Span {
  readonly from: number;
  readonly to: number;
}

/** A key that can start at the caret: `from` to `to` is the typed part, after its minus. */
export interface KeyPlace extends Span {
  readonly _tag: "Key";
  readonly typed: string;
  readonly excluded: boolean;
  /** Where the caret is: a blank field, a gap after other text, or a word. */
  readonly at: "blank" | "gap" | "word";
}

/** A value at the caret: `from` to `to` is the whole value with its quotes. */
export interface ValuePlace extends Span {
  readonly _tag: "Value";
  readonly key: SearchKey;
  readonly excluded: boolean;
  /** The value, or the entry of a list. */
  readonly entry: string;
  /** The entry up to the caret. */
  readonly typed: string;
  /** The other entries of a list such as `color:red,blue`, before and after the caret. */
  readonly before: readonly string[];
  readonly after: readonly string[];
  /** The search without this condition, which the counts use; null when it is no search, so the counts are of the whole library. */
  readonly rest: string | null;
}

export type CaretPlace = { readonly _tag: "None" } | KeyPlace | ValuePlace;

const NONE: CaretPlace = { _tag: "None" };
/** A letter at the caret: it makes a condition of a key that has no value yet. */
const PROBE = "0";
const QUOTE = /["“”＂]/u;
const WORD_HEAD = /[^\s\x85(（]*$/u;
const WORD_GOES_ON = /^[^\s\x85)）]/u;
const MINUS = /^[-－]/u;
const EMPTY_PARENTHESES = /[(（]\s*[)）]/gu;
/** The keys whose conditions join as alternatives: `year:2019 year:2020` finds both years. */
const ALTERNATIVE_KEYS: ReadonlySet<SearchKey> = new Set([
  "year",
  "type",
  "color",
]);

const probed = (text: string, caret: number) =>
  text.slice(0, caret) + PROBE + text.slice(caret);

const keyName = (text: string, { from, to }: Span) =>
  text.slice(from, to - 1).toLowerCase() as SearchKey;

interface Part extends Span {
  readonly kind: "condition" | "or" | "other";
  readonly key: SearchKey | null;
  readonly excluded: boolean;
}

/** The conditions, words and ORs of the text, in their order. */
function partsOf(text: string, marks: readonly SearchMark[]): Part[] {
  const conditions = marks.flatMap((mark): Part[] => {
    if (mark.kind !== "key") return [];
    const { from, to } = mark;
    const value = marks.find(
      (other) => other.kind === "value" && other.from === to,
    );
    const holder = marks.find(
      (other) =>
        other.kind === "excluded" && other.from <= from && to <= other.to,
    );
    return [
      {
        from: holder?.from ?? from,
        to: value?.to ?? to,
        kind: "condition",
        key: keyName(text, mark),
        excluded: holder !== undefined,
      },
    ];
  });
  const starts = new Set(conditions.map(({ from }) => from));
  const others = marks.flatMap(({ from, to, kind }): Part[] => {
    if (kind === "or" || kind === "skipped-or")
      return [{ from, to, kind: "or", key: null, excluded: false }];
    const word = kind === "word" || kind === "phrase" || kind === "excluded";
    return word && !starts.has(from)
      ? [{ from, to, kind: "other", key: null, excluded: false }]
      : [];
  });
  return [...conditions, ...others].toSorted((a, b) => a.from - b.from);
}

const blanked = (text: string, parts: readonly Span[]) =>
  parts.reduce(
    (left, { from, to }) =>
      left.slice(0, from) + " ".repeat(to - from) + left.slice(to),
    text,
  );

const OPEN_KEY = regex("^[(（]*[-－]?(?<key>[a-z]+)[:：][)）]*$", "iu");

const isOpenKey = (word: string) => {
  const name = OPEN_KEY.exec(word)?.groups?.key;
  return (
    name !== undefined && SEARCH_KEYS.some((key) => key === searchFold(name))
  );
};

/** The search that the text gives now: a key that has no value yet is left out, and every other part keeps its place. */
export function searchInUse(text: string): string {
  const open = searchMarks(text, SEARCH_KEYS).filter(
    ({ kind, from, to }) =>
      (kind === "word" || kind === "excluded") &&
      isOpenKey(text.slice(from, to)),
  );
  return blanked(text, open);
}

/** The search without the condition at the caret, its alternatives, and each OR beside them. */
function restOf(
  text: string,
  marks: readonly SearchMark[],
  caret: number,
): string | null {
  const parts = partsOf(text, marks);
  const own = parts.find(
    ({ kind, from, to }) => kind === "condition" && from <= caret && caret < to,
  );
  if (!own) return null;
  const joins = ({ key, excluded }: Part) =>
    key === own.key &&
    !excluded &&
    !own.excluded &&
    ALTERNATIVE_KEYS.has(own.key!);
  const gone = new Set<Part>();
  for (const [start, part] of parts.entries()) {
    if (part !== own && !joins(part)) continue;
    gone.add(part);
    for (const step of [-1, 1])
      for (let at = start + step; ; at += 2 * step) {
        const or = parts[at];
        if (or?.kind !== "or") break;
        gone.add(or);
        const next = parts[at + step];
        if (next?.key !== own.key) break;
        gone.add(next);
      }
  }
  const rest = searchInUse(blanked(text, [...gone]))
    .replaceAll(EMPTY_PARENTHESES, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
  return rest === "" || "problem" in readSearch(rest) ? null : rest;
}

function valueAt(
  text: string,
  caret: number,
  marks: readonly SearchMark[],
): ValuePlace | null {
  const value = marks.find(
    ({ kind, from, to }) => kind === "value" && from <= caret && caret < to,
  );
  const mark = marks.find(
    ({ kind, to }) => kind === "key" && to === value?.from,
  );
  if (!value || !mark) return null;
  const { from } = value;
  const to = value.to - PROBE.length;
  if (caret === from && QUOTE.test(text.charAt(caret))) return null;
  const probe = probed(text, caret);
  const key = keyName(probe, mark);
  const start = from + (QUOTE.test(probe.charAt(from)) ? 1 : 0);
  const closed = value.to - 1 > start && QUOTE.test(probe.charAt(value.to - 1));
  const inner = probe.slice(start, value.to - (closed ? 1 : 0));
  const at = caret - start;
  const entries = searchValueParts(key, inner);
  const own = entries.findIndex((entry) => entry.from <= at && at < entry.to);
  const typed = inner.slice(entries[own]?.from ?? 0, at);
  const textOf = (entry: Span) => inner.slice(entry.from, entry.to);
  return {
    _tag: "Value",
    key,
    excluded: marks.some(
      ({ kind, from: start, to: end }) =>
        kind === "excluded" && start <= mark.from && mark.to <= end,
    ),
    from,
    to,
    entry: typed + inner.slice(at + PROBE.length, entries[own]?.to),
    typed,
    before: entries.slice(0, Math.max(own, 0)).map(textOf),
    after: entries.slice(own + 1).map(textOf),
    rest: restOf(probe, marks, caret),
  };
}

/** What a person can complete at the caret of a search text. */
export function caretPlace(text: string, caret: number): CaretPlace {
  const marks = searchMarks(probed(text, caret), SEARCH_KEYS);
  const value = valueAt(text, caret, marks);
  if (value) return value;
  const inWord = marks.some(
    ({ kind, from, to }) =>
      (kind === "word" || kind === "excluded") && from <= caret && caret < to,
  );
  if (!inWord || WORD_GOES_ON.test(text.slice(caret))) return NONE;
  const [head = ""] = WORD_HEAD.exec(text.slice(0, caret)) ?? [];
  if (QUOTE.test(head)) return NONE;
  const excluded = MINUS.test(head);
  const typed = excluded ? head.slice(1) : head;
  return {
    _tag: "Key",
    from: caret - typed.length,
    to: caret,
    typed,
    excluded,
    at: head !== "" ? "word" : text.trim() === "" ? "blank" : "gap",
  };
}

/** The keys that the typed part can become, by the key or by its name in the language of the person. */
export function keysFor(
  { typed }: KeyPlace,
  labels: { readonly [Key in SearchKey]: string },
): readonly SearchKey[] {
  const folded = searchFold(typed);
  return SEARCH_KEYS.filter(
    (key) =>
      key.startsWith(folded) || searchFold(labels[key]).startsWith(folded),
  );
}

/** The text that replaces `from` to `to`, and the caret after it. */
export interface Completed extends Span {
  readonly insert: string;
  readonly caret: number;
  /** True when the condition is complete, so the person goes on after it. */
  readonly done: boolean;
}

/** False for a value that holds a quote mark: the search text has no form for it. */
export const canWrite = (value: string) => !QUOTE.test(value);

/** A value as the search text needs it: in quotes when the parser would read a part of it as something else. */
export function writtenValue(key: SearchKey, value: string): string {
  const { terms, tokens, unsupported } = parseSearch(
    `${key}:${value}`,
    SEARCH_KEYS,
  );
  const [only, ...more] = tokens.flat();
  const plain =
    terms.length === 0 &&
    more.length === 0 &&
    unsupported.length === 0 &&
    only?.text === value;
  return plain || value === "" ? value : `"${value}"`;
}

export function completeKey({ from, to }: KeyPlace, key: SearchKey): Completed {
  const insert = `${key}:`;
  return { from, to, insert, caret: from + insert.length, done: false };
}

/** Writes the values and leaves the caret at their end, so that the person goes on with them. */
export function writeValue(
  { key, from, to }: ValuePlace,
  values: readonly string[],
): Completed {
  const insert = writtenValue(key, values.join(","));
  return { from, to, insert, caret: from + insert.length, done: false };
}

/** Writes the values and puts the caret after one space, ready for the next word. */
export function completeValue(
  text: string,
  place: ValuePlace,
  values: readonly string[],
): Completed {
  const { from, to, insert: written, caret } = writeValue(place, values);
  const next = text.slice(to);
  const closes = /^[)）]/u.test(next);
  return {
    from,
    to,
    insert: closes || /^\s/u.test(next) ? written : `${written} `,
    caret: caret + (closes ? 0 : 1),
    done: true,
  };
}
