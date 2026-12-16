import type { QuerySearch } from "@zotlit/item-query";
import { searchValueParts } from "@zotlit/item-query";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  SearchGroup,
  SearchKey,
  SearchMark,
  SearchMarkKind,
  SearchTerm,
} from "@zotlit/shared/search-string";
import { SEARCH_KEYS, searchMarks } from "@zotlit/shared/search-string";

import type { FaultView } from "./fault.ts";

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

const UNKNOWN: Partial<
  Record<SearchKey, (input: { value: string }) => string>
> = {
  tag: m.search_input_unknown_tag,
  collection: m.search_input_unknown_collection,
  type: m.search_input_unknown_type,
  color: m.search_input_unknown_color,
};

const HINTS = {
  AND: m.search_input_hint_and,
  "&&": m.search_input_hint_and,
  NOT: m.search_input_hint_not,
  "|": m.search_input_hint_or,
  "||": m.search_input_hint_or,
} as const;

const either = (parts: readonly string[]) =>
  parts.reduce((before, after) => m.search_input_or({ before, after }));

const excludedOr = (excluded: boolean, term: string) =>
  excluded ? m.search_input_not({ term }) : term;

const termText = ({ text, quoted, excluded }: SearchTerm) =>
  excludedOr(excluded, quoted ? m.search_input_phrase({ text }) : text);

const conditionText = (group: SearchGroup<Condition>) =>
  excludedOr(
    group[0].excluded,
    m.search_input_condition({
      key: KEY_LABELS[group[0].key](),
      values: either(group.map(({ value }) => value)),
    }),
  );

function readingText({ terms, conditions }: QuerySearch): string {
  const groups = [
    ...conditions.map(conditionText),
    ...terms.map((group) => either(group.map(termText))),
  ];
  const last = groups.pop() ?? "";
  const joined =
    groups.length === 0
      ? last
      : m.search_input_and_last({
          before: groups.reduce((before, after) =>
            m.search_input_and({ before, after }),
          ),
          after: last,
        });
  return m.search_input_reading({ groups: joined });
}

function answerLines(
  marks: readonly SearchMark[],
  unknown: readonly ValuePart[],
  search: QuerySearch,
): StatusLine[] {
  const [first] = unknown;
  const said = first && UNKNOWN[first.key]?.({ value: first.value });
  return [
    ...(said === undefined ? [] : [{ kind: "unknown" as const, text: said }]),
    ...search.hints.map((hint): StatusLine => ({
      kind: "hint",
      text:
        hint.kind === "skipped"
          ? m.search_input_hint_skipped()
          : HINTS[hint.text]({ operator: hint.text }),
    })),
    ...(marks.some(({ kind }) => kind === "or" || kind === "parenthesis")
      ? [{ kind: "reading" as const, text: readingText(search) }]
      : []),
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
  return {
    answerMarks: [
      ...unknown.map(({ from, to }): FieldMark => ({
        from,
        to,
        kind: "unknown",
      })),
      ...(fault?.span ? [{ ...fault.span, kind: "fault" as const }] : []),
    ],
    status:
      text.trim() === ""
        ? { _tag: "Shown", lines: [] }
        : fault
          ? {
              _tag: "Shown",
              lines: [
                { kind: "fault", text: `${fault.message} ${fault.hint}` },
              ],
            }
          : view._tag === "Waiting" || search === null
            ? { _tag: "Pending" }
            : { _tag: "Shown", lines: answerLines(marks, unknown, search) },
    invalid: fault !== null,
  };
}
