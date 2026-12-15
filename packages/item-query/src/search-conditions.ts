import { Effect } from "effect";

import { annotationColorsForName } from "@zotlit/db";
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

import type { QueryDataset } from "./dataset.ts";
import type {
  HitCondition,
  QuerySearch,
  SearchCondition,
  SearchHint,
  SearchIndexCoverage,
  SearchKind,
} from "./search.ts";
import type { ShortForm } from "./short-forms.ts";
import { anyOf, colorTest, hexOf, tagTest } from "./short-forms.ts";

export interface ResolvedCondition extends SearchCondition {
  readonly quoted: boolean;
  /** The test of one record, whose fields start with `at`: "", "item.", "value." or "match.". */
  readonly test: (at: string) => string;
  /** The values that a short form takes: the exact tag names, or the color names and hex values. */
  readonly values: readonly string[];
}

export interface LoweredSearch {
  /** The Filter Expression of the conditions: one filter row for each group, joined with &&. */
  readonly row: string | null;
  /** The words of the search. */
  readonly rest: string | null;
}

export interface ResolvedSearch
  extends LoweredSearch, Omit<SearchText, "tokens"> {
  /** The groups of the answer: the positive conditions of a key with oneOf are one group. */
  readonly conditions: readonly SearchGroup<ResolvedCondition>[];
}

export interface PlannedSearch extends ResolvedSearch {
  /** The hit condition of the parts of the filters that read match. */
  readonly hit: HitCondition | null;
  /** The kinds of unit that the hit condition lets a hit have. */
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

/** The exact names of the Target Libraries that the folded typed values can find. A read can give more names than those. */
export interface SearchVocabulary {
  readonly tags: (folded: ReadonlySet<string>) => Read<readonly string[]>;
  /** Root-first paths with / between the names. */
  readonly collections: (
    folded: ReadonlySet<string>,
  ) => Read<readonly string[]>;
}

type Level = "paper" | "annotation" | "paper-or-annotation";
type Names = ReadonlyMap<string, ReadonlySet<string>>;
const NO_NAMES: Names = new Map();
type Value = Pick<ResolvedCondition, "unknown" | "test" | "values">;

interface KeyRule {
  readonly level: Level;
  readonly oneOf: boolean;
  /** The test of a group of two or more values. */
  readonly anyOf: (
    group: SearchGroup<ResolvedCondition>,
  ) => Pick<ResolvedCondition, "test" | "values">;
  readonly vocabulary: {
    readonly read: keyof SearchVocabulary;
    readonly keys: (name: string) => readonly string[];
  } | null;
  readonly value: (typed: string, names: Names) => Value | null;
}

const quote = (text: string): string => JSON.stringify(text);

const valuesOf = (group: SearchGroup<ResolvedCondition>) => [
  ...new Set(group.flatMap(({ values }) => values)),
];

const anyTest = (group: SearchGroup<ResolvedCondition>) => ({
  test: (at: string) => anyOf(group.map((condition) => condition.test(at))),
  values: valuesOf(group),
});

function lookedUp(found: ReadonlySet<string> | undefined, typed: string) {
  return {
    names: found ? [...found].toSorted() : [typed],
    ...(found === undefined && { unknown: true as const }),
  };
}

const named = (values: readonly string[]) => ({
  test: (at: string) => `${at}creators.named(${values.map(quote).join(", ")})`,
  values,
});

const tagged = (names: readonly string[]) => ({
  test: (at: string) => tagTest(at, names),
  values: names,
});

const colored = (colors: readonly string[]) => ({
  test: (at: string) => colorTest(at, colors),
  values: colors,
});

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
    level: "paper-or-annotation",
    oneOf: false,
    anyOf: (group) => tagged(valuesOf(group)),
    vocabulary: { read: "tags", keys: (name) => [searchFold(name)] },
    value: (typed, names) => {
      const { names: tags, ...mark } = lookedUp(
        names.get(searchFold(typed)),
        typed,
      );
      return { ...mark, ...tagged(tags) };
    },
  },
  author: {
    level: "paper",
    oneOf: false,
    anyOf: (group) => named(valuesOf(group)),
    vocabulary: null,
    value: (typed) => named([typed]),
  },
  year: {
    level: "paper",
    oneOf: true,
    anyOf: anyTest,
    vocabulary: null,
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
    level: "paper",
    oneOf: true,
    anyOf: anyTest,
    vocabulary: null,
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
    level: "paper",
    oneOf: false,
    anyOf: anyTest,
    vocabulary: {
      read: "collections",
      keys: (path) => {
        const parts = path.split("/").map(searchFold);
        return parts.map((_, start) => parts.slice(start).join("/"));
      },
    },
    value: (typed, names) => {
      const { names: paths, ...mark } = lookedUp(
        names.get(searchFold(typed)),
        typed,
      );
      return {
        ...mark,
        test: (at) =>
          anyOf(paths.map((path) => `${at}collections.within(${quote(path)})`)),
        values: [],
      };
    },
  },
  color: {
    level: "annotation",
    oneOf: true,
    anyOf: (group) => colored(valuesOf(group)),
    vocabulary: null,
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
};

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
const LIST = /[,，]/u;

const isOperator = (text: string): text is (typeof OPERATORS)[number] =>
  (OPERATORS as readonly string[]).includes(text);

function hintsOf({ terms, skipped }: ParsedSearch<SearchKey>): SearchHint[] {
  const operators = new Set(
    terms
      .flat()
      .flatMap(({ text, quoted, excluded }) =>
        quoted || excluded || !isOperator(text) ? [] : [text],
      ),
  );
  return [
    ...[...operators].map((text): SearchHint => ({ kind: "operator", text })),
    ...(skipped.length > 0
      ? [{ kind: "skipped", text: "OR" } satisfies SearchHint]
      : []),
  ];
}

function listed(token: SearchToken<SearchKey>): SearchToken<SearchKey>[] {
  if (!KEYS[token.name].oneOf) return [token];
  const values = token.text.split(LIST).filter((value) => value !== "");
  return values.length === 0
    ? [token]
    : values.map((text) => ({ ...token, text }));
}

const termText = (term: SearchTerm): string => {
  const { text, quoted, excluded } = term;
  const plain = `${excluded ? "-" : ""}${quoted ? `"${text}"` : text}`;
  const read = parseSearch(plain, SEARCH_KEYS);
  const [only] = read.terms.length === 1 ? read.terms[0]! : [];
  const same =
    read.tokens.length === 0 &&
    read.skipped.length === 0 &&
    read.terms[0]?.length === 1 &&
    only?.text === text &&
    only.quoted === quoted &&
    only.excluded === excluded;
  return same ? plain : `${excluded ? "-" : ""}"${text}"`;
};

const groupText = (group: SearchGroup): string =>
  group.map(termText).join(" OR ");

/** One condition for a group: a group of a key with oneOf is all its positive conditions, so each part of the filter is one group. */
const joined = (group: SearchGroup<ResolvedCondition>): ResolvedCondition =>
  group.length === 1
    ? group[0]
    : { ...group[0], ...KEYS[group[0].key].anyOf(group) };

/** The test that holds where the test does not: a comparison with == turns to !=, so that the part stays a filter row. */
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

/** Where the fields of the paper, of the attachment of an annotation and of the annotation start, from the row and from an annotation of it. */
interface Place {
  readonly paper: "" | "item.";
  readonly annotationsAt: "row" | "relation";
  /** The attachment of the annotation `value` of the relation annotations. */
  readonly attachmentOfValue: string;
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

/** The test of one condition group, which is one filter row. */
function partOf(
  { paper, annotationsAt }: Place,
  words: boolean,
  condition: ResolvedCondition,
): string {
  const { key, values } = condition;
  if (KEYS[key].level === "paper") return condition.test(paper);
  if (annotationsAt === "row")
    return key === "tag" ? call("hasTag", values) : condition.test("");
  if (words) return condition.test("match.");
  return call(key === "tag" ? "hasTag" : "hasColor", values);
}

/** ADR 0138, rule 7: with no word on Items and Attachments, a positive color and a positive tag hold on one annotation, or the tag on its attachment or its paper. */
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

/** The filter of the conditions, one part for each group, in the order of the groups. */
function filterParts(
  place: Place,
  words: boolean,
  groups: readonly ResolvedCondition[],
): string[] {
  const positive = (key: SearchKey) =>
    groups.filter((condition) => condition.key === key && !condition.excluded);
  const [colors] = positive("color");
  const tags = positive("tag");
  const together =
    !words && place.annotationsAt === "relation" && colors && tags.length > 0
      ? new Set([colors, ...tags])
      : new Set<ResolvedCondition>();
  return groups.flatMap((condition) => {
    if (together.has(condition))
      return condition === groups.find((group) => together.has(group))
        ? [onOneAnnotation(place, colors!, tags)]
        : [];
    const test = partOf(place, words, condition);
    return [condition.excluded ? negated(test) : test];
  });
}

export function lowerSearch(
  dataset: QueryDataset["id"],
  terms: readonly SearchGroup[],
  conditions: readonly SearchGroup<ResolvedCondition>[],
): LoweredSearch {
  const words = terms.length > 0;
  const parts = filterParts(PLACES[dataset], words, conditions.map(joined));
  return {
    row: parts.length === 0 ? null : parts.join(" && "),
    rest: words ? terms.map(groupText).join(" ") : null,
  };
}

export interface SearchText {
  readonly text: string;
  /** The groups of words of the search, with or without - before them. */
  readonly terms: readonly SearchGroup[];
  readonly tokens: readonly SearchGroup<SearchToken<SearchKey>>[];
  readonly hints: readonly SearchHint[];
}

const kept = <Term extends { readonly excluded: boolean }>(
  terms: readonly Term[],
): SearchGroup<Term>[] => (isSearchGroup(terms) ? [terms] : []);

export function readSearch(text: string): SearchText | SearchProblem {
  const parsed = parseSearch(text, SEARCH_KEYS);
  const [part] = parsed.unsupported;
  if (part !== undefined) return { problem: "form", part };
  const terms = parsed.terms.flatMap((group) =>
    kept(group.filter((term) => WORD.test(searchFold(term.text)))),
  );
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
    const oneOf = KEYS[key].oneOf && !excluded;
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
  const lookups = new Map<keyof SearchVocabulary, Names>();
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
  const resolved = (token: SearchToken<SearchKey>): ResolvedCondition => {
    const { vocabulary: from, value } = KEYS[token.name];
    return {
      key: token.name,
      value: token.text,
      excluded: token.excluded,
      quoted: token.quoted,
      ...value(token.text, (from && lookups.get(from.read)) ?? NO_NAMES)!,
    };
  };
  const conditions = oneGroupForEachKey(
    tokens.map((group) => mapSearchGroup(group, resolved)),
  );
  return {
    text,
    terms,
    conditions,
    hints,
    ...lowerSearch(dataset, terms, conditions),
  };
});

export const searchAnswer = (
  { terms, conditions, row, rest, hints }: ResolvedSearch,
  indexes: readonly SearchIndexCoverage[],
): QuerySearch => ({
  terms,
  conditions: conditions.map((group) =>
    mapSearchGroup(
      group,
      ({ key, value, excluded, unknown }): SearchCondition => ({
        key,
        value,
        excluded,
        ...(unknown && { unknown }),
      }),
    ),
  ),
  filter: row,
  rest,
  hints,
  indexes,
});
