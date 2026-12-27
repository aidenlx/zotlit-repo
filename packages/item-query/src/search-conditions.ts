import { Effect } from "effect";

import { annotationColorsForName } from "@zotlit/db/domain";
import type {
  ItemQueryDatabase,
  ItemQueryReaderError,
} from "@zotlit/db/item-query";
import { parseExpressionAst } from "@zotlit/filter-expression";
import { searchFold } from "@zotlit/shared/search-fold";
import {
  isSearchGroup,
  mapSearchGroup,
  parseSearch,
  parseYearSpan,
  SEARCH_KEYS,
} from "@zotlit/shared/search-string";
import type {
  ParsedSearch,
  SearchGroup,
  SearchKey,
  SearchTerm,
  SearchToken,
  UnsupportedSearchPart,
} from "@zotlit/shared/search-string";
import { ITEM_TYPES } from "@zotlit/zotero-types/item-types";

import type {
  CitationTerm,
  CitationValues,
  CitationVocabulary,
} from "./citation-conditions.ts";
import { isCitationKey, readCitationValues } from "./citation-conditions.ts";
import type { QueryDataset } from "./dataset.ts";
import type { Span } from "./fault.ts";
import { keyFilter } from "./literal-limit.ts";
import type {
  HitCondition,
  QuerySearch,
  SearchCondition,
  SearchHint,
  SearchIndexCoverage,
  SearchKind,
} from "./search.ts";
import { SEARCH_KEY_LEVELS } from "./search.ts";
import type { FieldPrefix, ShortForm } from "./short-forms.ts";
import { anyOf, colorTest, hexOf, tagTest } from "./short-forms.ts";

export interface ResolvedCondition extends SearchCondition {
  readonly quoted: boolean;
  readonly papers?: readonly string[];
  readonly test: (at: FieldPrefix) => string;
  readonly values: readonly string[];
}

export interface LoweredSearch {
  readonly filter: string | null;
  readonly annotations: string | null;
  readonly rest: string | null;
}

export interface ResolvedSearch
  extends LoweredSearch, Omit<SearchText, "tokens"> {
  readonly conditions: readonly SearchGroup<ResolvedCondition>[];
  readonly citations: SearchIndexCoverage | null;
  readonly paperOf: CitationValues["paperOf"];
}

export interface PlannedSearch extends ResolvedSearch {
  readonly hit: HitCondition | null;
  readonly kinds: readonly SearchKind[];
}

export type SearchProblem =
  | {
      readonly problem: "no-word";
      readonly excluded: boolean;
      readonly conditions: boolean;
    }
  | { readonly problem: "year"; readonly value: string }
  | { readonly problem: "form"; readonly part: UnsupportedSearchPart };

type Read<A> = Effect.Effect<A, ItemQueryReaderError, ItemQueryDatabase>;

export interface SearchVocabulary extends CitationVocabulary {
  readonly tags: (folded: ReadonlySet<string>) => Read<readonly string[]>;
  /** Root-first paths with / between the names. */
  readonly collections: (
    folded: ReadonlySet<string>,
  ) => Read<readonly string[]>;
  readonly creators: (typed: ReadonlySet<string>) => Read<ReadonlySet<string>>;
}

type NameRead = "tags" | "collections";

type Names = ReadonlyMap<string, ReadonlySet<string>>;
const NO_NAMES: Names = new Map();
type Value = Pick<
  ResolvedCondition,
  "unknown" | "unread" | "titles" | "papers" | "test" | "values"
>;

interface KeyRule {
  readonly oneOf: boolean;
  readonly anyOf: (
    group: SearchGroup<ResolvedCondition>,
  ) => Pick<ResolvedCondition, "test" | "values">;
  readonly vocabulary: {
    readonly read: NameRead;
    readonly keys: (name: string) => readonly string[];
  } | null;
  readonly withoutRows: "creators" | null;
  readonly value: (typed: string, names: Names) => Value | null;
}

const quote = (text: string): string => JSON.stringify(text);

const valuesOf = (group: SearchGroup<ResolvedCondition>) => [
  ...new Set(group.flatMap(({ values }) => values)),
];

const anyTest = (group: SearchGroup<ResolvedCondition>) => ({
  test: (at: FieldPrefix) =>
    anyOf(group.map((condition) => condition.test(at))),
  values: valuesOf(group),
});

function lookedUp(found: ReadonlySet<string> | undefined, typed: string) {
  return {
    names: found ? [...found].toSorted() : [typed],
    ...(found === undefined && { unknown: true as const }),
  };
}

const named = (values: readonly string[]) => ({
  test: (at: FieldPrefix) =>
    `${at}creators.named(${values.map(quote).join(", ")})`,
  values,
});

const tagged = (names: readonly string[]) => ({
  test: (at: FieldPrefix) => tagTest(at, names),
  values: names,
});

const within = (paths: readonly string[]) => ({
  test: (at: FieldPrefix) =>
    anyOf(paths.map((path) => `${at}collections.within(${quote(path)})`)),
  values: paths,
});

const colored = (colors: readonly string[]) => ({
  test: (at: FieldPrefix) => colorTest(at, colors),
  values: colors,
});

const oneOfPapers = (keys: readonly string[]) => ({
  test: (at: FieldPrefix) => keyFilter(`${at}indexedKey`, keys),
  values: keys,
});

const CITATION: KeyRule = {
  oneOf: false,
  anyOf: (group) => oneOfPapers(valuesOf(group)),
  vocabulary: null,
  withoutRows: null,
  value: () => ({ unknown: true, ...oneOfPapers([]) }),
};

const TYPE_NOISE = /[\s-]/gu;
const typeKey = (text: string) => searchFold(text).replaceAll(TYPE_NOISE, "");

const TYPES: Names = new Map(
  Map.groupBy(
    ITEM_TYPES.flatMap((type) =>
      [type.name, ...Object.values(type.labels)].map((text) => ({
        key: typeKey(text),
        name: type.name,
      })),
    ),
    ({ key }) => key,
  )
    .entries()
    .map(([key, types]) => [key, new Set(types.map(({ name }) => name))]),
);

const KEYS: { readonly [K in SearchKey]: KeyRule } = {
  tag: {
    oneOf: false,
    anyOf: (group) => tagged(valuesOf(group)),
    vocabulary: { read: "tags", keys: (name) => [searchFold(name)] },
    withoutRows: null,
    value: (typed, names) => {
      const { names: tags, ...mark } = lookedUp(
        names.get(searchFold(typed)),
        typed,
      );
      return { ...mark, ...tagged(tags) };
    },
  },
  author: {
    oneOf: false,
    anyOf: (group) => named(valuesOf(group)),
    vocabulary: null,
    withoutRows: "creators",
    value: (typed) => named([typed]),
  },
  year: {
    oneOf: true,
    anyOf: anyTest,
    vocabulary: null,
    withoutRows: null,
    value: (typed) => {
      const span = parseYearSpan(searchFold(typed));
      if (span === null) return null;
      const { from, to } = span;
      return {
        test: (at) =>
          from === to
            ? `${at}date.year == ${from}`
            : from !== null && to !== null
              ? `(${at}date.year >= ${from} && ${at}date.year <= ${to})`
              : from === null
                ? `${at}date.year <= ${to}`
                : `${at}date.year >= ${from}`,
        values: [],
      };
    },
  },
  type: {
    oneOf: true,
    anyOf: anyTest,
    vocabulary: null,
    withoutRows: null,
    value: (typed) => {
      const { names: types, ...mark } = lookedUp(
        TYPES.get(typeKey(typed)),
        typed,
      );
      return {
        ...mark,
        test: (at) =>
          anyOf(types.map((type) => `${at}itemType == ${quote(type)}`)),
        values: [],
      };
    },
  },
  collection: {
    oneOf: false,
    anyOf: (group) => within(valuesOf(group)),
    vocabulary: {
      read: "collections",
      keys: (path) => {
        const parts = path.split("/").map(searchFold);
        return parts.map((_, start) => parts.slice(start).join("/"));
      },
    },
    withoutRows: null,
    value: (typed, names) => {
      const { names: paths, ...mark } = lookedUp(
        names.get(searchFold(typed)),
        typed,
      );
      return { ...mark, ...within(paths) };
    },
  },
  color: {
    oneOf: true,
    anyOf: (group) => colored(valuesOf(group)),
    vocabulary: null,
    withoutRows: null,
    value: (typed) => {
      const hex = hexOf(typed);
      if (hex !== null) return colored([hex]);
      const folded = searchFold(typed);
      const known = annotationColorsForName(folded).length > 0;
      return {
        ...(!known && { unknown: true }),
        ...colored([known ? folded : typed]),
      };
    },
  },
  cites: CITATION,
  citedby: CITATION,
};

/** True for a key whose values a search text joins with "or", also in separate conditions. */
export const isOneOfKey = (key: SearchKey): boolean => KEYS[key].oneOf;

const LOOKUP_CHUNK = 1000;

const lookup = Effect.fnUntraced(function* (
  names: readonly string[],
  keys: (name: string) => readonly string[],
) {
  const found = new Map<string, Set<string>>();
  for (let start = 0; start < names.length; start += LOOKUP_CHUNK)
    yield* Effect.sync(() => {
      for (const name of names.slice(start, start + LOOKUP_CHUNK))
        for (const key of keys(name)) {
          const known = found.get(key);
          if (known) known.add(name);
          else found.set(key, new Set([name]));
        }
    });
  return found;
});

const WORD = /[\p{Alphabetic}\p{N}]/u;
const OPERATORS = ["AND", "NOT", "|", "||", "&&"] as const;
const LIST_VALUE = /[^,，]+/gu;

const isOperator = (text: string): text is (typeof OPERATORS)[number] =>
  (OPERATORS as readonly string[]).includes(text);

function hintsOf({ terms, loneOrs }: ParsedSearch<SearchKey>): SearchHint[] {
  const operators = new Set(
    terms
      .flat()
      .flatMap(({ text, quoted, excluded }) =>
        quoted || excluded || !isOperator(text) ? [] : [text],
      ),
  );
  return [
    ...[...operators].map((text): SearchHint => ({ kind: "operator", text })),
    ...(loneOrs.length > 0
      ? [{ kind: "skipped", text: "OR" } satisfies SearchHint]
      : []),
  ];
}

/** The places of the values of a condition in its value text: each value of a list for a key that takes a list (year, type, color), else the whole text. */
export function searchValueParts(
  key: SearchKey,
  text: string,
): readonly Span[] {
  const whole = [{ from: 0, to: text.length }];
  if (!isOneOfKey(key)) return whole;
  const parts = Array.from(
    text.matchAll(LIST_VALUE),
    ({ index, 0: value }) => ({
      from: index,
      to: index + value.length,
    }),
  );
  return parts.length === 0 ? whole : parts;
}

const listed = (token: SearchToken<SearchKey>): SearchToken<SearchKey>[] =>
  searchValueParts(token.name, token.text).map(({ from, to }) => ({
    ...token,
    text: token.text.slice(from, to),
  }));

const termText = (term: SearchTerm): string => {
  const { text, quoted, excluded } = term;
  const plain = `${excluded ? "-" : ""}${quoted ? `"${text}"` : text}`;
  const read = parseSearch(plain, SEARCH_KEYS);
  const [only, ...more] = read.terms.flat();
  const same =
    read.tokens.length === 0 &&
    read.loneOrs.length === 0 &&
    more.length === 0 &&
    only?.text === text &&
    only.quoted === quoted &&
    only.excluded === excluded;
  return same ? plain : `${excluded ? "-" : ""}"${text}"`;
};

const groupText = (group: SearchGroup): string =>
  group.map(termText).join(" OR ");

const oneCondition = (
  group: SearchGroup<ResolvedCondition>,
): ResolvedCondition =>
  group.length === 1
    ? group[0]
    : { ...group[0], ...KEYS[group[0].key].anyOf(group) };

function negated(test: string): string {
  const { ast } = parseExpressionAst(test);
  if (ast?.type === "binary" && ast.operator === "==")
    return `${test.slice(0, ast.left.to)} != ${test.slice(ast.right.from)}`;
  return ast?.type === "call" || ast?.type === "group"
    ? `!${test}`
    : `!(${test})`;
}

const call = (name: ShortForm, values: readonly string[]) =>
  `${name}(${values.map(quote).join(", ")})`;

interface Place {
  readonly paper: "" | "item.";
  readonly annotationsAt: "row" | "relation";
  readonly attachmentOfValue: FieldPrefix;
}

const PLACES: { readonly [Id in QueryDataset["id"]]: Place } = {
  items: {
    paper: "",
    annotationsAt: "relation",
    attachmentOfValue: "value.attachment.",
  },
  attachments: {
    paper: "item.",
    annotationsAt: "relation",
    attachmentOfValue: "",
  },
  annotations: {
    paper: "item.",
    annotationsAt: "row",
    attachmentOfValue: "attachment.",
  },
};

function partOf(
  { paper, annotationsAt }: Place,
  words: boolean,
  condition: ResolvedCondition,
): string {
  const { key, values } = condition;
  if (SEARCH_KEY_LEVELS[key] === "paper") return condition.test(paper);
  if (annotationsAt === "row")
    return key === "tag" ? call("hasTag", values) : condition.test("");
  if (words) return condition.test("match.");
  return call(key === "tag" ? "hasTag" : "hasColor", values);
}

function onOneAnnotation(
  { paper, attachmentOfValue }: Place,
  colors: ResolvedCondition,
  tags: readonly ResolvedCondition[],
): string {
  const lines = tags.map(({ values }) =>
    anyOf([
      tagTest("value.", values),
      tagTest(attachmentOfValue, values),
      tagTest(paper, values),
    ]),
  );
  return `annotations.filter(${[colors.test("value."), ...lines].join(" && ")}).length > 0`;
}

function filterParts(
  place: Place,
  words: boolean,
  groups: readonly ResolvedCondition[],
): string[] {
  const positive = (key: SearchKey) =>
    groups.filter((condition) => condition.key === key && !condition.excluded);
  const [colors] = positive("color");
  const tags = positive("tag");
  const joint =
    !words && place.annotationsAt === "relation" && colors && tags.length > 0
      ? {
          test: onOneAnnotation(place, colors, tags),
          parts: new Set([colors, ...tags]),
        }
      : null;
  const first = joint && groups.find((group) => joint.parts.has(group));
  return groups.flatMap((condition) => {
    if (joint?.parts.has(condition))
      return condition === first ? [joint.test] : [];
    const test = partOf(place, words, condition);
    return [condition.excluded ? negated(test) : test];
  });
}

function annotationsFilter(
  groups: readonly ResolvedCondition[],
): string | null {
  const own = groups.filter(
    ({ key, excluded }) => !excluded && SEARCH_KEY_LEVELS[key] !== "paper",
  );
  if (own.length === 0) return null;
  const meets = own.some(({ key }) => SEARCH_KEY_LEVELS[key] === "annotation")
    ? []
    : [anyOf(own.map((condition) => condition.test("")))];
  return [...filterParts(PLACES.annotations, false, groups), ...meets].join(
    " && ",
  );
}

export function lowerSearch(
  dataset: QueryDataset["id"],
  terms: readonly SearchGroup[],
  conditions: readonly SearchGroup<ResolvedCondition>[],
): LoweredSearch {
  const words = terms.length > 0;
  const place = PLACES[dataset];
  const groups = conditions.map(oneCondition);
  const parts = filterParts(place, words, groups);
  return {
    filter: parts.length === 0 ? null : parts.join(" && "),
    annotations:
      words || place.annotationsAt === "row" ? null : annotationsFilter(groups),
    rest: wordsText(terms),
  };
}

const wordsText = (terms: readonly SearchGroup[]): string | null =>
  terms.length === 0 ? null : terms.map(groupText).join(" ");

/** The search without its conditions. Null when it has no word or cannot be read. */
export function searchWords(text: string): string | null {
  const read = readSearch(text);
  return "problem" in read ? null : wordsText(read.terms);
}

export const searchHasWords = (text: string): boolean =>
  searchWords(text) !== null;

export interface SearchText {
  readonly text: string;
  readonly terms: readonly SearchGroup[];
  readonly tokens: readonly SearchGroup<SearchToken<SearchKey>>[];
  readonly hints: readonly SearchHint[];
}

const kept = <Term extends { readonly excluded: boolean }>(
  terms: readonly Term[],
): SearchGroup<Term>[] => (isSearchGroup(terms) ? [terms] : []);

const wordsOf = (groups: readonly SearchGroup[]): SearchGroup[] =>
  groups.flatMap((group) =>
    kept(group.filter((term) => WORD.test(searchFold(term.text)))),
  );

const WORD_EDGES = /^[^&\p{L}\p{N}]+|[^&\p{L}\p{N}]+$/gu;

/** The groups without the words that join the names of a citation: "and", "et al." and "& al.", and an "et" or "et a" at the end, where "et al." is not typed to its end. A word in quotes, with - or in an OR group stays. */
function withoutCitationJoins(groups: readonly SearchGroup[]): SearchGroup[] {
  const plain = groups.map(([{ text, quoted, excluded }, ...others]) =>
    others.length > 0 || quoted || excluded
      ? null
      : searchFold(text).replaceAll(WORD_EDGES, ""),
  );
  return groups.filter((_, index) => {
    const word = plain[index];
    const before = plain[index - 1];
    const [next, ...others] = plain.slice(index + 1);
    if (word === "et")
      return !(
        next === undefined ||
        next === "al" ||
        (next === "a" && others.length === 0)
      );
    if (word === "a") return next !== undefined || before !== "et";
    if (word === "al") return before !== "et" && before !== "&";
    return word !== "and" && word !== "&al";
  });
}

export function readSearch(text: string): SearchText | SearchProblem {
  const parsed = parseSearch(text, SEARCH_KEYS);
  const [part] = parsed.unsupported;
  if (part !== undefined) return { problem: "form", part };
  const named = wordsOf(withoutCitationJoins(parsed.terms));
  const terms = named.flat().some((term) => !term.excluded)
    ? named
    : wordsOf(parsed.terms);
  const tokens = parsed.tokens.flatMap((group) => {
    const values = group.flatMap(listed);
    return group[0].excluded
      ? values.map((value): SearchGroup<SearchToken<SearchKey>> => [value])
      : kept(values);
  });
  const words = terms.flat();
  if (
    !words.some((term) => !term.excluded) &&
    (words.length > 0 || tokens.length === 0)
  )
    return {
      problem: "no-word",
      excluded: words.length > 0,
      conditions: tokens.length > 0,
    };
  const invalid = tokens
    .flat()
    .find(
      ({ name, text }) =>
        KEYS[name].vocabulary === null &&
        KEYS[name].value(text, NO_NAMES) === null,
    );
  if (invalid) return { problem: "year", value: invalid.text };
  return { text, terms, tokens, hints: hintsOf(parsed) };
}

function oneGroupForEachKey(
  groups: readonly SearchGroup<ResolvedCondition>[],
): SearchGroup<ResolvedCondition>[] {
  const ofKey = new Map<SearchKey, ResolvedCondition[]>();
  const merged: ResolvedCondition[][] = [];
  for (const group of groups) {
    const [{ key, excluded }] = group;
    const oneOf = isOneOfKey(key) && !excluded;
    const known = oneOf ? ofKey.get(key) : undefined;
    if (known) {
      known.push(...group);
      continue;
    }
    const list = [...group];
    if (oneOf) ofKey.set(key, list);
    merged.push(list);
  }
  return merged.flatMap(kept);
}

export const resolveSearch = Effect.fnUntraced(function* (
  dataset: QueryDataset["id"],
  { text, terms, tokens, hints }: SearchText,
  vocabulary: SearchVocabulary,
): Effect.fn.Return<ResolvedSearch, ItemQueryReaderError, ItemQueryDatabase> {
  const lookups = new Map<NameRead, Names>();
  for (const { name } of tokens.flat()) {
    const from = KEYS[name].vocabulary;
    if (from === null || lookups.has(from.read)) continue;
    const names = yield* vocabulary[from.read](
      new Set(
        tokens
          .flat()
          .filter((token) => KEYS[token.name].vocabulary?.read === from.read)
          .map(({ text }) => searchFold(text)),
      ),
    );
    const found = yield* lookup(names, from.keys);
    lookups.set(from.read, found);
  }
  const citations = yield* readCitationValues(tokens.flat(), vocabulary);
  const valueOf = (token: SearchToken<SearchKey>): Value => {
    const cited = citations?.of(token);
    if (cited) {
      const { keys, ...mark } = cited;
      return { ...mark, ...oneOfPapers(keys) };
    }
    const { vocabulary: from, value } = KEYS[token.name];
    return value(token.text, (from && lookups.get(from.read)) ?? NO_NAMES)!;
  };
  const resolved = (token: SearchToken<SearchKey>): ResolvedCondition => ({
    key: token.name,
    value: token.text,
    excluded: token.excluded,
    quoted: token.quoted,
    ...valueOf(token),
  });
  const conditions = oneGroupForEachKey(
    tokens.map((group) => mapSearchGroup(group, resolved)),
  );
  return {
    text,
    terms,
    conditions,
    hints,
    citations: citations && citations.coverage,
    paperOf: citations && citations.paperOf,
    ...lowerSearch(dataset, terms, conditions),
  };
});

export const markWithoutRows = Effect.fnUntraced(function* <
  A extends { readonly search?: QuerySearch; readonly matchedCount: number },
>(answer: A, vocabulary: SearchVocabulary) {
  const { search } = answer;
  if (search === undefined || answer.matchedCount !== 0) return answer;
  const marked = (condition: SearchCondition) =>
    KEYS[condition.key].withoutRows === "creators";
  const typed = new Set(
    search.conditions
      .flat()
      .flatMap((condition) => (marked(condition) ? [condition.value] : [])),
  );
  if (typed.size === 0) return answer;
  const found = yield* vocabulary.creators(typed);
  return {
    ...answer,
    search: {
      ...search,
      conditions: search.conditions.map((group) =>
        mapSearchGroup(group, (condition) =>
          marked(condition) && !found.has(condition.value)
            ? { ...condition, unknown: true as const }
            : condition,
        ),
      ),
    },
  };
});

export const citationTerms = ({
  conditions,
}: Pick<ResolvedSearch, "conditions">): readonly (readonly CitationTerm[])[] =>
  conditions
    .map((group) =>
      group.flatMap(
        ({ key, value, excluded, papers = [], titles }): CitationTerm[] =>
          isCitationKey(key) && !excluded && papers.length > 0
            ? [{ key, papers, name: titles?.[0] ?? value }]
            : [],
      ),
    )
    .filter(({ length }) => length > 0);

/** The answer without the coverage of the indexes that its words read. */
export const searchAnswer = ({
  terms,
  conditions,
  filter,
  annotations,
  rest,
  hints,
  citations,
}: ResolvedSearch): QuerySearch => ({
  terms,
  conditions: conditions.map((group) =>
    mapSearchGroup(
      group,
      ({ key, value, excluded, unknown, unread, titles }): SearchCondition => ({
        key,
        value,
        excluded,
        ...(unknown && { unknown }),
        ...(unread && { unread }),
        ...(titles && { titles }),
      }),
    ),
  ),
  filter,
  ...(annotations !== null && { annotations }),
  rest,
  hints,
  indexes: citations ? [citations] : [],
});
