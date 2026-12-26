import { Equal } from "effect";

import { SEARCH_COLOR_NAMES } from "@zotlit/item-query";
import type { QuerySearch, SearchIndexCoverage } from "@zotlit/item-query";
import { parseSearch, SEARCH_KEYS } from "@zotlit/shared/search-string";
import type { SearchKey, SearchPart } from "@zotlit/shared/search-string";
import type { DecodedQuery } from "@zotlit/zotero-reads/contract/query-codec.ts";
import { ITEM_TYPES } from "@zotlit/zotero-types/item-types";

import type { Advice, Correction } from "./advice.ts";
import { advice } from "./advice.ts";
import type { Diagnostic, Reply } from "./render.ts";
import { problem, line, quote } from "./render.ts";
import { searchCuts } from "./search-cut.ts";

export const SEARCH_WARNING_HINTS = {
  "search-incomplete":
    "An index could not return all matches. Read the warning before reporting results. Narrow a search that was cut short. If the index is building, try again when it finishes.",
  "unknown-search-value":
    "Use a value that a Target Library has: list tags and collections with zotlit:query-values, list authors and citation keys as zotlit:query-guide topic=search tells, or take a type or a color from expected.",
  "search-hint":
    "Write OR in capitals between two words, and - before a word to exclude it; write each other operator in the filter.",
} as const satisfies Record<string, string>;

export type SearchWarningCode = keyof typeof SEARCH_WARNING_HINTS;

type Condition = QuerySearch["conditions"][number][number];
type Term = QuerySearch["terms"][number][number];
type Hint = QuerySearch["hints"][number];
interface Words {
  readonly message: Diagnostic;
  readonly expected?: readonly string[];
  readonly found?: string;
}

const EXPECTED: Record<Exclude<SearchKey, "year">, readonly string[]> = {
  tag: [],
  author: [],
  collection: [],
  type: ITEM_TYPES.map(({ name }) => name),
  color: SEARCH_COLOR_NAMES,
  cites: [],
  citedby: [],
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
  const { index, state, pdfsReadBefore } = coverage;
  const warnings: SearchAdvice[] = [];
  if (pdfsReadBefore !== undefined)
    warnings.push(
      warning("search-incomplete", {
        message: line("reading-off", pdfsReadBefore),
      }),
    );
  if (
    state._tag === "Building" ||
    (state._tag === "Ready" && state.updating) ||
    (state._tag === "Unavailable" && pdfsReadBefore === undefined)
  )
    warnings.push(
      warning("search-incomplete", {
        message:
          index === "pages" &&
          state._tag === "Unavailable" &&
          state.reason === "pdf-text"
            ? line("text-sync-off")
            : line("index-state", index, state),
      }),
    );
  return [
    ...warnings,
    ...searchCuts(coverage, terms).map((cut) =>
      warning("search-incomplete", { message: line("index-cut", index, cut) }),
    ),
  ];
}

export function citingCountWarnings(
  state: SearchIndexCoverage["state"] | undefined,
): SearchAdvice[] {
  if (state === undefined || (state._tag === "Ready" && !state.updating))
    return [];
  const reply = problem<SearchWarningCode>(
    "search-incomplete",
    line("citing-count-state", state),
  );
  return [advice({ ...reply, severity: "warning" })];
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
      message: line("unknown-search-value", key, quote(value), excluded),
      found: value,
      expected: EXPECTED[key],
    }),
  ];
}

const unreadWarnings = ({ value, unread }: Condition): SearchAdvice[] =>
  unread === undefined
    ? []
    : [
        warning("search-incomplete", {
          message: line("unread-paper", quote(value), unread),
          found: value,
        }),
      ];

const valueWarnings = (search: QuerySearch): SearchAdvice[] =>
  search.conditions
    .flat()
    .flatMap((condition) => [
      ...unknownWarnings(condition),
      ...unreadWarnings(condition),
    ]);

interface SearchEdit {
  readonly from: number;
  readonly to: number;
  readonly replacement: string;
}

function applyEdits(source: string, edits: readonly SearchEdit[]) {
  return edits.reduceRight(
    (text, { from, to, replacement }) =>
      text.slice(0, from) + replacement + text.slice(to),
    source,
  );
}

function removeOperator(source: string, { from, to }: SearchPart): SearchEdit {
  if (source[from - 1] === " ") return { from: from - 1, to, replacement: "" };
  return {
    from,
    to: from === 0 && source[to] === " " ? to + 1 : to,
    replacement: "",
  };
}

function operatorEdit(
  { terms, conditions }: QuerySearch,
  text: Hint["text"],
  query?: DecodedQuery,
): Correction[] {
  // AND and NOT are words to find. Removing either changes the search.
  if (!query?.search || terms.length > 0) return [];
  const source = query.search;
  const parts: SearchPart[] = [];
  const parsed = parseSearch(source, SEARCH_KEYS, (part) => parts.push(part));
  const edits: SearchEdit[] = [];
  if (text === "OR") {
    for (const part of parsed.loneOrs) {
      if (part.from !== parts[0]?.from && part.to !== parts.at(-1)?.to)
        return [];
      edits.push(removeOperator(source, part));
    }
  } else {
    const operator = parts[1];
    if (
      parts.length !== 3 ||
      operator?.text !== text ||
      conditions.flat().length !== 2
    )
      return [];
    // The engine groups repeated years, types and colors into one disjunction.
    const disjunction = conditions.length === 1;
    if (text === "&&" && !disjunction)
      edits.push(removeOperator(source, operator));
    if ((text === "|" || text === "||") && disjunction)
      edits.push({ ...operator, replacement: "OR" });
  }
  if (edits.length === 0) return [];
  const search = applyEdits(source, edits);
  // Changing an operator can also change how nearby parentheses are parsed.
  const edited = parseSearch(search, SEARCH_KEYS);
  const tokens =
    text === "|" || text === "||" ? [parsed.tokens.flat()] : parsed.tokens;
  const words = text === "OR" ? parsed.terms : [];
  if (
    !Equal.equals(edited.tokens, tokens) ||
    !Equal.equals(edited.terms, words)
  )
    return [];
  return [{ request: { ...query, search }, changes: ["search"] }];
}

function hintWarnings(
  search: QuerySearch,
  query: DecodedQuery | undefined,
  message: (hint: Hint) => Diagnostic,
): SearchAdvice[] {
  return search.hints.map((hint) =>
    warning(
      "search-hint",
      { message: message(hint), found: hint.text },
      operatorEdit(search, hint.text, query),
    ),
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
    ...valueWarnings(search),
    ...hintWarnings(search, query, (hint) => line("operator", hint)),
  ];
}
