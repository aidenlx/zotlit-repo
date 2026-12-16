import type { QuerySearch } from "@zotlit/item-query";
import { searchValueParts } from "@zotlit/item-query";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  SearchKey,
  SearchMark,
  SearchMarkKind,
  SearchOrGroup,
  SearchTerm,
} from "@zotlit/shared/search-string";
import {
  SEARCH_KEYS,
  searchMarks,
  searchOrGroups,
} from "@zotlit/shared/search-string";

import type { FaultView } from "./fault.ts";
import { faultSpan, faultText } from "./fault.ts";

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

export type StatusLine =
  | { readonly kind: "fault"; readonly text: string }
  | { readonly kind: "unknown"; readonly text: string }
  | { readonly kind: "hint"; readonly text: string }
  | { readonly kind: "reading"; readonly text: string };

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

const KEY_LABELS: { readonly [Key in SearchKey]: () => string } = {
  tag: m.search_input_key_tag,
  author: m.search_input_key_author,
  year: m.search_input_key_year,
  type: m.search_input_key_type,
  collection: m.search_input_key_collection,
  color: m.search_input_key_color,
};

/** A year is never unknown: a value that is not a year is an error of the search. */
const UNKNOWN: {
  readonly [Key in Exclude<SearchKey, "year">]: (input: {
    value: string;
  }) => string;
} = {
  tag: m.search_input_unknown_tag,
  author: m.search_input_unknown_author,
  collection: m.search_input_unknown_collection,
  type: m.search_input_unknown_type,
  color: m.search_input_unknown_color,
};

const UNKNOWN_LINES = 3;

function unknownLines(unknown: readonly ValuePart[]): StatusLine[] {
  const said = unknown.flatMap(({ key, value }) =>
    key === "year" ? [] : [UNKNOWN[key]({ value })],
  );
  const more = said.length - UNKNOWN_LINES;
  return [
    ...said.slice(0, UNKNOWN_LINES),
    ...(more > 0 ? [m.search_input_unknown_more({ count: more })] : []),
  ].map((text) => ({ kind: "unknown", text }));
}

const HINTS = {
  AND: m.search_input_hint_and,
  "&&": m.search_input_hint_and_symbol,
  NOT: m.search_input_hint_not,
  "|": m.search_input_hint_or,
  "||": m.search_input_hint_or,
} as const;

const either = (parts: readonly string[]) =>
  parts.reduce((before, after) => m.search_input_or({ before, after }));

const termText = ({ text, quoted }: SearchTerm) =>
  quoted ? m.search_input_phrase({ text }) : text;

const groupText = (group: SearchOrGroup<SearchKey>) =>
  m.search_input_group({
    group:
      "words" in group
        ? either(group.words.map(termText))
        : m.search_input_condition({
            key: KEY_LABELS[group.tokens[0].name](),
            values: either(
              group.tokens.flatMap(({ name, text }) =>
                searchValueParts(name, text).map(({ from, to }) =>
                  text.slice(from, to),
                ),
              ),
            ),
          }),
  });

function readingLines(text: string): StatusLine[] {
  const groups = searchOrGroups(text, SEARCH_KEYS).map(groupText);
  return groups.length === 0
    ? []
    : [
        {
          kind: "reading",
          text: m.search_input_reading({
            groups: groups.reduce((before, after) =>
              m.search_input_and({ before, after }),
            ),
          }),
        },
      ];
}

function answerLines(
  text: string,
  unknown: readonly ValuePart[],
  search: QuerySearch,
): StatusLine[] {
  return [
    ...unknownLines(unknown),
    ...search.hints.map((hint): StatusLine => ({
      kind: "hint",
      text:
        hint.kind === "skipped"
          ? m.search_input_hint_skipped()
          : HINTS[hint.text]({ operator: hint.text }),
    })),
    ...readingLines(text),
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
  const unknown = valueParts(text, marks).filter((part) =>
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
              lines: [{ kind: "fault", text: faultText(fault) }],
            }
          : view._tag === "Waiting" || search === null
            ? { _tag: "Pending" }
            : { _tag: "Shown", lines: answerLines(text, unknown, search) },
    invalid: fault !== null,
  };
}
