import type { FilterRequest } from "#__fixtures__/item-query/search-generators.ts";
import type { SearchAnswer } from "#__fixtures__/item-query/search-scenario.ts";
import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Schema } from "effect";
import type { CliData } from "obsidian";

import type {
  Diagnostic,
  ItemQueryRequest,
  QueryDataset,
  SortSpec,
} from "@zotlit/item-query";
import {
  ANNOTATIONS,
  ATTACHMENTS,
  ITEMS,
  ItemQueryError,
} from "@zotlit/item-query";
import { parseSearch, SEARCH_KEYS } from "@zotlit/shared/search-string";
import { layerFullTextItemSearch } from "@zotlit/zotero-reads/worker/item-search.ts";

import { searchCli } from "#__fixtures__/item-query/search-cli.ts";
import {
  conditionSearches,
  conditionValues,
  MARKED,
  random,
  scenarioFilters,
  searchStrings,
} from "#__fixtures__/item-query/search-generators.ts";
import {
  readOracleUnits,
  tokenizer,
} from "#__fixtures__/item-query/search-oracle.ts";
import {
  FIXTURE_LIBRARY,
  openSearchDatabase,
  searchReads,
} from "#__fixtures__/item-query/search-scenario.ts";
import { SEARCH_WARNING_HINTS } from "#worker/item-query/search-warnings.ts";

const REQUESTS = 400;
const SEED = 0x5e_a7_c5;

interface Shape {
  readonly fields: readonly string[];
  readonly sorts: readonly (readonly SortSpec[])[];
  readonly groups: readonly string[];
}

const SHAPES: Readonly<Record<QueryDataset["id"], Shape>> = {
  items: {
    fields: ["title", "date.year", "tags[].name"],
    sorts: [
      [{ field: "title", direction: "asc" }],
      [{ field: "date", direction: "desc" }],
    ],
    groups: ["itemType", "tags[].name", "date.year"],
  },
  annotations: {
    fields: ["text", "comment", "colorName"],
    sorts: [
      [{ field: "pageIndex", direction: "asc" }],
      [{ field: "item.title", direction: "desc" }],
    ],
    groups: ["colorName", "tags[]", "type"],
  },
  attachments: {
    fields: ["title", "fileType"],
    sorts: [[{ field: "title", direction: "asc" }]],
    groups: ["fileType", "item.itemType"],
  },
};

const SORTS: readonly (readonly SortSpec[])[] = [
  [{ field: "relevance", direction: "asc" }],
  [{ field: "relevance", direction: "desc" }],
  [{ field: "dateModified", direction: "desc" }],
  [
    { field: "key", direction: "asc" },
    { field: "relevance", direction: "asc" },
  ],
];

interface Request {
  readonly dataset: QueryDataset;
  readonly search: string;
  readonly filter: FilterRequest | null;
  readonly fields: readonly string[];
  readonly sort?: readonly SortSpec[];
  readonly limit: number | null;
  readonly group?: string;
}

function requests(
  searches: readonly string[],
  filters: ReadonlyMap<QueryDataset, readonly FilterRequest[]>,
): Request[] {
  const next = random(SEED);
  const pick = <A>(from: readonly A[]): A =>
    from[Math.floor(next() * from.length)]!;
  return [ITEMS, ANNOTATIONS, ATTACHMENTS].flatMap((dataset) => {
    const shape = SHAPES[dataset.id];
    return Array.from({ length: REQUESTS }, (): Request => {
      const search = pick(searches);
      const words = parseSearch(search, SEARCH_KEYS).terms.length > 0;
      const fields = shape.fields.filter(() => next() < 0.5);
      if (words && next() < 0.7) fields.push("matchCount");
      if (words && next() < 0.6) fields.push("matches");
      const sort = next() < 0.4 ? undefined : pick([...SORTS, ...shape.sorts]);
      return {
        dataset,
        search,
        filter: next() < 0.4 ? null : pick(filters.get(dataset)!),
        fields,
        ...(sort && { sort }),
        limit: pick([null, null, 1, 3, 50]),
        ...(next() < 0.3 && { group: pick(shape.groups) }),
      };
    });
  });
}

function cliParams({
  dataset,
  search,
  filter,
  fields,
  sort,
  limit,
  group,
}: Request): CliData {
  return {
    from: dataset.id,
    search,
    fields: JSON.stringify(fields),
    limit: limit === null ? "all" : String(limit),
    ...(sort && { sort: JSON.stringify(sort) }),
    ...(group !== undefined && { group }),
    ...(filter?.filter !== undefined && { filter: filter.filter }),
    ...(filter?.formulas && { formulas: JSON.stringify(filter.formulas) }),
    ...(filter?.context?.item !== undefined && {
      "this-item": filter.context.item,
    }),
    ...(filter?.context?.attachment !== undefined && {
      "this-attachment": filter.context.attachment,
    }),
  };
}

function engineRequest({
  search,
  filter,
  fields,
  sort,
  limit,
  group,
}: Request): Omit<ItemQueryRequest, "libraries"> {
  return {
    search,
    ...filter,
    fields,
    limit,
    ...(sort && { sort }),
    ...(group !== undefined && { group }),
  };
}

const SEARCH_CODES: ReadonlySet<string> = new Set(
  Object.keys(SEARCH_WARNING_HINTS),
);

function engineAnswer({ exit }: SearchAnswer) {
  if (Exit.isFailure(exit)) {
    const failure = Cause.findErrorOption(exit.cause);
    return {
      code:
        failure._tag === "Some" && Schema.is(ItemQueryError)(failure.value)
          ? failure.value.code
          : String(exit.cause),
    };
  }
  const {
    rows,
    groups,
    totalCount,
    returnedCount,
    truncated,
    search,
    warnings,
  } = exit.value;
  return JSON.parse(
    JSON.stringify({
      rows,
      groups,
      totalCount,
      returnedCount,
      truncated,
      search,
      warnings: warnings.map(warningFacts),
    }),
  ) as unknown;
}

function warningFacts({
  hint: _hint,
  report: _report,
  suggestions: _suggestions,
  ...facts
}: Diagnostic) {
  return facts;
}

interface CliAnswer {
  readonly ok: boolean;
  readonly diagnostic?: { readonly code: string };
  readonly rows?: unknown;
  readonly groups?: unknown;
  readonly totalCount?: number;
  readonly returnedCount: number;
  readonly truncated: boolean;
  readonly search?: unknown;
  readonly warnings: readonly Diagnostic[];
}

function cliAnswer(text: string) {
  const answer = JSON.parse(text) as CliAnswer;
  if (!answer.ok) return { code: answer.diagnostic!.code };
  const { rows, groups, totalCount, returnedCount, truncated, search } = answer;
  return JSON.parse(
    JSON.stringify({
      rows,
      groups,
      totalCount,
      returnedCount,
      truncated,
      search,
      warnings: answer.warnings
        .filter(({ code }) => !SEARCH_CODES.has(code))
        .map(warningFacts),
    }),
  ) as unknown;
}

const skip =
  FIXTURE_LIBRARY === null
    ? ` (skipped: packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch})`
    : "";

describe.skipIf(FIXTURE_LIBRARY === null)(
  `zotlit:query search= against the engine${skip}`,
  () => {
    it.effect(
      "gives the rows, the groups and the search of the engine through the registered command for generated searches with words, phrases, -words, OR groups and the six keys, with and without a filter, a sort, a limit and a group, on each dataset, with windows of 2,000 matches and of one match",
      () =>
        Effect.gen(function* () {
          using database = openSearchDatabase();
          database.sqlite.exec(MARKED);
          const configurations = [
            {
              name: "windows of 2,000 matches",
              itemSearch: layerFullTextItemSearch({ slipTerms: 8 }),
            },
            {
              name: "windows of one match",
              itemSearch: layerFullTextItemSearch({
                slipTerms: 8,
                unitWindow: 1,
              }),
            },
          ];
          const units = readOracleUnits(database.sqlite);
          const tokens = tokenizer(database.sqlite);
          const words = searchStrings(units, tokens).map(
            ({ search }) => search,
          );
          const searches = [
            ...words,
            ...conditionSearches(
              words,
              units
                .filter(({ kind }) => kind === "annotation")
                .map(({ fields }) =>
                  fields.flat().filter((token) => !/\p{sc=Han}/u.test(token)),
                ),
              conditionValues(),
            ).map(({ search }) => search),
          ];
          const differences: unknown[] = [];
          const counts = {
            rows: 0,
            groups: 0,
            failed: 0,
            cut: 0,
            conditions: 0,
            matches: 0,
          };
          const filters = yield* scenarioFilters;
          const generated = requests(searches, filters);
          for (const { name, itemSearch } of configurations) {
            const reads = yield* searchReads(database.db, { itemSearch });
            const run = yield* searchCli(database.db, { itemSearch });
            for (const request of generated) {
              const read = yield* reads.query(
                request.dataset,
                engineRequest(request),
              );
              const engine = engineAnswer(read);
              const answered = yield* run(cliParams(request));
              const cli = cliAnswer(answered);
              if (JSON.stringify(cli) !== JSON.stringify(engine))
                differences.push({
                  name,
                  request: cliParams(request),
                  cli,
                  engine,
                });
              if ("code" in (engine as object)) counts.failed++;
              else if (request.group === undefined) counts.rows++;
              else counts.groups++;
              if (JSON.stringify(engine).includes('"cut":true')) counts.cut++;
              if (
                /\b(?:tag|author|year|type|collection|color):/iu.test(
                  request.search,
                )
              )
                counts.conditions++;
              if (request.fields.includes("matches")) counts.matches++;
            }
          }
          expect(differences.slice(0, 3)).toEqual([]);
          expect({
            rows: counts.rows > REQUESTS,
            groups: counts.groups > REQUESTS / 3,
            failed: counts.failed > 10,
            cut: counts.cut > REQUESTS / 10,
            conditions: counts.conditions > REQUESTS / 2,
            matches: counts.matches > REQUESTS / 2,
          }).toEqual({
            rows: true,
            groups: true,
            failed: true,
            cut: true,
            conditions: true,
            matches: true,
          });
        }).pipe(Effect.scoped),
      600_000,
    );
  },
);
