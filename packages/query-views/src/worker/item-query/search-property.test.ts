import type {
  OracleCondition,
  OracleGroup,
} from "#__fixtures__/item-query/search-condition-oracle.ts";
import type { OracleUnit } from "#__fixtures__/item-query/search-oracle.ts";
import type { SearchReads } from "#__fixtures__/item-query/search-scenario.ts";
import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Schema } from "effect";

import { parseExpressionAst } from "@zotlit/filter-expression";
import type { ExpressionNode } from "@zotlit/filter-expression";
import type { ItemQueryRequest, QueryDataset } from "@zotlit/item-query";
import {
  ANNOTATIONS,
  ATTACHMENTS,
  ITEMS,
  ItemQueryError,
} from "@zotlit/item-query";
import { searchFold } from "@zotlit/shared/search-fold";
import {
  isSearchGroup,
  parseSearch,
  SEARCH_KEYS,
} from "@zotlit/shared/search-string";
import type { SearchGroup } from "@zotlit/shared/search-string";
import {
  filterFields,
  parseFilterRow,
} from "@zotlit/template-workbench/core/filter-fields/index.ts";
import type { FilterField } from "@zotlit/template-workbench/core/filter-fields/index.ts";
import { ITEM_TYPES } from "@zotlit/zotero-types/item-types";

import {
  conditionModel,
  isUnknown,
  readConditionFacts,
} from "#__fixtures__/item-query/search-condition-oracle.ts";
import {
  readOracleUnits,
  readTrashed,
  rowOf,
  tokenizer,
  unitMatcher,
} from "#__fixtures__/item-query/search-oracle.ts";
import {
  answeredRows,
  FIXTURE_LIBRARY,
  indexedKeyOf,
  openSearchDatabase,
  searchReads,
} from "#__fixtures__/item-query/search-scenario.ts";

const WORD = /[\p{Alphabetic}\p{N}]/u;

/** The groups of words that the engine reads: each term with a letter or a number, and each group with a term left. */
const wordGroups = (groups: readonly SearchGroup[]): SearchGroup[] =>
  groups.flatMap((group) => {
    const kept = group.filter((term) => WORD.test(searchFold(term.text)));
    return isSearchGroup(kept) ? [kept] : [];
  });

/** Joins some neighbours with OR, and puts some groups in parentheses. */
function withGroups(terms: readonly string[], next: () => number): string {
  const parts: string[] = [];
  for (const term of terms)
    if (parts.length > 0 && next() < 0.35)
      parts.push(`${parts.pop()!} OR ${term}`);
    else parts.push(term);
  return parts
    .map((part) => (part.includes(" OR ") && next() < 0.4 ? `(${part})` : part))
    .join(" ");
}
/** The parts of the filter of the answer: the operands of its top-level &&, where a >= part and a <= part of one field after it are one "between" row. */
function filterParts(text: string, fields: readonly FilterField[]): string[] {
  const operands: string[] = [];
  const visit = (node: ExpressionNode): void => {
    if (node.type === "binary" && node.operator === "&&") {
      visit(node.left);
      visit(node.right);
    } else operands.push(text.slice(node.from, node.to));
  };
  const { ast } = parseExpressionAst(text);
  if (ast) visit(ast);
  const parts: string[] = [];
  for (let at = 0; at < operands.length; at++) {
    const pair =
      at + 1 < operands.length
        ? `${operands[at]} && ${operands[at + 1]}`
        : null;
    if (pair !== null && parseFilterRow(pair, fields)?.operator === "between") {
      parts.push(pair);
      at++;
    } else parts.push(operands[at]!);
  }
  return parts;
}

/** A part with no row kind yet (design-b of S1-6c): "is one of" or "within one of" (an || in parentheses, with or without !), and the one entry of rule 7 (annotations.filter(...)). */
function leftOut(part: string): boolean {
  let { ast } = parseExpressionAst(part);
  if (ast?.type === "unary" && ast.operator === "!") ast = ast.operand;
  if (ast?.type === "group")
    return ast.expression.type === "binary" && ast.expression.operator === "||";
  return part.startsWith("annotations.filter(");
}

const SEED = 0x5e_a7_c4;
const SEARCHES = 2000;

type FilterRequest = Pick<ItemQueryRequest, "filter" | "formulas" | "context">;

interface ScenarioRequests {
  readonly request: Omit<ItemQueryRequest, "libraries">;
  readonly dataset?: QueryDataset;
  readonly now?: string;
}

const fixturesOfItemQuery = (name: string) =>
  new URL(
    `src/__fixtures__/${name}`,
    import.meta.resolve("@zotlit/item-query/package.json"),
  ).href;

const scenarioFilters = Effect.promise(async () => {
  const [items, relations, annotations, attachments] = await Promise.all([
    import(fixturesOfItemQuery("scenario-queries.ts")) as Promise<{
      SCENARIO_QUERIES: readonly ScenarioRequests[];
    }>,
    import(fixturesOfItemQuery("relation-scenario-queries.ts")) as Promise<{
      RELATION_SCENARIO_QUERIES: readonly ScenarioRequests[];
    }>,
    import(fixturesOfItemQuery("annotation-scenario-queries.ts")) as Promise<{
      ANNOTATION_SCENARIO_QUERIES: readonly ScenarioRequests["request"][];
    }>,
    import(fixturesOfItemQuery("attachment-scenario-queries.ts")) as Promise<{
      ATTACHMENT_SCENARIO_QUERIES: readonly ScenarioRequests["request"][];
    }>,
  ]);
  const of = (dataset: QueryDataset) => [
    ...(dataset === ITEMS
      ? items.SCENARIO_QUERIES.filter((query) => query.now === undefined)
      : []),
    ...relations.RELATION_SCENARIO_QUERIES.filter(
      (query) => query.dataset!.id === dataset.id,
    ),
    ...(dataset === ANNOTATIONS
      ? annotations.ANNOTATION_SCENARIO_QUERIES
      : []
    ).map((request) => ({ request })),
    ...(dataset === ATTACHMENTS
      ? attachments.ATTACHMENT_SCENARIO_QUERIES
      : []
    ).map((request) => ({ request })),
  ];
  return new Map(
    [ITEMS, ANNOTATIONS, ATTACHMENTS].map((dataset) => {
      const filters = new Map<string, FilterRequest>();
      for (const { request } of of(dataset))
        if (request.filter !== undefined)
          filters.set(
            JSON.stringify([request.filter, request.context ?? null]),
            {
              filter: request.filter,
              ...(request.formulas && { formulas: request.formulas }),
              ...(request.context && { context: request.context }),
            },
          );
      return [dataset, [...filters.values()]] as const;
    }),
  );
});

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const HAN = /\p{sc=Han}+/gu;

function searchStrings(
  units: readonly OracleUnit[],
  tokens: (text: string) => readonly string[],
) {
  const next = random(SEED);
  const pick = <A>(from: readonly A[]): A =>
    from[Math.floor(next() * from.length)]!;
  const vocabulary = (texts: readonly string[]) => {
    const runs = texts.map((text) =>
      text
        .replaceAll('"', "")
        .split(/\s+/)
        .filter((word) => word !== ""),
    );
    const folded = [...new Set(texts.flatMap((text) => tokens(text)))].filter(
      (token) => !/\p{sc=Han}/u.test(token),
    );
    return {
      runs: runs.filter((run) => run.length >= 2),
      words: [...new Set(runs.flat())],
      folded,
      long: folded.filter((token) => Array.from(token).length >= 6),
      han: texts.flatMap((text) =>
        Array.from(text.matchAll(HAN), ([run]) => run),
      ),
    };
  };
  const unitTexts = units
    .map((unit) => Object.values(unit.texts).filter((text) => text !== ""))
    .filter((texts) => texts.length > 0);
  const every = vocabulary(unitTexts.flat());
  const fourOfLonger = every.folded.filter(
    (token) =>
      token.length === 4 &&
      every.folded.some((other) => other.length > 4 && other.startsWith(token)),
  );
  type Vocabulary = ReturnType<typeof vocabulary>;
  const terms: readonly ((from: Vocabulary) => string | null)[] = [
    (from) => (from.words.length > 0 ? pick(from.words) : null),
    (from) => (from.folded.length > 0 ? pick(from.folded) : null),
    (from) => {
      if (from.long.length === 0) return null;
      const token = Array.from(pick(from.long));
      return token
        .slice(0, 5 + Math.floor(next() * (token.length - 5)))
        .join("");
    },
    (from) => {
      if (from.folded.length === 0) return null;
      const token = Array.from(pick(from.folded));
      return token
        .slice(0, 1 + Math.floor(next() * Math.min(4, token.length)))
        .join("");
    },
    (from) => {
      if (from.runs.length === 0) return null;
      const run = pick(from.runs);
      const start = Math.floor(next() * (run.length - 1));
      return `"${run.slice(start, start + 2 + Math.floor(next() * 2)).join(" ")}"`;
    },
    () => `-${pick(every.folded)}`,
    (from) => {
      if (from.han.length === 0) return null;
      const run = Array.from(pick(from.han));
      const start = Math.floor(next() * run.length);
      return run.slice(start, start + 1 + Math.floor(next() * 4)).join("");
    },
    () => pick(fourOfLonger),
    () => pick(["zzqx", "quillon", "méthode"]),
  ];
  return Array.from({ length: SEARCHES }, () => {
    const from = next() < 0.6 ? vocabulary(pick(unitTexts)) : every;
    const count = 1 + Math.floor(next() * next() * 5);
    const search: string[] = [];
    while (search.length < count) {
      const term = pick(terms)(from);
      if (term !== null) search.push(term);
    }
    return { search: withGroups(search, next), draw: next() };
  });
}

const CONDITION_SEARCHES = 1000;

const MARKED = `
  update itemAnnotations set color = '#FF6666' where itemID in (select itemID from items where key = 'ANN2HGHT');
  update itemAnnotations set color = '#ff6666' where itemID in (select itemID from items where key = 'ANN2GRUP');
  update itemAnnotations set color = '#5FB236' where itemID in (select itemID from items where key = 'ANN2NOTE');
  insert into tags (name) values ('theory');
  insert into itemTags (itemID, tagID, type)
    select itemID, (select tagID from tags where name = 'theory'), 0 from items where key in ('ANN2HGHT', 'BK2MNTH2', 'ANN2CJK2');`;

const conditionValues = (): Readonly<
  Record<OracleCondition["key"], readonly string[]>
> => ({
  tag: [
    "to-read",
    "TO-READ",
    "methods",
    "method",
    "tie",
    "Eclair",
    "THEORY",
    "group-only",
    "attachment-method",
    "nowhere",
  ],
  author: [
    "lovelace",
    "Ada Lovelace",
    "Lovelace Ada",
    "hopper",
    "grace",
    "World Health",
    "turing",
    "unal",
    "zoe",
    "same sam",
    "lov",
    "nobody",
  ],
  year: [
    "2018",
    "2019",
    "2020",
    "2021",
    "2022",
    "2024",
    "2019..2021",
    "2021..2019",
    "2022..",
    "..2019",
    "1990",
  ],
  type: [
    "journalArticle",
    "book",
    "JOURNAL-ARTICLE",
    ...["bookSection", "report", "conferencePaper"].flatMap((name) => {
      const type = ITEM_TYPES.find((entry) => entry.name === name)!;
      return [name, ...Object.values(type.labels)];
    }),
    "novel",
  ],
  collection: [
    "methods",
    "Thesis/Methods",
    "teaching/METHODS",
    "thesis",
    "Teaching",
    "old",
    "archive",
    "nowhere",
  ],
  color: ["yellow", "red", "green", "#123456", "#FFD400", "blue", "pink"],
});

const ONE_OF = new Set<OracleCondition["key"]>(["year", "type", "color"]);

interface ConditionSearch {
  readonly search: string;
  readonly words: string;
  readonly conditions: readonly OracleGroup[];
  readonly draw: number;
}

/** The groups of the answer (ADR 0138, rule 10): the positive conditions of year, type or color are one group, at the place of the first. */
function answerGroups(groups: readonly OracleGroup[]): OracleGroup[] {
  const merged: OracleCondition[][] = [];
  const ofKey = new Map<OracleCondition["key"], OracleCondition[]>();
  for (const group of groups) {
    const [{ key, excluded }] = group as [OracleCondition];
    const oneOf = ONE_OF.has(key) && !excluded;
    const known = oneOf ? ofKey.get(key) : undefined;
    if (known) {
      known.push(...group);
      continue;
    }
    const list = [...group];
    if (oneOf) ofKey.set(key, list);
    merged.push(list);
  }
  return merged;
}

function conditionSearches(
  wordSearches: readonly string[],
  annotationWords: readonly (readonly string[])[],
  values: Readonly<Record<OracleCondition["key"], readonly string[]>>,
): ConditionSearch[] {
  const next = random(SEED + 1);
  const pick = <A>(from: readonly A[]): A =>
    from[Math.floor(next() * from.length)]!;
  const keys = Object.keys(values) as OracleCondition["key"][];
  return Array.from({ length: CONDITION_SEARCHES }, () => {
    const conditions: OracleCondition[][] = [];
    const tokens: string[] = [];
    const count = 1 + Math.floor(next() * next() * 3);
    for (let index = 0; index < count; index++) {
      const key = pick(keys);
      const written = () =>
        `${pick([key, key.toUpperCase(), key[0]!.toUpperCase() + key.slice(1)])}${next() < 0.1 ? "：" : ":"}`;
      const quoted = (text: string) => (/\s/u.test(text) ? `"${text}"` : text);
      if (next() < 0.3) {
        const either = Array.from({ length: 2 + Math.floor(next() * 2) }, () =>
          pick(values[key]),
        );
        conditions.push(
          either.map((value) => ({ key, value, excluded: false })),
        );
        const joined = either
          .map((value) => `${written()}${quoted(value)}`)
          .join(" OR ");
        tokens.push(next() < 0.4 ? `(${joined})` : joined);
        continue;
      }
      const excluded = next() < 0.3;
      const listed =
        ONE_OF.has(key) && next() < 0.25
          ? [pick(values[key]), pick(values[key])]
          : [pick(values[key])];
      const listedConditions = listed.map((value) => ({
        key,
        value,
        excluded,
      }));
      if (excluded)
        conditions.push(...listedConditions.map((condition) => [condition]));
      else conditions.push(listedConditions);
      tokens.push(
        `${excluded ? "-" : ""}${written()}${quoted(listed.join(pick([",", "，"])))}`,
      );
    }
    const onMatch = conditions.some(
      ([condition]) => condition!.key === "color" || condition!.key === "tag",
    );
    const own = pick(annotationWords);
    const words =
      onMatch && own.length > 0 && next() < 0.6
        ? withGroups([pick(own), ...(next() < 0.4 ? [pick(own)] : [])], next)
        : next() < 0.7
          ? pick(wordSearches)
          : "";
    const parts = next() < 0.5 ? [words, ...tokens] : [...tokens, words];
    return {
      search: parts.filter((part) => part !== "").join(" "),
      words,
      conditions,
      draw: next(),
    };
  });
}

interface Difference {
  readonly dataset: string;
  readonly search: string;
  readonly filter: FilterRequest | null;
  readonly engine: unknown;
  readonly model: unknown;
}

const skip =
  FIXTURE_LIBRARY === null
    ? ` (skipped: packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch})`
    : "";

describe.skipIf(FIXTURE_LIBRARY === null)(
  `the search of ZotLit Query${skip}`,
  () => {
    it.effect(
      "gives the rows and the groups of words of a plain model of the search units for 2,000 random searches with OR groups and random filters on each dataset",
      () =>
        Effect.gen(function* () {
          using database = openSearchDatabase();
          const reads: SearchReads = yield* searchReads(database.db);
          const tokens = tokenizer(database.sqlite);
          const units = readOracleUnits(database.sqlite);
          const trashed = readTrashed(database.sqlite);
          const filters = yield* scenarioFilters;
          const searches = searchStrings(units, tokens);
          const differences: Difference[] = [];
          let compared = 0;
          let grouped = 0;
          let refused = 0;
          for (const dataset of [ITEMS, ANNOTATIONS, ATTACHMENTS]) {
            const universes = new Map<
              FilterRequest | null,
              ReadonlySet<string> | null
            >();
            const usable = filters.get(dataset)!;
            const universe = Effect.fnUntraced(function* (
              filter: FilterRequest | null,
            ) {
              if (!universes.has(filter)) {
                const { exit } = yield* reads.query(dataset, {
                  ...filter,
                  fields: [],
                  limit: null,
                });
                universes.set(
                  filter,
                  Exit.isSuccess(exit)
                    ? new Set(exit.value.rows!.map((row) => row.indexedKey))
                    : null,
                );
              }
              return universes.get(filter)!;
            });
            for (const { search, draw } of searches) {
              const filter =
                draw < 0.3 ? null : usable[Math.floor(draw * usable.length)]!;
              const rows = yield* universe(filter);
              if (rows === null) continue;
              const answer = yield* reads.query(dataset, {
                search,
                ...filter,
                fields: [],
                limit: null,
              });
              const parsed = parseSearch(search, SEARCH_KEYS);
              if (parsed.tokens.length > 0) continue;
              const terms = wordGroups(parsed.terms);
              const differ = (engine: unknown, model: unknown) =>
                differences.push({
                  dataset: dataset.id,
                  search,
                  filter,
                  engine,
                  model,
                });
              if (
                parsed.unsupported.length > 0 ||
                !terms.flat().some((term) => !term.excluded)
              ) {
                refused++;
                const failure = Exit.isFailure(answer.exit)
                  ? Cause.findErrorOption(answer.exit.cause)
                  : null;
                const code =
                  failure === null
                    ? answeredRows(answer)
                    : failure._tag === "Some" &&
                        Schema.is(ItemQueryError)(failure.value)
                      ? failure.value.code
                      : "a failure that is not an ItemQueryError";
                if (code !== "invalid-search") differ(code, "invalid-search");
                continue;
              }
              if (Exit.isFailure(answer.exit)) {
                differ(String(answer.exit.cause), "rows");
                continue;
              }
              if (
                JSON.stringify(answer.exit.value.search!.terms) !==
                JSON.stringify(terms)
              )
                differ({ terms: answer.exit.value.search!.terms }, { terms });
              if (terms.some((group) => group.length > 1)) grouped++;
              const matcher = unitMatcher(terms, tokens);
              const cut = answer.exit.value.search!.indexes.some(
                (index) => index.cut,
              );
              if (matcher.cut || cut) {
                if (matcher.cut !== cut) differ({ cut }, { cut: matcher.cut });
                continue;
              }
              const model = [
                ...new Set(
                  units.flatMap((unit) => {
                    if (!matcher.matches(unit)) return [];
                    const row = rowOf(dataset.id, unit, trashed);
                    if (row === null) return [];
                    const key = indexedKeyOf(database.sqlite, row);
                    return rows.has(key) ? [key] : [];
                  }),
                ),
              ].toSorted();
              const engine = answeredRows(answer).toSorted();
              compared++;
              if (JSON.stringify(engine) !== JSON.stringify(model))
                differ(engine, model);
            }
          }
          expect(differences.slice(0, 5)).toEqual([]);
          expect({
            compared: compared > SEARCHES,
            grouped: grouped > SEARCHES / 4,
            refused: refused > 30,
          }).toEqual({ compared: true, grouped: true, refused: true });
        }).pipe(Effect.scoped),
      600_000,
    );

    it.effect(
      "gives the rows, the matches and the groups of a plain model of ADR 0138 for 1,000 random searches with conditions and OR groups on each dataset, a rest with words only, a filter of rows, and the same answer for the rest of the search with the filter of its conditions",
      () =>
        Effect.gen(function* () {
          using database = openSearchDatabase();
          database.sqlite.exec(MARKED);
          const reads: SearchReads = yield* searchReads(database.db);
          const tokens = tokenizer(database.sqlite);
          const units = readOracleUnits(database.sqlite);
          const trashed = readTrashed(database.sqlite);
          const facts = readConditionFacts(database.sqlite);
          const filters = yield* scenarioFilters;
          const searches = conditionSearches(
            searchStrings(units, tokens).map(({ search }) => search),
            units
              .filter(({ kind }) => kind === "annotation")
              .map(({ fields }) =>
                fields.flat().filter((token) => !/\p{sc=Han}/u.test(token)),
              ),
            conditionValues(),
          );
          const itemIDOf = new Map(
            (
              database.sqlite.prepare("select itemID from items").all() as {
                itemID: number;
              }[]
            ).map(({ itemID }) => [
              indexedKeyOf(database.sqlite, itemID),
              itemID,
            ]),
          );
          const differences: Difference[] = [];
          const counts = {
            rows: 0,
            matched: 0,
            roundTrips: 0,
            grouped: 0,
            parts: 0,
            leftOut: 0,
          };
          for (const dataset of [ITEMS, ANNOTATIONS, ATTACHMENTS]) {
            const universes = new Map<
              FilterRequest | null,
              ReadonlySet<string> | null
            >();
            const usable = filters.get(dataset)!;
            const universe = Effect.fnUntraced(function* (
              filter: FilterRequest | null,
            ) {
              if (!universes.has(filter)) {
                const { exit } = yield* reads.query(dataset, {
                  ...filter,
                  fields: [],
                  limit: null,
                });
                universes.set(
                  filter,
                  Exit.isSuccess(exit)
                    ? new Set(exit.value.rows!.map((row) => row.indexedKey))
                    : null,
                );
              }
              return universes.get(filter)!;
            });
            for (const { search, words, conditions, draw } of searches) {
              const filter =
                draw < 0.3 ? null : usable[Math.floor(draw * usable.length)]!;
              const rows = yield* universe(filter);
              if (rows === null) continue;
              const read = parseSearch(words, []);
              const terms = wordGroups(read.terms);
              const withWords = terms.length > 0;
              const fields = withWords ? ["matchCount", "matches"] : [];
              const answer = yield* reads.query(dataset, {
                search,
                ...filter,
                fields,
                limit: null,
              });
              const differ = (engine: unknown, model: unknown) =>
                differences.push({
                  dataset: dataset.id,
                  search,
                  filter,
                  engine,
                  model,
                });
              if (
                read.unsupported.length > 0 ||
                (withWords && !terms.flat().some((term) => !term.excluded))
              ) {
                const failure = Exit.isFailure(answer.exit)
                  ? Cause.findErrorOption(answer.exit.cause)
                  : null;
                const code =
                  failure !== null &&
                  failure._tag === "Some" &&
                  Schema.is(ItemQueryError)(failure.value)
                    ? failure.value.code
                    : "no invalid-search";
                if (code !== "invalid-search") differ(code, "invalid-search");
                continue;
              }
              if (Exit.isFailure(answer.exit)) {
                differ(String(answer.exit.cause), "rows");
                continue;
              }
              const result = answer.exit.value;
              const told = result.search!;
              const expected = answerGroups(conditions).map((group) =>
                group.map((condition) => ({
                  ...condition,
                  ...(isUnknown(facts, condition) && { unknown: true }),
                })),
              );
              if (
                JSON.stringify({
                  conditions: told.conditions,
                  terms: told.terms,
                }) !== JSON.stringify({ conditions: expected, terms })
              )
                differ(
                  { conditions: told.conditions, terms: told.terms },
                  { conditions: expected, terms },
                );
              if (conditions.some((group) => group.length > 1))
                counts.grouped++;
              if (
                told.rest !== null &&
                parseSearch(told.rest, SEARCH_KEYS).tokens.length > 0
              )
                differ({ rest: told.rest }, "a rest with words only");
              const rowFields = filterFields(dataset.id, { search: withWords });
              for (const part of told.filter === null
                ? []
                : filterParts(told.filter, rowFields)) {
                if (parseFilterRow(part, rowFields) !== null) counts.parts++;
                else if (leftOut(part)) counts.leftOut++;
                else differ({ part }, "a filter row");
              }

              const lowered = [filter?.filter, told.filter].filter(
                (part) => part != null,
              );
              const again = yield* reads.query(dataset, {
                ...filter,
                ...(told.rest === null ? {} : { search: told.rest }),
                ...(lowered.length > 0 && {
                  filter: lowered.map((part) => `(${part})`).join(" && "),
                }),
                fields,
                limit: null,
              });
              counts.roundTrips++;
              const same =
                Exit.isSuccess(again.exit) &&
                JSON.stringify(again.exit.value.rows) ===
                  JSON.stringify(result.rows);
              if (!same)
                differ(
                  {
                    roundTrip: Exit.isSuccess(again.exit)
                      ? again.exit.value.rows
                      : String(again.exit.cause),
                  },
                  { roundTrip: result.rows },
                );

              const model = conditionModel(facts, {
                dataset: dataset.id,
                conditions,
                words: withWords,
              });
              if (!withWords) {
                if (told.indexes.length > 0 || told.rest !== null)
                  differ(
                    { indexes: told.indexes, rest: told.rest },
                    { indexes: [], rest: null },
                  );
                const engine = answeredRows(answer).toSorted();
                const kept = [...rows]
                  .filter((key) => model.row(itemIDOf.get(key)!))
                  .toSorted();
                counts.rows++;
                if (JSON.stringify(engine) !== JSON.stringify(kept))
                  differ(engine, kept);
                continue;
              }
              const matcher = unitMatcher(terms, tokens);
              const cut = told.indexes.some((index) => index.cut);
              if (matcher.cut || cut) {
                if (matcher.cut !== cut) differ({ cut }, { cut: matcher.cut });
                continue;
              }
              const byRow = new Map<string, Set<string>>();
              for (const unit of units) {
                if (!matcher.matches(unit) || !model.unit(unit)) continue;
                const row = rowOf(dataset.id, unit, trashed);
                if (row === null || !model.row(row)) continue;
                const key = indexedKeyOf(database.sqlite, row);
                if (!rows.has(key)) continue;
                byRow.set(
                  key,
                  (byRow.get(key) ?? new Set()).add(`${unit.kind} ${unit.key}`),
                );
              }
              counts.rows++;
              const engine = (result.rows ?? []).map((row) => ({
                key: row.indexedKey,
                count: row.values.matchCount,
                matches: (
                  row.values.matches as readonly { kind: string; key: string }[]
                ).map(({ kind, key }) => `${kind} ${key}`),
              }));
              const keys = engine.map(({ key }) => key).toSorted();
              if (
                JSON.stringify(keys) !==
                JSON.stringify([...byRow.keys()].toSorted())
              ) {
                differ(keys, [...byRow.keys()].toSorted());
                continue;
              }
              for (const { key, count, matches } of engine) {
                const own = byRow.get(key)!;
                counts.matched++;
                if (
                  count !== own.size ||
                  matches.some((match) => !own.has(match))
                )
                  differ(
                    { key, count, matches },
                    { count: own.size, units: [...own] },
                  );
              }
            }
          }
          expect(differences.slice(0, 5)).toEqual([]);
          expect({
            rows: counts.rows > CONDITION_SEARCHES * 2,
            matched: counts.matched > 250,
            roundTrips: counts.roundTrips > CONDITION_SEARCHES * 2,
            grouped: counts.grouped > CONDITION_SEARCHES / 2,
            parts: counts.parts > counts.leftOut,
          }).toEqual({
            rows: true,
            matched: true,
            roundTrips: true,
            grouped: true,
            parts: true,
          });
        }).pipe(Effect.scoped),
      600_000,
    );
  },
);
