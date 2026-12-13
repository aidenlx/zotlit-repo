import type { OracleUnit } from "#__fixtures__/item-query/search-oracle.ts";
import type { SearchReads } from "#__fixtures__/item-query/search-scenario.ts";
import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Schema } from "effect";

import type { ItemQueryRequest, QueryDataset } from "@zotlit/item-query";
import {
  ANNOTATIONS,
  ATTACHMENTS,
  ITEMS,
  ItemQueryError,
} from "@zotlit/item-query";
import { parseSearch } from "@zotlit/shared/search-string";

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

/** The filters of the scenario lists of ZotLit Query, for each dataset, with their formulas and context. */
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

/**
 * Random search strings over the words of the fixture texts: words, prefixes of 5 or more letters,
 * short prefixes, quoted phrases, excluded words, CJK runs, words of 4 letters that begin a longer
 * word, and words that no text holds. Most searches take their words from the texts of one unit,
 * so that a search of several terms can match.
 */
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
    const count = 1 + Math.floor(next() * next() * 4);
    const search: string[] = [];
    while (search.length < count) {
      const term = pick(terms)(from);
      if (term !== null) search.push(term);
    }
    return { search: search.join(" "), draw: next() };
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
      "gives the rows of a plain model of the search units for 2,000 random searches with random filters on each dataset",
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
              const terms = parseSearch(search, []).terms;
              const differ = (engine: unknown, model: unknown) =>
                differences.push({
                  dataset: dataset.id,
                  search,
                  filter,
                  engine,
                  model,
                });
              if (!terms.some((term) => !term.excluded)) {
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
          expect(compared).toBeGreaterThan(SEARCHES);
        }).pipe(Effect.scoped),
      600_000,
    );
  },
);
