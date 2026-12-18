import { SEARCH_COLOR_NAMES } from "@zotlit/item-query";
import type { QuerySearch, SearchIndexCoverage } from "@zotlit/item-query";
import type { SearchKey } from "@zotlit/shared/search-string";
import type { DecodedQuery } from "@zotlit/zotero-reads/contract/query-codec.ts";
import { ITEM_TYPES } from "@zotlit/zotero-types/item-types";

import type { Advice, Correction } from "./advice.ts";
import { advice } from "./advice.ts";
import { CLI_DATASETS } from "./datasets.ts";
import type { Rendered, Reply } from "./render.ts";
import { problem, render, quote } from "./render.ts";
import { searchCut } from "./search-cut.ts";

export const SEARCH_WARNING_HINTS = {
  "search-incomplete":
    "An index did not give each match of the search: narrow the search, or run the same call again later, as the hint of the warning says. Do not report that nothing was found while this warning is in the answer.",
  "unknown-search-value":
    "Use a value that a Target Library has: list tags and collections with zotlit:query-values, list authors as zotlit:query-guide topic=search tells, or take a type or a color from expected.",
  "search-hint":
    "Write OR in capitals between two words, and - before a word to exclude it; write each other operator in the filter.",
} as const satisfies Record<string, string>;

export type SearchWarningCode = keyof typeof SEARCH_WARNING_HINTS;

export const INDEX_BUILD_WAIT = "30 seconds";

type Condition = QuerySearch["conditions"][number][number];
type Term = QuerySearch["terms"][number][number];
type Hint = QuerySearch["hints"][number];
interface Words {
  readonly message: Rendered;
  readonly expected?: readonly string[];
  readonly found?: string;
}

const EXPECTED: Record<Exclude<SearchKey, "year">, readonly string[]> = {
  tag: [],
  author: [],
  collection: [],
  type: ITEM_TYPES.map(({ name }) => name),
  color: SEARCH_COLOR_NAMES,
};

type SearchAdvice = Advice<Reply<SearchWarningCode>>;

function warning(
  code: SearchWarningCode,
  { message, ...data }: Words,
  corrections: readonly Correction[] = [],
): SearchAdvice {
  return advice<Reply<SearchWarningCode>>(
    {
      ...problem(code, message),
      ...data,
      location: { argument: "search" },
      severity: "warning",
    },
    corrections,
  );
}

function indexWarnings(
  coverage: SearchIndexCoverage,
  terms: readonly Term[],
): SearchAdvice[] {
  const { index, state } = coverage;
  const cut = searchCut(coverage, terms.length);
  const warnings: SearchAdvice[] = [];
  if (state._tag !== "Ready" || state.updating)
    warnings.push(
      warning("search-incomplete", {
        message: render("index-state", index, state),
      }),
    );
  if (cut)
    warnings.push(
      warning("search-incomplete", {
        message: render("index-cut", index, cut),
      }),
    );
  return warnings;
}

function unknownWarnings({
  key,
  unknown,
  value,
  excluded,
}: Condition): SearchAdvice[] {
  if (!unknown || key === "year") return [];
  return [
    warning("unknown-search-value", {
      message: render("unknown-search-value", key, quote(value), excluded),
      found: value,
      expected: EXPECTED[key],
    }),
  ];
}

function operatorEdit(text: Hint["text"], query?: DecodedQuery): Correction[] {
  if (!query?.search) return [];
  const parts: string[] =
    query.search.match(/(?:[^\s"]|"(?:[^"\\]|\\.)*")+/gu) ?? [];
  const at = parts.indexOf(text);
  if (at < 0) return [];
  if (text === "NOT") {
    const next = parts[at + 1];
    if (!next || next.startsWith("-")) return [];
    parts[at + 1] = `-${next}`;
  }
  parts.splice(at, 1, ...(text === "|" || text === "||" ? ["OR"] : []));
  return [
    { request: { ...query, search: parts.join(" ") }, changes: ["search"] },
  ];
}

function hintWarning(hint: Hint, query?: DecodedQuery): SearchAdvice {
  const { text } = hint;
  const message = render("operator", hint);
  return warning(
    "search-hint",
    { message, found: text },
    operatorEdit(text, query),
  );
}

export function searchWarnings(
  search: QuerySearch | undefined,
  query?: DecodedQuery,
): SearchAdvice[] {
  if (search === undefined) return [];
  const terms = search.terms.flat();
  return [
    ...search.indexes.flatMap((coverage) => indexWarnings(coverage, terms)),
    ...search.conditions.flat().flatMap(unknownWarnings),
    ...search.hints.map((hint) => hintWarning(hint, query)),
  ];
}

export const CONDITION_HINTS = {
  "search-incomplete":
    "Use only conditions in search. Use a filter to compare text. Do not report that nothing was found.",
  "unknown-search-value": SEARCH_WARNING_HINTS["unknown-search-value"],
  "search-hint":
    "An OR group needs a condition on each side with the same key.",
} satisfies Record<SearchWarningCode, string>;

function conditionHint({ text }: Hint, query?: DecodedQuery) {
  const message = render("condition-operator", text);
  return warning(
    "search-hint",
    { message, found: text },
    operatorEdit(text, query),
  );
}

function incomplete(search: QuerySearch, query?: DecodedQuery) {
  const message = render("conditions-only");
  const base = warning("search-incomplete", { message });
  const terms = search.terms.flat();
  const term = terms[0];
  if (
    !query ||
    !term ||
    terms.length !== 1 ||
    term.excluded ||
    search.hints.length > 0 ||
    search.conditions.length > 0
  )
    return base;
  const { title } = CLI_DATASETS[query.from];
  const test = `${title}.icontains(${JSON.stringify(term.text)})`;
  const filter = query.filter ? `(${query.filter}) && ${test}` : test;
  const { search: _search, ...rest } = query;
  return warning("search-incomplete", { message }, [
    { request: { ...rest, filter }, changes: ["filter"], omitSearch: true },
  ]);
}

export function conditionWarnings(
  search: QuerySearch | undefined,
  query?: DecodedQuery,
): SearchAdvice[] {
  if (!search) return [];
  return [
    ...(search.indexes.length > 0 ? [incomplete(search, query)] : []),
    ...search.conditions.flat().flatMap(unknownWarnings),
    ...search.hints.map((hint) => conditionHint(hint, query)),
  ];
}
