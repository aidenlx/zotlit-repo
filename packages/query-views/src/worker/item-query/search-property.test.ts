import type {
  OracleCondition,
  OracleGroup,
} from "#__fixtures__/item-query/search-condition-oracle.ts";
import type { FilterRequest } from "#__fixtures__/item-query/search-generators.ts";
import type { SearchReads } from "#__fixtures__/item-query/search-scenario.ts";
import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Schema } from "effect";

import { parseExpressionAst } from "@zotlit/filter-expression";
import type { ExpressionNode } from "@zotlit/filter-expression";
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
import { layerFullTextItemSearch } from "@zotlit/zotero-reads/worker/item-search.ts";

import {
  conditionModel,
  isUnknown,
  readConditionFacts,
} from "#__fixtures__/item-query/search-condition-oracle.ts";
import {
  CONDITION_SEARCHES,
  conditionSearches,
  conditionValues,
  MARKED,
  ONE_OF,
  scenarioFilters,
  SEARCHES,
  searchStrings,
} from "#__fixtures__/item-query/search-generators.ts";
import {
  readOracleUnits,
  readTrashed,
  rowOf,
  tokenizer,
  unitMatcher,
} from "#__fixtures__/item-query/search-oracle.ts";
import {
  answeredResult,
  answeredRows,
  FIXTURE_LIBRARY,
  indexedKeyOf,
  openSearchDatabase,
  searchReads,
} from "#__fixtures__/item-query/search-scenario.ts";

const WORD = /[\p{Alphabetic}\p{N}]/u;

const wordGroups = (groups: readonly SearchGroup[]): SearchGroup[] =>
  groups.flatMap((group) => {
    const kept = group.filter((term) => WORD.test(searchFold(term.text)));
    return isSearchGroup(kept) ? [kept] : [];
  });

function filterParts(text: string): string[] {
  const parts: string[] = [];
  const visit = (node: ExpressionNode): void => {
    if (node.type === "binary" && node.operator === "&&") {
      visit(node.left);
      visit(node.right);
    } else parts.push(text.slice(node.from, node.to));
  };
  const { ast } = parseExpressionAst(text);
  if (ast) visit(ast);
  return parts;
}

function noRowKind(part: string): boolean {
  let { ast } = parseExpressionAst(part);
  if (ast?.type === "unary" && ast.operator === "!") ast = ast.operand;
  if (ast?.type === "group")
    return ast.expression.type === "binary" && ast.expression.operator === "||";
  return part.startsWith("annotations.filter(");
}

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

const searchesWithConditions = (
  units: ReturnType<typeof readOracleUnits>,
  tokens: ReturnType<typeof tokenizer>,
) =>
  conditionSearches(
    searchStrings(units, tokens).map(({ search }) => search),
    units
      .filter(({ kind }) => kind === "annotation")
      .map(({ fields }) =>
        fields.flat().filter((token) => !/\p{sc=Han}/u.test(token)),
      ),
    conditionValues(),
  );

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
          const searches = searchesWithConditions(units, tokens);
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
            noRowKind: 0,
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
                  ...(isUnknown(
                    facts,
                    condition,
                    (result.rows ?? []).length,
                  ) && {
                    unknown: true,
                  }),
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
                : filterParts(told.filter)) {
                if (parseFilterRow(part, rowFields) !== null) counts.parts++;
                else if (noRowKind(part)) counts.noRowKind++;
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
            parts: counts.parts > counts.noRowKind,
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

    it.effect(
      "gives a search in a small set of papers the rows, the order, the matches and the counts of an uncut read of the whole index, and each other search the answer of the window, for 1,000 random searches with conditions on each dataset",
      () =>
        Effect.gen(function* () {
          using database = openSearchDatabase();
          database.sqlite.exec(MARKED);
          const readsWith = (
            unitWindow: number | undefined,
            forceScan: boolean,
          ) =>
            searchReads(database.db, {
              itemSearch: layerFullTextItemSearch({ slipTerms: 8, unitWindow }),
              tuning: { forceScan },
            });
          const reads = yield* readsWith(2, false);
          const uncut = yield* readsWith(undefined, true);
          const windowed = yield* readsWith(2, true);
          const searches = searchesWithConditions(
            readOracleUnits(database.sqlite),
            tokenizer(database.sqlite),
          );
          const differences: Difference[] = [];
          const counts = { inSet: 0, windowed: 0, deeper: 0 };
          for (const dataset of [ITEMS, ANNOTATIONS, ATTACHMENTS])
            for (const { search, words } of searches) {
              if (words === "") continue;
              const request = {
                search,
                fields: ["matchCount", "matches"],
                limit: null,
              };
              const answer = yield* reads.query(dataset, request);
              if (Exit.isFailure(answer.exit)) continue;
              const inSet = answer.asked[0]?.within !== undefined;
              const window = yield* windowed.query(dataset, request);
              const model = answeredResult(
                inSet ? yield* uncut.query(dataset, request) : window,
              );
              counts[inSet ? "inSet" : "windowed"]++;
              if (
                inSet &&
                answeredResult(window).search!.indexes.some(({ cut }) => cut)
              )
                counts.deeper++;
              const told = ({ rows, search }: typeof model) => ({
                rows,
                indexes: search!.indexes,
                found: search!.found,
              });
              if (
                JSON.stringify(told(answer.exit.value)) !==
                JSON.stringify(told(model))
              )
                differences.push({
                  dataset: dataset.id,
                  search,
                  filter: null,
                  engine: told(answer.exit.value),
                  model: told(model),
                });
            }
          expect(differences.slice(0, 5)).toEqual([]);
          expect({
            inSet: counts.inSet > 400,
            deeper: counts.deeper > 100,
            windowed: counts.windowed > 400,
          }).toEqual({ inSet: true, deeper: true, windowed: true });
        }).pipe(Effect.scoped),
      600_000,
    );
  },
);
