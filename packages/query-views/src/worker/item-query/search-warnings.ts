import { UNIT_PHRASE_TOKENS, UNIT_TERMS } from "@zotlit/db/search/limits";
import { renderDiagnostic, SEARCH_COLOR_NAMES } from "@zotlit/item-query";
import type {
  Diagnostic,
  QuerySearch,
  SearchIndexCoverage,
} from "@zotlit/item-query";
import type { SearchKey } from "@zotlit/shared/search-string";
import { ITEM_TYPES } from "@zotlit/zotero-types/item-types";

/** The default recovery action of each Query Warning that zotlit:query derives from the search of its answer. */
export const SEARCH_WARNING_HINTS = {
  "search-incomplete":
    "An index did not give each match of the search: narrow the search, or run the same call again later, as the hint of the warning says. Do not report that nothing was found while this warning is in the answer.",
  "unknown-search-value":
    "Use a value that a Target Library has: list the names with zotlit:query-values, or take a value from expected.",
  "search-hint":
    "Write OR in capitals between two words, and - before a word to exclude it; write each other operator in the filter.",
} as const satisfies Record<string, string>;

export type SearchWarningCode = keyof typeof SEARCH_WARNING_HINTS;

/** The wait before the same call again while an index builds or updates. On the reference Mac, the indexes of 10,000 papers build in 2 to 4 s, and a local file of 100,000 papers has 310,144 of its 700,000 records in the unit index after 20 s (S1-6b), so a call after this wait gives the full answer or a larger done. */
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
  readonly found?: string;
  readonly expected?: readonly string[];
}

const INDEX_NAMES: Readonly<Record<SearchIndexCoverage["index"], string>> = {
  items: "the paper index",
  units: "the annotation and abstract index",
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

/** null: a value of the key is never unknown. A year that is not a year is a request error. */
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
    hint: "List the creator names that hold a part of it: zotlit:query filter='creators.filter(value.icontains(\"<part>\")).length > 0' group=creators[].fullName fields=[] limit=1.",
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

const capitalized = (text: string) => text[0]!.toUpperCase() + text.slice(1);

function warning(
  code: SearchWarningCode,
  { message, hint, ...data }: Words,
): Diagnostic<SearchWarningCode> {
  return {
    ...renderDiagnostic(
      { code, message, hint, location: { argument: "search" } },
      "",
      data,
    ),
    severity: "warning",
  };
}

function stateWords(
  name: string,
  state: SearchIndexCoverage["state"],
): Words | null {
  switch (state._tag) {
    case "Unavailable":
      return {
        message: `The search cannot read ${name} on this device: ${UNAVAILABLE[state.reason]}. The rows have no match of that index.`,
        hint: 'Ask the user to read the Search index row in the settings of ZotLit, which tells why. A filter reads the library without the index, such as title.icontains("memory").',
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

function cutWords(name: string, terms: readonly Term[]): Words {
  if (terms.length > UNIT_TERMS)
    return {
      message: `The search has ${terms.length} words, and ${name} reads only the first ${UNIT_TERMS}, so the rows can differ from the rows of all the words.`,
      hint: `Use ${UNIT_TERMS} words or fewer. Give the other parts as conditions, such as year:2015..2020, or in the filter.`,
    };
  const narrow =
    "Narrow the search with a second word or a condition, such as year:2015..2020.";
  return terms.some(({ text }) => Array.from(text).length > UNIT_PHRASE_TOKENS)
    ? {
        message: `${capitalized(name)} has more matches than this search read, or a phrase of the search has more than ${UNIT_PHRASE_TOKENS} words, so rows can be missing.`,
        hint: `${narrow} Give each phrase ${UNIT_PHRASE_TOKENS} words or fewer, and in Chinese, Japanese or Korean ${UNIT_PHRASE_TOKENS} characters or fewer.`,
      }
    : {
        message: `${capitalized(name)} has more matches than this search read, so rows can be missing.`,
        hint: narrow,
      };
}

function indexWarnings(
  { index, state, cut }: SearchIndexCoverage,
  terms: readonly Term[],
): Diagnostic<SearchWarningCode>[] {
  const name = INDEX_NAMES[index];
  return [stateWords(name, state), cut ? cutWords(name, terms) : null]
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

/** The Query Warnings of what the search could not see: each index that is cut, builds, cannot be read or updates, each condition with a value that no Target Library has, and each hint of the engine. */
export function searchWarnings(
  search: QuerySearch | undefined,
): Diagnostic<SearchWarningCode>[] {
  if (search === undefined) return [];
  const terms = search.terms.flat();
  return [
    ...search.indexes.flatMap((coverage) => indexWarnings(coverage, terms)),
    ...search.conditions.flat().flatMap(unknownWarnings),
    ...search.hints.map(hintWarning),
  ];
}
