import { Effect } from "effect";

import { regex } from "@zotlit/config/regex";
import { annotationColorsForName } from "@zotlit/db";
import type {
  ItemQueryDatabase,
  ItemQueryReaderError,
} from "@zotlit/db/item-query";
import { searchFold } from "@zotlit/shared/search-fold";
import {
  parseSearch,
  parseYearSpan,
  SEARCH_KEYS,
} from "@zotlit/shared/search-string";
import type {
  SearchKey,
  SearchTerm,
  SearchToken,
} from "@zotlit/shared/search-string";
import { ITEM_TYPES } from "@zotlit/zotero-types/item-types";

import type { QueryDataset } from "./dataset.ts";
import type { SearchKind } from "./search.ts";
import { SEARCH_KINDS } from "./search.ts";

export interface SearchCondition {
  readonly key: SearchKey;
  /** The value as the search text gives it. */
  readonly value: string;
  readonly excluded: boolean;
  /** No Target Library has a tag, a collection, a type or a color of this name. */
  readonly unknown?: true;
}

/** A condition with its value looked up: remove one from a list and lower the list again for the query without it. */
export interface ResolvedCondition extends SearchCondition {
  readonly quoted: boolean;
  /** The test of one record, whose fields start with `at`: "", "item." or "value.". */
  readonly test: (at: string) => string;
  /** The exact stored values that a hit is tested on: tag names or color hex values. */
  readonly stored: readonly string[];
}

export interface SearchHint {
  readonly kind: "operator";
  readonly text: string;
}

/** The conditions that a search hit passes, tested by the search port on each hit. */
export interface HitCondition {
  /** The hit is an annotation of one of these colors (hex); null when no condition names a color. */
  readonly colors: readonly string[] | null;
  /** The hit is no annotation of these colors (hex). */
  readonly notColors: readonly string[];
  /** For each set: the hit or its paper has a tag of the set (exact names). */
  readonly tags: readonly (readonly string[])[];
  /** Neither the hit nor its paper has one of these tags. */
  readonly notTags: readonly string[];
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

export interface PlannedSearch extends LoweredSearch {
  readonly text: string;
  /** The words of the search, with or without - before them. */
  readonly terms: readonly SearchTerm[];
  readonly conditions: readonly ResolvedCondition[];
  readonly hints: readonly SearchHint[];
}

export type SearchProblem =
  | { readonly problem: "no-word"; readonly excluded: boolean }
  | { readonly problem: "year"; readonly value: string };

type Read<A> = Effect.Effect<A, ItemQueryReaderError, ItemQueryDatabase>;

/** The exact names of the Target Libraries. */
export interface SearchVocabulary {
  readonly tags: Read<readonly string[]>;
  /** Root-first paths with / between the names. */
  readonly collections: Read<readonly string[]>;
}

type Level = "paper" | "annotation" | "paper-or-annotation";
type Names = ReadonlyMap<string, readonly string[]>;
const NO_NAMES: Names = new Map();
type Value = Pick<ResolvedCondition, "unknown" | "test" | "stored">;

interface KeyRule {
  readonly level: Level;
  /** A closed set: a paper has one year and one type, and an annotation one color. The key more than one time, or a comma list, means one of them. */
  readonly oneOf: boolean;
  readonly vocabulary: {
    readonly read: keyof SearchVocabulary;
    /** The folded texts that find one stored name. */
    readonly keys: (name: string) => readonly string[];
  } | null;
  /** Null when the text is no value of the key. */
  readonly value: (typed: string, names: Names) => Value | null;
}

const quote = (text: string): string => JSON.stringify(text);

const anyOf = (tests: readonly string[]): string =>
  tests.length === 1 ? tests[0]! : `(${tests.join(" || ")})`;

const hasTag = (at: string, names: readonly string[]): string =>
  names.length === 1
    ? `${at}tags.contains(${quote(names[0]!)})`
    : `${at}tags.containsAny(${names.map(quote).join(", ")})`;

function lookedUp(found: readonly string[] | undefined, typed: string) {
  return {
    names: found ?? [typed],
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
    .map(([key, types]) => [key, [...new Set(types.map(({ name }) => name))]]),
);

const KEYS: { readonly [K in SearchKey]: KeyRule } = {
  tag: {
    level: "paper-or-annotation",
    oneOf: false,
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
  const keyed: Names = new Map(
    found.entries().map(([key, set]) => [key, [...set]]),
  );
  return keyed;
});

const WORD = /[\p{Alphabetic}\p{N}]/u;
const OPERATOR = /^(?:OR|AND|NOT|\|)$/u;
const LIST = /[,，]/u;

function hintsOf(terms: readonly SearchTerm[]): SearchHint[] {
  const texts = terms.flatMap(({ text, quoted, excluded }) => {
    if (quoted || excluded) return [];
    if (OPERATOR.test(text)) return [text];
    return [
      ...(text.startsWith("(") ? ["("] : []),
      ...(text.endsWith(")") ? [")"] : []),
    ];
  });
  return [...new Set(texts)].map((text) => ({ kind: "operator", text }));
}

/** Each value of a comma list of a closed set is a condition of its own. */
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
  const same =
    read.tokens.length === 0 &&
    read.terms.length === 1 &&
    read.terms[0]!.text === text &&
    read.terms[0]!.quoted === quoted &&
    read.terms[0]!.excluded === excluded;
  return same ? plain : `${excluded ? "-" : ""}"${text}"`;
};

const conditionText = ({
  key,
  value,
  quoted,
  excluded,
}: ResolvedCondition): string =>
  `${excluded ? "-" : ""}${key}:${quoted ? `"${value}"` : value}`;

const levelOf = (condition: ResolvedCondition): Level =>
  KEYS[condition.key].level;

const ofKey = (condition: ResolvedCondition): unknown =>
  KEYS[condition.key].oneOf ? condition.key : condition;

/** The conditions in the order of the text, each excluded one alone and negated, the others in the groups that `group` gives. */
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

/** One annotation holds the color and tag conditions together. A tag is on the annotation or on its paper; with no color, the paper alone can hold the tags. */
function annotationRow(
  paper: string,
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

interface Place {
  /** The start of the fields of the paper from the row. */
  readonly paper: string;
  /** row: the row is the annotation, so each condition tests the row. relation: the row has its annotations in `annotations`. */
  readonly annotations: "row" | "relation";
}

const PLACES: { readonly [Id in QueryDataset["id"]]: Place } = {
  items: { paper: "", annotations: "relation" },
  attachments: { paper: "item.", annotations: "relation" },
  annotations: { paper: "item.", annotations: "row" },
};

function lowerRow(
  { paper, annotations }: Place,
  conditions: readonly ResolvedCondition[],
  words: boolean,
): string | null {
  if (annotations === "row")
    return rowText(conditions, ofKey, (together) =>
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
      ofKey,
      (together) => onRecord(together, () => paper),
    );
  return rowText(
    conditions,
    (condition) =>
      levelOf(condition) === "paper" ? ofKey(condition) : ANNOTATION,
    (together) =>
      levelOf(together[0]!) === "paper"
        ? onRecord(together, () => paper)
        : annotationRow(paper, together),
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

/** The Filter Expression on the row, the search text that stays and the condition on the match, from the words and the conditions alone. */
export function lowerSearch(
  dataset: QueryDataset["id"],
  terms: readonly SearchTerm[],
  conditions: readonly ResolvedCondition[],
): LoweredSearch {
  const place = PLACES[dataset];
  const words = terms.length > 0;
  const onMatch =
    words && place.annotations === "relation"
      ? conditions.filter((condition) => levelOf(condition) !== "paper")
      : [];
  const hit = hitOf(onMatch);
  return {
    row: lowerRow(place, conditions, words),
    rest: words
      ? [...terms.map(termText), ...onMatch.map(conditionText)].join(" ")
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
  /** The words of the search, with or without - before them. */
  readonly terms: readonly SearchTerm[];
  readonly tokens: readonly SearchToken<SearchKey>[];
  readonly hints: readonly SearchHint[];
}

/** The words, the conditions and the hints of a search text, or the reason that it is no search. */
export function readSearch(text: string): SearchText | SearchProblem {
  const parsed = parseSearch(text, SEARCH_KEYS);
  const terms = parsed.terms.filter((term) => WORD.test(searchFold(term.text)));
  const tokens = parsed.tokens.flatMap(listed);
  if (
    !terms.some((term) => !term.excluded) &&
    (terms.length > 0 || tokens.length === 0)
  )
    return { problem: "no-word", excluded: terms.length > 0 };
  const invalid = tokens.find(
    ({ name, text }) =>
      KEYS[name].vocabulary === null &&
      KEYS[name].value(text, NO_NAMES) === null,
  );
  if (invalid) return { problem: "year", value: invalid.text };
  return { text, terms, tokens, hints: hintsOf(parsed.terms) };
}

/** Looks the values up in the names of the Target Libraries, and lowers the conditions. */
export const resolveSearch = Effect.fnUntraced(function* (
  dataset: QueryDataset["id"],
  { text, terms, tokens, hints }: SearchText,
  vocabulary: SearchVocabulary,
): Effect.fn.Return<PlannedSearch, ItemQueryReaderError, ItemQueryDatabase> {
  const lookups = new Map<keyof SearchVocabulary, Names>();
  for (const { name } of tokens) {
    const from = KEYS[name].vocabulary;
    if (from === null || lookups.has(from.read)) continue;
    const names = yield* vocabulary[from.read];
    const found = yield* lookup(names, from.keys);
    lookups.set(from.read, found);
  }
  const conditions = tokens.map((token): ResolvedCondition => {
    const { vocabulary: from, value } = KEYS[token.name];
    return {
      key: token.name,
      value: token.text,
      excluded: token.excluded,
      quoted: token.quoted,
      ...value(token.text, (from && lookups.get(from.read)) ?? NO_NAMES)!,
    };
  });
  return {
    text,
    terms,
    conditions,
    hints,
    ...lowerSearch(dataset, terms, conditions),
  };
});
