import {
  checkQuery,
  shellArgument,
  renderDiagnostic,
  SEARCH_COLOR_NAMES,
} from "@zotlit/item-query";
import type {
  Diagnostic,
  QuerySearch,
  SearchIndexCoverage,
} from "@zotlit/item-query";
import type {
  SearchKey,
  UnsupportedSearchForm,
} from "@zotlit/shared/search-string";
import type { DecodedQuery } from "@zotlit/zotero-reads/contract/query-codec.ts";
import { ITEM_TYPES } from "@zotlit/zotero-types/item-types";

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
  readonly hint: string;
  readonly suggestions?: readonly string[];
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
  readonly hint: string;
  readonly expected: readonly string[];
}

const UNKNOWN: Readonly<Record<SearchKey, UnknownWords | null>> = {
  tag: {
    message: (value) => `No Target Library has the tag ${value}`,
    hint: "List the tags whose name holds a part of it: zotlit:query-values kind=tags match=<part>.",
    expected: [],
  },
  collection: {
    message: (value) => `No Target Library has the collection ${value}`,
    hint: "List the collection paths that hold a part of it: zotlit:query-values kind=collections match=<part>.",
    expected: [],
  },
  author: {
    message: (value) => `No Target Library has a creator named ${value}`,
    hint: "List the creator names that hold a part of it: zotlit:query filter='creators.filter(value.icontains(\"<part>\")).length > 0' group='creators[].fullName' fields='[]' limit=1.",
    expected: [],
  },
  type: {
    message: (value) => `Zotero has no item type ${value}`,
    hint: 'Use an item type of expected, or its label as Zotero shows it, such as journalArticle or "Journal Article".',
    expected: ITEM_TYPES.map(({ name }) => name),
  },
  color: {
    message: (value) => `ZotLit has no color named ${value}`,
    hint: "Use a color name of expected, or a hex value, such as color:yellow or color:#ff6666.",
    expected: SEARCH_COLOR_NAMES,
  },
  year: null,
};

type Operator = Extract<Hint, { kind: "operator" }>["text"];

const OPERATORS: Readonly<
  Record<
    Operator,
    { readonly read: "word" | "punctuation"; readonly hint: string }
  >
> = {
  AND: {
    read: "word",
    hint: "Leave out AND: a unit must hold each word of the search already. Write other logic in the filter.",
  },
  "&&": {
    read: "punctuation",
    hint: "Leave out &&: a unit must hold each word of the search already. Write other logic in the filter.",
  },
  NOT: {
    read: "word",
    hint: "Put - before a word to exclude it, such as -survey, or write ! in the filter.",
  },
  "|": {
    read: "punctuation",
    hint: "Write OR in capitals between two words, such as memory OR attention, or write || in the filter.",
  },
  "||": {
    read: "punctuation",
    hint: "Write OR in capitals between two words, such as memory OR attention, or write || in the filter.",
  },
};

const counted = new Intl.NumberFormat("en");

const capitalized = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

function warning(
  code: SearchWarningCode,
  { message, hint, suggestions = [], ...data }: Words,
): Diagnostic<SearchWarningCode> {
  return {
    ...renderDiagnostic(
      { code, message, hint, location: { argument: "search" } },
      "",
      data,
    ),
    suggestions,
    severity: "warning",
  };
}

function stateWords(
  name: string,
  state: SearchIndexCoverage["state"],
  query?: DecodedQuery,
): Words | null {
  switch (state._tag) {
    case "Unavailable":
      return {
        message: `The search cannot read ${name} on this device: ${UNAVAILABLE[state.reason]}. The rows have no match of that index.`,
        hint: `Ask the user to read the Search index row in the settings of ZotLit, which tells why. A filter reads the library without the index, such as ${CLI_DATASETS[query?.from ?? "items"].title}.icontains("memory").`,
      };
    case "Building":
      return {
        message: `ZotLit builds ${name} now: ${counted.format(state.done)} of ${counted.format(state.total)} records are in it. The rows come only from the records in it, and the same call gives the full answer when the index is complete.`,
        hint: `Run the same call again after ${INDEX_BUILD_WAIT}. Do not report that the library has no match while this warning is in the answer.`,
      };
    case "Ready":
      return state.updating
        ? {
            message: `${capitalized(name)} can lack the latest changes of the library, so a later run can find more.`,
            hint: `Run the same call again after ${INDEX_BUILD_WAIT}: it can then find the matches of the latest changes.`,
          }
        : null;
  }
}

function cutWords(name: string, cut: SearchCut): Words {
  switch (cut.cause) {
    case "terms":
      return {
        message: `The search has ${cut.terms} words, and ${name} reads only the first ${cut.limit}, so the rows can differ from the rows of all the words.`,
        hint: `Use ${cut.limit} words or fewer. Give the other parts as conditions, such as year:2015..2020, or in the filter.`,
      };
    case "phrase":
      return {
        message: `A phrase of the search has more than ${cut.limit} words, and ${name} reads only its first ${cut.limit}, so the rows can differ from the rows of the whole phrase.`,
        hint: `Give each phrase ${cut.limit} words or fewer, and in Chinese, Japanese or Korean ${cut.limit} characters or fewer.`,
      };
    case "matches":
      return {
        message: `${capitalized(name)} has more matches than this search read, so rows can be missing.`,
        hint: "Narrow the search with a second word or a condition, such as year:2015..2020.",
      };
  }
}

function indexWarnings(
  coverage: SearchIndexCoverage,
  terms: readonly Term[],
  query?: DecodedQuery,
): Diagnostic<SearchWarningCode>[] {
  const name = INDEX_NAMES[coverage.index];
  const cut = searchCut(coverage, terms.length);
  return [
    stateWords(name, coverage.state, query),
    cut === null ? null : cutWords(name, cut),
  ]
    .filter((words) => words !== null)
    .map((words) => warning("search-incomplete", words));
}

const written = ({ key, value, excluded }: Condition) =>
  `${excluded ? "-" : ""}${key}:${/[\s,()]/u.test(value) ? JSON.stringify(value) : value}`;

function unknownWarnings(
  condition: Condition,
): Diagnostic<SearchWarningCode>[] {
  const words = UNKNOWN[condition.key];
  if (!condition.unknown || words === null) return [];
  return [
    warning("unknown-search-value", {
      message: `${words.message(JSON.stringify(condition.value))}, so ${written(condition)} ${condition.excluded ? "removes no row" : "holds for no row"}.`,
      hint: words.hint,
      found: condition.value,
      expected: words.expected,
    }),
  ];
}

function hintWarning(hint: Hint): Diagnostic<SearchWarningCode> {
  if (hint.kind === "skipped")
    return warning("search-hint", {
      message:
        "The search reads an OR with no word or condition on one side as nothing.",
      hint: "Put a word or a condition on each side of OR, such as memory OR attention.",
      found: hint.text,
    });
  const { read, hint: action } = OPERATORS[hint.text];
  return warning("search-hint", {
    message:
      read === "word"
        ? `The search reads ${hint.text} as a word to find, not as an operator.`
        : `The search reads ${hint.text} as punctuation, not as an operator.`,
    hint: action,
    found: hint.text,
  });
}

export function searchWarnings(
  search: QuerySearch | undefined,
  query?: DecodedQuery,
): Diagnostic<SearchWarningCode>[] {
  if (search === undefined) return [];
  const terms = search.terms.flat();
  return [
    ...search.indexes.flatMap((coverage) =>
      indexWarnings(coverage, terms, query),
    ),
    ...search.conditions.flat().flatMap(unknownWarnings),
    ...search.hints.map(hintWarning),
  ];
}

const either =
  "Use OR between conditions with the same key. For different keys, use || in the filter.";

export const CONDITION_OPERATORS = {
  AND: "Leave out AND. Separate the conditions with a space.",
  "&&": "Leave out &&. Separate the conditions with a space.",
  NOT: "Put - before the condition to exclude it.",
  "|": either,
  "||": either,
  OR: "Put a condition on each side of OR with the same key, such as type:journalArticle OR type:book.",
  "two-keys": either,
  "word-or-condition":
    "Use OR only between conditions with the same key. Use a filter to compare text.",
  "excluded-in-or": "Move the excluded condition outside the OR group.",
  "nested-parentheses":
    "Use a single level of parentheses for conditions joined by OR.",
  "more-in-parentheses":
    "Keep only the conditions joined by OR inside the parentheses.",
  "excluded-parentheses":
    "Put - before each condition to exclude it. Remove the parentheses.",
} satisfies Record<Hint["text"] | UnsupportedSearchForm, string>;

export const CONDITION_HINTS = {
  "search-incomplete":
    "Use only conditions in search. Use a filter to compare text. Do not report that nothing was found.",
  "unknown-search-value": SEARCH_WARNING_HINTS["unknown-search-value"],
  "search-hint": CONDITION_OPERATORS.OR,
} satisfies Record<SearchWarningCode, string>;

function conditionHint(text: Hint["text"], query?: DecodedQuery): Words {
  const message = `The search cannot use ${text} as an operator here.`;
  const hint = CONDITION_OPERATORS[text];
  const base = { message, hint, found: text };
  if (!query?.search || query.search.includes('"')) return base;
  const parts = query.search.trim().split(/\s+/u);
  const at = parts.indexOf(text);
  if (at < 0) return base;
  if (text === "NOT" && parts[at + 1]) parts[at + 1] = `-${parts[at + 1]}`;
  parts.splice(at, 1, ...(text === "|" || text === "||" ? ["OR"] : []));
  const search = parts.join(" ");
  if (checkQuery(CLI_DATASETS[query.from].dataset, { ...query, search }, false))
    return base;
  return { ...base, suggestions: [shellArgument("search", search)] };
}

function incomplete(search: QuerySearch, query?: DecodedQuery): Words {
  const message =
    "This library supports search conditions only. The results can be incomplete.";
  const hint = CONDITION_HINTS["search-incomplete"];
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
    return { message, hint };
  const { title } = CLI_DATASETS[query.from];
  const test = `${title}.icontains(${JSON.stringify(term.text)})`;
  const filter = query.filter ? `(${query.filter}) && ${test}` : test;
  if (
    checkQuery(
      CLI_DATASETS[query.from].dataset,
      { ...query, search: undefined, filter },
      false,
    )
  )
    return { message, hint };
  return {
    message,
    hint: `Omit search. To find text in a title, use filter with ${filter}. Do not report that nothing was found.`,
    suggestions: [shellArgument("filter", filter)],
  };
}

export function conditionWarnings(
  search: QuerySearch | undefined,
  query?: DecodedQuery,
): Diagnostic<SearchWarningCode>[] {
  if (!search) return [];
  return [
    ...(search.indexes.length > 0
      ? [warning("search-incomplete", incomplete(search, query))]
      : []),
    ...search.conditions.flat().flatMap(unknownWarnings),
    ...search.hints.map(({ text }) =>
      warning("search-hint", conditionHint(text, query)),
    ),
  ];
}
