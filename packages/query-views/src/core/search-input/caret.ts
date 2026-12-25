import { readSearch, searchValueParts } from "@zotlit/item-query";
import { searchFold } from "@zotlit/shared/search-fold";
import type { SearchKey } from "@zotlit/shared/search-string";
import {
  parseSearch,
  SEARCH_KEYS,
  searchKeyName,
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

const keyName = (text: string, { from, to }: Span) =>
  searchKeyName(text.slice(from, to - 1)) as SearchKey;

/** A key of the text with its value; an open key has no value that the search can read. */
interface KeyPart extends Span {
  readonly kind: "condition" | "open";
  readonly key: SearchKey;
  readonly value: Span;
  readonly excluded: boolean;
}

type Part = KeyPart | (Span & { readonly kind: "or" | "other" });

const hasKey = (part: Part | undefined): part is KeyPart =>
  part?.kind === "condition" || part?.kind === "open";

function partsOf(text: string): Part[] {
  const marks = searchMarks(text, SEARCH_KEYS);
  const conditions = marks.flatMap((mark): KeyPart[] => {
    const { from, to, openKey } = mark;
    if (openKey) {
      const { key, value, excluded } = openKey;
      return [
        { from, to, kind: "open", key: keyName(text, key), value, excluded },
      ];
    }
    const value = marks.find(
      (other) => other.kind === "value" && other.from === to,
    );
    if (mark.kind !== "key" || !value) return [];
    const holder = marks.find(
      (other) =>
        other.kind === "excluded" && other.from <= from && to <= other.to,
    );
    return [
      {
        from: holder?.from ?? from,
        to: value.to,
        kind: "condition",
        key: keyName(text, mark),
        value,
        excluded: holder !== undefined,
      },
    ];
  });
  const starts = new Set(conditions.map(({ from }) => from));
  const others = marks.flatMap(({ from, to, kind }): Part[] => {
    if (kind === "or" || kind === "skipped-or")
      return [{ from, to, kind: "or" }];
    const word = kind === "word" || kind === "phrase" || kind === "excluded";
    return word && !starts.has(from) ? [{ from, to, kind: "other" }] : [];
  });
  return [...conditions, ...others].toSorted((a, b) => a.from - b.from);
}

const blanked = (text: string, parts: readonly Span[]) =>
  parts.reduce(
    (left, { from, to }) =>
      left.slice(0, from) + " ".repeat(to - from) + left.slice(to),
    text,
  );

const isEmpty = ({ from, to }: Span) => from === to;

/** The text without each key that has nothing after it, which the parser reads as a word. Spaces take its place, so the other parts keep their offsets. */
export function searchInUse(text: string): string {
  return blanked(
    text,
    searchMarks(text, SEARCH_KEYS).filter(
      ({ openKey }) => openKey && isEmpty(openKey.value),
    ),
  );
}

/** The search without the condition at the caret, its alternatives, each OR beside them, and each key with nothing after it. */
function restOf(
  text: string,
  parts: readonly Part[],
  own: KeyPart,
): string | null {
  const joins = (part: Part) =>
    part.kind === "condition" &&
    part.key === own.key &&
    !part.excluded &&
    !own.excluded &&
    ALTERNATIVE_KEYS.has(own.key);
  const gone = new Set<Part>(
    parts.filter((part) => part.kind === "open" && isEmpty(part.value)),
  );
  for (const [start, part] of parts.entries()) {
    if (part !== own && !joins(part)) continue;
    gone.add(part);
    for (const step of [-1, 1])
      for (let at = start + step; ; at += 2 * step) {
        const or = parts[at];
        if (or?.kind !== "or") break;
        gone.add(or);
        const next = parts[at + step];
        if (!hasKey(next) || next.key !== own.key) break;
        gone.add(next);
      }
  }
  const rest = blanked(text, [...gone])
    .replaceAll(EMPTY_PARENTHESES, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
  return rest === "" || "problem" in readSearch(rest) ? null : rest;
}

function valueAt(
  text: string,
  caret: number,
  parts: readonly Part[],
): ValuePlace | null {
  const own = parts.find(
    (part): part is KeyPart =>
      hasKey(part) && part.value.from <= caret && caret <= part.value.to,
  );
  if (!own) return null;
  const { key, excluded, value } = own;
  const { from, to } = value;
  const quoted = QUOTE.test(text.slice(from, to).charAt(0));
  if (quoted && caret === from) return null;
  const start = from + (quoted ? 1 : 0);
  const closed = quoted && to > start && QUOTE.test(text.charAt(to - 1));
  if (closed && caret === to) return null;
  const inner = text.slice(start, closed ? to - 1 : to);
  const at = caret - start;
  const entries = searchValueParts(key, inner);
  const entry = entries.find((each) => each.from <= at && at <= each.to) ?? {
    from: at,
    to: at,
  };
  const textOf = (each: Span) => inner.slice(each.from, each.to);
  return {
    _tag: "Value",
    key,
    excluded,
    from,
    to,
    entry: textOf(entry),
    typed: inner.slice(entry.from, at),
    before: entries.filter((each) => each.to < entry.from).map(textOf),
    after: entries.filter((each) => each.from > entry.to).map(textOf),
    rest: restOf(text, parts, own),
  };
}

/** True in a phrase, one with no closing quote too. Each quote opens or closes one. */
const inQuotes = (text: string, caret: number) =>
  text.slice(0, caret).split(QUOTE).length % 2 === 0;

export function caretPlace(text: string, caret: number): CaretPlace {
  const value = valueAt(text, caret, partsOf(text));
  if (value) return value;
  if (inQuotes(text, caret) || WORD_GOES_ON.test(text.slice(caret)))
    return NONE;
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
