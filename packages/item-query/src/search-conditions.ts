import { Effect } from "effect";

import { regex } from "@zotlit/config/regex";
import { annotationColorsForName } from "@zotlit/db";
import type {
  ItemQueryDatabase,
  ItemQueryReaderError,
} from "@zotlit/db/item-query";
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
import { SEARCH_KINDS } from "./search.ts";

export interface ResolvedCondition extends SearchCondition {
  readonly quoted: boolean;
  /** The test of one record, whose fields start with `at`: "", "item." or "value.". */
  readonly test: (at: string) => string;
  /** The exact stored values that a hit is tested on: tag names or color hex values. */
  readonly stored: readonly string[];
}

export interface LoweredSearch {
  /** The Filter Expression of the conditions on the row. */
  readonly row: string | null;
  /** The search text that stays: the words, then the conditions on the match. */
  readonly rest: string | null;
  readonly hit: HitCondition | null;
  /** The kinds of unit that the conditions let a hit have. */
  readonly kinds: readonly SearchKind[];
}

export interface PlannedSearch
  extends LoweredSearch, Omit<SearchText, "tokens"> {
  /** The groups of the answer: the positive conditions of a key with oneOf are one group. */
  readonly conditions: readonly SearchGroup<ResolvedCondition>[];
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
type Value = Pick<ResolvedCondition, "unknown" | "test" | "stored">;

interface KeyRule {
  readonly level: Level;
  readonly oneOf: boolean;
  /** The test of a group of two or more values. */
  readonly anyOf: (
    group: SearchGroup<ResolvedCondition>,
  ) => Pick<ResolvedCondition, "test" | "stored">;
  readonly vocabulary: {
    readonly read: keyof SearchVocabulary;
    readonly keys: (name: string) => readonly string[];
  } | null;
  readonly value: (typed: string, names: Names) => Value | null;
}

const quote = (text: string): string => JSON.stringify(text);

const anyOf = (tests: readonly string[]): string =>
  tests.length === 1 ? tests[0]! : `(${tests.join(" || ")})`;

const hasTag = (at: string, names: readonly string[]): string =>
  names.length === 1
    ? `${at}tags.contains(${quote(names[0]!)})`
    : `${at}tags.containsAny(${names.map(quote).join(", ")})`;

const storedOf = (group: SearchGroup<ResolvedCondition>) => [
  ...new Set(group.flatMap(({ stored }) => stored)),
];

const anyTest = (group: SearchGroup<ResolvedCondition>) => ({
  test: (at: string) => anyOf(group.map((condition) => condition.test(at))),
  stored: storedOf(group),
});

function lookedUp(found: ReadonlySet<string> | undefined, typed: string) {
  return {
    names: found ? [...found].toSorted() : [typed],
    ...(found === undefined && { unknown: true as const }),
  };
}

const NAME_PARTS = /[^\p{L}\p{M}\p{N}]+/u;
const JOINED_NAME =
  /^[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]+$/u;
const HEX = regex("^#?(?<hex>[0-9a-f]{6})$", "u");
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
    anyOf: (group) => {
      const tags = storedOf(group);
      return { test: (at) => hasTag(at, tags), stored: tags };
    },
    vocabulary: { read: "tags", keys: (name) => [searchFold(name)] },
    value: (typed, names) => {
      const { names: tags, ...mark } = lookedUp(
        names.get(searchFold(typed)),
        typed,
      );
      return { ...mark, test: (at) => hasTag(at, tags), stored: tags };
    },
  },
  author: {
    level: "paper",
    oneOf: false,
    anyOf: anyTest,
    vocabulary: null,
    value: (typed) => {
      const folded = searchFold(typed);
      const words = folded.split(NAME_PARTS).filter((word) => word !== "");
      const tests = [
        `value.fold().split(${String(NAME_PARTS)}).containsAll(${(words.length > 0 ? words : [folded]).map(quote).join(", ")})`,
        ...(JOINED_NAME.test(folded)
          ? [
              `value.fold().split(" ").reverse().join("") == ${quote(folded)}`,
              `value.fold().split(" ").join("") == ${quote(folded)}`,
            ]
          : []),
      ];
      return {
        test: (at) => `${at}creators.filter(${tests.join(" || ")}).length > 0`,
        stored: [],
      };
    },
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
            : [
                ...(from === null ? [] : [`${at}date.year >= ${from}`]),
                ...(to === null ? [] : [`${at}date.year <= ${to}`]),
              ].join(" && "),
        stored: [],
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
        stored: [],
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
        stored: [],
      };
    },
  },
  color: {
    level: "annotation",
    oneOf: true,
    anyOf: anyTest,
    vocabulary: null,
    value: (typed) => {
      const folded = searchFold(typed);
      const hex = HEX.exec(folded)?.groups.hex;
      if (hex !== undefined)
        return {
          test: (at) => `${at}color == ${quote(`#${hex}`)}`,
          stored: [`#${hex}`],
        };
      const stored = annotationColorsForName(folded).map((color) =>
        color.toLowerCase(),
      );
      const name = stored.length > 0 ? folded : typed;
      return {
        ...(stored.length === 0 && { unknown: true }),
        test: (at) => `${at}colorName == ${quote(name)}`,
        stored,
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

const groupText = <Term extends { readonly excluded: boolean }>(
  group: SearchGroup<Term>,
  text: (term: Term) => string,
): string => group.map(text).join(" OR ");

const conditionText = ({
  key,
  value,
  quoted,
  excluded,
}: ResolvedCondition): string =>
  `${excluded ? "-" : ""}${key}:${quoted ? `"${value}"` : value}`;

const levelOf = (condition: ResolvedCondition): Level =>
  KEYS[condition.key].level;

const self = (condition: ResolvedCondition): unknown => condition;

/** One condition for a group: a group of a key with oneOf is all its positive conditions, so each part of the row is one group. */
const joined = (group: SearchGroup<ResolvedCondition>): ResolvedCondition =>
  group.length === 1
    ? group[0]
    : { ...group[0], ...KEYS[group[0].key].anyOf(group) };

function rowText(
  conditions: readonly ResolvedCondition[],
  group: (condition: ResolvedCondition) => unknown,
  test: (together: readonly ResolvedCondition[]) => string,
): string | null {
  const parts = Map.groupBy(conditions, (condition) =>
    condition.excluded ? condition : group(condition),
  )
    .values()
    .map((together) =>
      together[0]!.excluded ? `!(${test(together)})` : test(together),
    )
    .toArray();
  return parts.length === 0 ? null : parts.join(" && ");
}

const onRecord = (
  together: readonly ResolvedCondition[],
  at: (condition: ResolvedCondition) => string,
): string => anyOf(together.map((condition) => condition.test(at(condition))));

function onOneAnnotation(
  paper: PaperFields,
  conditions: readonly ResolvedCondition[],
): string {
  const colors = conditions.filter(({ key }) => key === "color");
  const tags = conditions.filter(({ key }) => key === "tag");
  if (colors.length === 0 && tags.length === 1)
    return `(${tags[0]!.test(paper)} || annotations.filter(${tags[0]!.test("value.")}).length > 0)`;
  const each = [
    ...(colors.length > 0 ? [onRecord(colors, () => "value.")] : []),
    ...tags.map((tag) => `(${tag.test("value.")} || ${tag.test(paper)})`),
  ];
  const one = `annotations.filter(${each.join(" && ")}).length > 0`;
  return colors.length > 0
    ? one
    : `(${tags.map((tag) => tag.test(paper)).join(" && ")} || ${one})`;
}

const ANNOTATION = Symbol("annotation");

type PaperFields = "" | "item.";

interface Place {
  readonly paper: PaperFields;
  readonly annotationsAt: "row" | "relation";
}

const PLACES: { readonly [Id in QueryDataset["id"]]: Place } = {
  items: { paper: "", annotationsAt: "relation" },
  attachments: { paper: "item.", annotationsAt: "relation" },
  annotations: { paper: "item.", annotationsAt: "row" },
};

function lowerRow(
  { paper, annotationsAt }: Place,
  conditions: readonly ResolvedCondition[],
  words: boolean,
): string | null {
  if (annotationsAt === "row")
    return rowText(conditions, self, (together) =>
      anyOf(
        together.map((condition) => {
          const level = levelOf(condition);
          if (level === "paper") return condition.test(paper);
          if (level === "annotation") return condition.test("");
          return `(${condition.test("")} || ${condition.test(paper)})`;
        }),
      ),
    );
  if (words)
    return rowText(
      conditions.filter((condition) => levelOf(condition) === "paper"),
      self,
      (together) => onRecord(together, () => paper),
    );
  return rowText(
    conditions,
    (condition) => (levelOf(condition) === "paper" ? condition : ANNOTATION),
    (together) =>
      levelOf(together[0]!) === "paper"
        ? onRecord(together, () => paper)
        : onOneAnnotation(paper, together),
  );
}

function hitOf(on: readonly ResolvedCondition[]): HitCondition | null {
  if (on.length === 0) return null;
  const stored = (key: SearchKey, excluded: boolean) =>
    on
      .filter(
        (condition) => condition.key === key && condition.excluded === excluded,
      )
      .map((condition) => condition.stored);
  const colors = stored("color", false);
  return {
    colors: colors.length === 0 ? null : [...new Set(colors.flat())],
    notColors: [...new Set(stored("color", true).flat())],
    tags: stored("tag", false),
    notTags: [...new Set(stored("tag", true).flat())],
  };
}

export function lowerSearch(
  dataset: QueryDataset["id"],
  terms: readonly SearchGroup[],
  conditions: readonly SearchGroup<ResolvedCondition>[],
): LoweredSearch {
  const place = PLACES[dataset];
  const words = terms.length > 0;
  const onMatch =
    words && place.annotationsAt === "relation"
      ? conditions.filter(([condition]) => levelOf(condition) !== "paper")
      : [];
  const hit = hitOf(onMatch.map(joined));
  return {
    row: lowerRow(place, conditions.map(joined), words),
    rest: words
      ? [
          ...terms.map((group) => groupText(group, termText)),
          ...onMatch.map((group) => groupText(group, conditionText)),
        ].join(" ")
      : null,
    hit,
    kinds:
      hit?.colors == null
        ? SEARCH_KINDS
        : SEARCH_KINDS.filter((kind) => kind === "annotation"),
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
): Effect.fn.Return<PlannedSearch, ItemQueryReaderError, ItemQueryDatabase> {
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
  { terms, conditions, row, rest, hints }: PlannedSearch,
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
