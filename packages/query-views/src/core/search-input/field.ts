import type { QuerySearch } from "@zotlit/item-query";
import { searchValueParts } from "@zotlit/item-query";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  SearchKey,
  SearchMark,
  SearchMarkKind,
  SearchTerm,
} from "@zotlit/shared/search-string";
import { SEARCH_KEYS, searchMarks } from "@zotlit/shared/search-string";

import type { FaultLine, FaultView } from "./fault.ts";
import { faultLine, faultSpan, faultText } from "./fault.ts";

export interface SearchReading {
  readonly text: string;
  readonly search: QuerySearch;
}

type Condition = QuerySearch["conditions"][number][number];

export type FieldMarkKind =
  | Exclude<SearchMarkKind, "unsupported">
  | "unknown"
  | "fault";

export interface FieldMark {
  readonly from: number;
  readonly to: number;
  readonly kind: FieldMarkKind;
}

type Alternative = Pick<SearchTerm, "text" | "quoted">;

/** A group of alternatives that the engine read: the values of a key, or words when the key is null. */
interface ReadingGroup {
  readonly key: SearchKey | null;
  readonly alternatives: readonly Alternative[];
}

export type StatusLine =
  | { readonly kind: "fault"; readonly fault: FaultLine }
  | {
      readonly kind: "unknown";
      readonly key: UnknownKey;
      readonly value: string;
    }
  /** The count of the unknown values that have no line of their own. */
  | { readonly kind: "unknown-more"; readonly count: number }
  | { readonly kind: "hint"; readonly hint: QuerySearch["hints"][number] }
  | { readonly kind: "reading"; readonly groups: readonly ReadingGroup[] };

export type Status =
  | { readonly _tag: "Pending" }
  | { readonly _tag: "Shown"; readonly lines: readonly StatusLine[] };

export interface SearchField {
  readonly answerMarks: readonly FieldMark[];
  readonly status: Status;
  readonly invalid: boolean;
}

interface ValuePart extends Pick<Condition, "key" | "value" | "excluded"> {
  readonly from: number;
  readonly to: number;
}

const QUOTE = /["“”＂]/u;

export const textMarks = (text: string): FieldMark[] =>
  searchMarks(text, SEARCH_KEYS).flatMap(({ from, to, kind }) =>
    kind === "unsupported" ? [] : [{ from, to, kind }],
  );

function valueParts(text: string, marks: readonly SearchMark[]): ValuePart[] {
  const holds = (outer: SearchMark, inner: SearchMark) =>
    outer.from <= inner.from && inner.to <= outer.to;
  return marks.flatMap((key) => {
    const value = marks.find(
      (mark) => mark.kind === "value" && mark.from === key.to,
    );
    if (key.kind !== "key" || value === undefined) return [];
    const name = text.slice(key.from, key.to - 1).toLowerCase() as SearchKey;
    const excluded = marks.some(
      (mark) => mark.kind === "excluded" && holds(mark, key),
    );
    const written = text.slice(value.from, value.to);
    const quoted = QUOTE.test(written.charAt(0));
    const body = quoted ? written.slice(1) : written;
    const inner =
      quoted && QUOTE.test(body.slice(-1)) ? body.slice(0, -1) : body;
    const start = value.from + (quoted ? 1 : 0);
    return searchValueParts(name, inner).map(({ from, to }) => ({
      key: name,
      excluded,
      value: inner.slice(from, to),
      from: start + from,
      to: start + to,
    }));
  });
}

export const KEY_LABELS: { readonly [Key in SearchKey]: () => string } = {
  tag: m.search_input_key_tag,
  author: m.search_input_key_author,
  year: m.search_input_key_year,
  type: m.search_input_key_type,
  collection: m.search_input_key_collection,
  color: m.search_input_key_color,
};

/** A year is never unknown: a value that is not a year is an error of the search. */
type UnknownKey = Exclude<SearchKey, "year">;

const UNKNOWN: {
  readonly [Key in UnknownKey]: (input: { value: string }) => string;
} = {
  tag: m.search_input_unknown_tag,
  author: m.search_input_unknown_author,
  collection: m.search_input_unknown_collection,
  type: m.search_input_unknown_type,
  color: m.search_input_unknown_color,
};

const UNKNOWN_LINES = 3;

function unknownLines(unknown: readonly ValuePart[]): StatusLine[] {
  const lines = unknown.flatMap(({ key, value }): StatusLine[] =>
    key === "year" ? [] : [{ kind: "unknown", key, value }],
  );
  const count = lines.length - UNKNOWN_LINES;
  return [
    ...lines.slice(0, UNKNOWN_LINES),
    ...(count > 0 ? [{ kind: "unknown-more" as const, count }] : []),
  ];
}

const HINTS = {
  AND: m.search_input_hint_and,
  "&&": m.search_input_hint_and_symbol,
  NOT: m.search_input_hint_not,
  "|": m.search_input_hint_or,
  "||": m.search_input_hint_or,
} as const;

/** The alternatives of a group, each said once: `type:thesis type:thesis` reads one item type. */
const eachOnce = (parts: readonly Alternative[]): readonly Alternative[] =>
  parts
    .filter(
      ({ text, quoted }, at) =>
        parts.findIndex(
          (part) => part.text === text && part.quoted === quoted,
        ) === at,
    )
    .map(({ text, quoted }) => ({ text, quoted }));

function groupText({ key, alternatives }: ReadingGroup): string {
  const values = alternatives
    .map(({ text, quoted }) =>
      quoted ? m.search_input_phrase({ text }) : text,
    )
    .reduce((before, after) => m.search_input_or({ before, after }));
  return m.search_input_group({
    group:
      key === null
        ? values
        : m.search_input_condition({ key: KEY_LABELS[key](), values }),
  });
}

export function lineText(line: StatusLine): string {
  switch (line.kind) {
    case "fault":
      return faultText(line.fault);
    case "unknown":
      return UNKNOWN[line.key]({ value: line.value });
    case "unknown-more":
      return m.search_input_unknown_more({ count: line.count });
    case "hint":
      return line.hint.kind === "skipped"
        ? m.search_input_hint_skipped()
        : HINTS[line.hint.text]({ operator: line.hint.text });
    case "reading":
      return m.search_input_reading({
        groups: line.groups
          .map(groupText)
          .reduce((before, after) => m.search_input_and({ before, after })),
      });
  }
}

const OPENING = new Set(["(", "（"]);
const CLOSING = new Set([")", "）"]);

/** True while a parenthesis of the text has no closing one after it, as while a person types a group. */
function openParenthesis(text: string): boolean {
  let open = 0;
  for (const char of text)
    if (OPENING.has(char)) open++;
    else if (CLOSING.has(char) && open > 0) open--;
  return open > 0;
}

const placeOf = (places: readonly (number | undefined)[]) =>
  Math.min(...places.map((at) => at ?? Number.POSITIVE_INFINITY));

/** The text of the field, read: its marks and the values of its conditions. */
interface FieldText {
  readonly text: string;
  readonly marks: readonly SearchMark[];
  readonly values: readonly ValuePart[];
}

/** The groups of more than one alternative that the engine read, words and conditions, each placed at its first part in the text. */
function readingGroups(
  { text, marks, values }: FieldText,
  search: QuerySearch,
): ReadingGroup[] {
  const words = marks.flatMap(({ from, to, kind }) => {
    if (kind !== "word" && kind !== "phrase") return [];
    const written = text.slice(from, to);
    return [{ from, text: kind === "phrase" ? written.slice(1, -1) : written }];
  });
  const wordGroups = search.terms.map((group) => ({
    at: placeOf(
      group.map((term) => words.find((word) => word.text === term.text)?.from),
    ),
    key: null,
    alternatives: eachOnce(group),
  }));
  const conditionGroups = search.conditions.map((group) => ({
    at: placeOf(
      group.map(
        ({ key, value, excluded }) =>
          values.find(
            (part) =>
              part.key === key &&
              part.value === value &&
              part.excluded === excluded,
          )?.from,
      ),
    ),
    key: group[0].key,
    alternatives: eachOnce(
      group.map(({ value }) => ({ text: value, quoted: false })),
    ),
  }));
  return [...wordGroups, ...conditionGroups]
    .filter(({ alternatives }) => alternatives.length > 1)
    .toSorted((a, b) => a.at - b.at)
    .map(({ key, alternatives }) => ({ key, alternatives }));
}

function readingLines(field: FieldText, search: QuerySearch): StatusLine[] {
  if (openParenthesis(field.text)) return [];
  const groups = readingGroups(field, search);
  return groups.length === 0 ? [] : [{ kind: "reading", groups }];
}

function answerLines(
  field: FieldText,
  search: QuerySearch,
  unknown: readonly ValuePart[],
): StatusLine[] {
  return [
    ...unknownLines(unknown),
    ...search.hints.map((hint): StatusLine => ({ kind: "hint", hint })),
    ...readingLines(field, search),
  ];
}

export function searchField(
  text: string,
  reading: SearchReading | null,
  view: FaultView,
): SearchField {
  const search = reading?.text === text ? reading.search : null;
  const marks = searchMarks(text, SEARCH_KEYS);
  const unknownConditions =
    search?.conditions
      .flat()
      .filter((condition) => condition.unknown === true) ?? [];
  const values = valueParts(text, marks);
  const unknown = values.filter((part) =>
    unknownConditions.some(
      ({ key, value, excluded }) =>
        key === part.key && value === part.value && excluded === part.excluded,
    ),
  );
  const fault = view._tag === "Shown" ? view.fault : null;
  const span = fault && faultSpan(fault);
  return {
    answerMarks: [
      ...unknown.map(({ from, to }): FieldMark => ({
        from,
        to,
        kind: "unknown",
      })),
      ...(span ? [{ ...span, kind: "fault" as const }] : []),
    ],
    status:
      text.trim() === ""
        ? { _tag: "Shown", lines: [] }
        : fault
          ? {
              _tag: "Shown",
              lines: [{ kind: "fault", fault: faultLine(fault) }],
            }
          : view._tag === "Waiting" || search === null
            ? { _tag: "Pending" }
            : {
                _tag: "Shown",
                lines: answerLines({ text, marks, values }, search, unknown),
              },
    invalid: fault !== null,
  };
}
