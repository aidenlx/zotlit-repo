import { renderDiagnostic, SEARCH_COLOR_NAMES } from "@zotlit/item-query";
import type {
  Diagnostic,
  QuerySearch,
  SearchIndexCoverage,
} from "@zotlit/item-query";
import type { SearchKey } from "@zotlit/shared/search-string";
import type { DecodedQuery } from "@zotlit/zotero-reads/contract/query-codec.ts";
import { ITEM_TYPES } from "@zotlit/zotero-types/item-types";

import type { Advice, Correction } from "./advice.ts";
import { advice } from "./advice.ts";
import { CLI_DATASETS } from "./datasets.ts";
import type { SearchCut } from "./search-cut.ts";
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
type Unavailable = Extract<
  SearchIndexCoverage["state"],
  { _tag: "Unavailable" }
>;

interface Words {
  readonly message: string;
  readonly found?: string;
  readonly expected?: readonly string[];
}

const INDEX_NAMES: Readonly<Record<SearchIndexCoverage["index"], string>> = {
  items: "the paper index",
  units: "the annotation, note and abstract index",
};

const UNAVAILABLE: Readonly<Record<Unavailable["reason"], string>> = {
  "search-tokenizer":
    "ZotLit Resource Pack gives no search tokenizer to this device",
  "sqlite-engine": "the SQLite Engine of ZotLit Resource Pack is not available",
  index: "ZotLit could not complete the index",
};

interface UnknownWords {
  readonly message: (value: string) => string;
  readonly expected: readonly string[];
}

const UNKNOWN: Readonly<Record<SearchKey, UnknownWords | null>> = {
  tag: {
    message: (value) => `No Target Library has the tag ${value}`,
    expected: [],
  },
  collection: {
    message: (value) => `No Target Library has the collection ${value}`,
    expected: [],
  },
  author: {
    message: (value) => `No Target Library has a creator named ${value}`,
    expected: [],
  },
  type: {
    message: (value) => `Zotero has no item type ${value}`,
    expected: ITEM_TYPES.map(({ name }) => name),
  },
  color: {
    message: (value) => `ZotLit has no color named ${value}`,
    expected: SEARCH_COLOR_NAMES,
  },
  year: null,
};

const counted = new Intl.NumberFormat("en");

const capitalized = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

type SearchAdvice = Advice<Diagnostic<SearchWarningCode>>;

function warning(
  code: SearchWarningCode,
  { message, ...data }: Words,
  corrections: readonly Correction[] = [],
): SearchAdvice {
  return advice<Diagnostic<SearchWarningCode>>(
    {
      ...renderDiagnostic(
        { code, message, hint: "", location: { argument: "search" } },
        "",
        data,
      ),
      severity: "warning",
    },
    corrections,
  );
}

function stateWords(
  name: string,
  state: SearchIndexCoverage["state"],
): Words | null {
  switch (state._tag) {
    case "Unavailable":
      return {
        message: `The search cannot read ${name} on this device: ${UNAVAILABLE[state.reason]}. The rows have no match of that index.`,
      };
    case "Building":
      return {
        message: `ZotLit builds ${name} now: ${counted.format(state.done)} of ${counted.format(state.total)} records are in it. The rows come only from the records in it, and the same call gives the full answer when the index is complete.`,
      };
    case "Ready":
      return state.updating
        ? {
            message: `${capitalized(name)} can lack the latest changes of the library, so a later run can find more.`,
          }
        : null;
  }
}

function cutWords(name: string, cut: SearchCut): Words {
  switch (cut.cause) {
    case "terms":
      return {
        message: `The search has ${cut.terms} words, and ${name} reads only the first ${cut.limit}, so the rows can differ from the rows of all the words.`,
      };
    case "phrase":
      return {
        message: `A phrase of the search has more than ${cut.limit} words, and ${name} reads only its first ${cut.limit}, so the rows can differ from the rows of the whole phrase.`,
      };
    case "matches":
      return {
        message: `${capitalized(name)} has more matches than this search read, so rows can be missing.`,
      };
  }
}

function indexWarnings(
  coverage: SearchIndexCoverage,
  terms: readonly Term[],
): SearchAdvice[] {
  const name = INDEX_NAMES[coverage.index];
  const cut = searchCut(coverage, terms.length);
  return [
    stateWords(name, coverage.state),
    cut === null ? null : cutWords(name, cut),
  ]
    .filter((words) => words !== null)
    .map((words) => warning("search-incomplete", words));
}

const written = ({ key, value, excluded }: Condition) =>
  `${excluded ? "-" : ""}${key}:${/[\s,()]/u.test(value) ? JSON.stringify(value) : value}`;

function unknownWarnings(condition: Condition): SearchAdvice[] {
  const words = UNKNOWN[condition.key];
  if (!condition.unknown || words === null) return [];
  return [
    warning("unknown-search-value", {
      message: `${words.message(JSON.stringify(condition.value))}, so ${written(condition)} ${condition.excluded ? "removes no row" : "holds for no row"}.`,
      found: condition.value,
      expected: words.expected,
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
  const message =
    hint.kind === "skipped"
      ? "The search reads an OR with no word or condition on one side as nothing."
      : text === "AND" || text === "NOT"
        ? `The search reads ${text} as a word to find, not as an operator.`
        : `The search reads ${text} as punctuation, not as an operator.`;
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
  const message = `The search cannot use ${text} as an operator here.`;
  return warning(
    "search-hint",
    { message, found: text },
    operatorEdit(text, query),
  );
}

function incomplete(search: QuerySearch, query?: DecodedQuery) {
  const message =
    "This library supports search conditions only. The results can be incomplete.";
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
