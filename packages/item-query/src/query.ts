import { Cause, Effect, Predicate, Result, Schema } from "effect";

import {
  ItemQueryAfterStatement,
  ItemQueryDatabase,
  readLibraries,
  sortOperation,
} from "@zotlit/db/item-query";
import type {
  ItemQueryDatabaseError,
  ItemQueryLayoutError,
} from "@zotlit/db/item-query";
import {
  onlineReadLimits,
  payloadMemoryBytes,
} from "@zotlit/shared/worker-memory";

import { collectionWarnings } from "./collection-warnings.ts";
import { datasetEngine } from "./dataset-engines.ts";
import type { QueryDataset } from "./dataset.ts";
import type { WarningSource } from "./diagnose.ts";
import { diagnoseUnusedFormula, diagnoseWarning } from "./diagnose.ts";
import type { ItemQueryError } from "./error.ts";
import { consumeDataset } from "./execution.ts";
import type { FilterPlan } from "./filter-plan.ts";
import {
  indexedKeyWarnings,
  keyLibrarySelector,
} from "./indexed-key-selection.ts";
import { readPaperSet } from "./paper-set.ts";
import { readQueryClock } from "./query-clock.ts";
import { ItemQueryFieldObserver, queryFieldUses } from "./query-field-uses.ts";
import type { QuerySources } from "./query-sources.ts";
import { openQuerySources } from "./query-sources.ts";
import type { QueryStop } from "./query-stop.ts";
import { ItemQueryStop, ItemQueryTimeLimit } from "./query-stop.ts";
import type {
  ItemQueryRequest,
  QueryResult,
  QueryRow,
  QueryMetadata,
  QueryGroup,
  TargetLibrary,
} from "./request.ts";
import { planRequest } from "./request.ts";
import {
  citationTerms,
  markWithoutRows,
  searchAnswer,
} from "./search-conditions.ts";
import { readSearchSet } from "./search-set.ts";
import { OTHER_MATCHES_SHOWN } from "./shown-hits.ts";
import { ItemQueryTuning } from "./tuning.ts";
import { ItemQueryMemoryLimit } from "./value-limits.ts";

export interface QuerySummary extends QueryMetadata {
  readonly groups?: Iterable<Omit<QueryGroup, "rows">> & {
    at(index: number): Omit<QueryGroup, "rows"> | undefined;
  };
  readonly totalCount?: number;
  readonly matchedCount: number;
  readonly matchedAtLeast?: true;
  /** The papers that the conditions cites: and citedby: without - find, as `paperOfItems` gives them. Only with copies each and such a condition. */
  readonly paperOf?: ReadonlyMap<string, string>;
}

const expressionWarnings = Effect.fnUntraced(function* (
  source: WarningSource,
  expression: FilterPlan<never, unknown>,
  {
    dataset,
    libraries,
    sources,
    warning,
  }: {
    dataset: QueryDataset;
    libraries: readonly TargetLibrary[];
    sources: QuerySources;
    warning: Parameters<typeof diagnoseWarning>[2];
  },
) {
  const keys = indexedKeyWarnings(expression.root, dataset.id, libraries);
  const available =
    keys.length > 0
      ? new Set(
          (yield* readLibraries).map((row) => keyLibrarySelector(row.groupID)),
        )
      : undefined;
  return [
    ...expression.warnings,
    ...(yield* collectionWarnings(expression.root, libraries, sources)),
    ...keys.map((key) =>
      available?.has(key.library) ? key : { ...key, include: null },
    ),
  ]
    .sort((a, b) => a.at.from - b.at.from)
    .map((fault) => diagnoseWarning(fault, source, warning));
});

export interface QueryConsumer<A, E = never, R = never> {
  take?(count: number): readonly [from: number, to: number];
  write(
    rows: readonly QueryRow[],
    groupIndex?: number,
  ): Effect.Effect<void, E, R>;
  readonly end: Effect.Effect<A, E, R>;
}

export class ItemQueryResultTooLarge extends Schema.TaggedError<
  ItemQueryResultTooLarge,
  { readonly brand: unique symbol }
>()("ItemQueryResultTooLarge", { reason: Schema.Literals(["result", "row"]) }) {
  override get message() {
    return this.reason === "row"
      ? "One row of the result exceeds the available memory."
      : "The complete result exceeds the available memory.";
  }
}

export function admitCollectedQuery<
  A,
  S extends Pick<QuerySummary, "returnedCount" | "groups">,
>(
  summary: S,
  collect: (admitted: S & { readonly overflowed?: true }) => QueryConsumer<A>,
  from?: number,
) {
  return Effect.gen(function* () {
    const { budgetBytes } = yield* ItemQueryDatabase;
    if (budgetBytes === undefined) return collect(summary);
    let remaining = onlineReadLimits.completeViewBytes;
    if (from === undefined && summary.returnedCount * 96 > remaining)
      return yield* ItemQueryResultTooLarge.make({ reason: "result" });
    let admitted = summary;
    if (summary.groups) {
      const groups: Omit<QueryGroup, "rows">[] = [];
      const cursor = summary.groups[Symbol.iterator]();
      let done = false;
      while (!done && remaining >= 0) {
        yield* sortOperation(() => {
          for (let i = 0; i < 128; i++) {
            const next = cursor.next();
            if (next.done) {
              done = true;
              break;
            }
            remaining -= 96 + payloadMemoryBytes(next.value.value, remaining);
            if (remaining < 0) break;
            groups.push(next.value);
          }
        });
      }
      if (remaining < 0)
        return yield* ItemQueryResultTooLarge.make({ reason: "result" });
      admitted = { ...summary, groups };
    }
    const pages: { rows: readonly QueryRow[]; groupIndex?: number }[] = [];
    let skip = from ?? 0;
    let kept = 0;
    let overflowed = false;
    return {
      take: (count: number) => {
        if (overflowed) return [count, count] as const;
        const from = Math.min(skip, count);
        skip -= from;
        return [from, count] as const;
      },
      write: (rows: readonly QueryRow[], groupIndex?: number) =>
        Effect.suspend(() => {
          let bytes = 64;
          let fit = rows.length;
          for (const [at, row] of rows.entries()) {
            bytes +=
              96 +
              2 *
                (row.indexedKey.length +
                  (row.itemIndexedKey?.length ?? 0) +
                  (row.attachmentIndexedKey?.length ?? 0));
            bytes += payloadMemoryBytes(row.values, remaining - bytes);
            if (bytes > remaining) {
              fit = at;
              break;
            }
          }
          if (fit < rows.length) {
            if (from === undefined)
              return Effect.fail(
                ItemQueryResultTooLarge.make({ reason: "result" }),
              );
            if (kept + fit === 0)
              return Effect.fail(
                ItemQueryResultTooLarge.make({ reason: "row" }),
              );
            overflowed = true;
            if (fit > 0) pages.push({ rows: rows.slice(0, fit), groupIndex });
            kept += fit;
            return Effect.void;
          }
          remaining -= bytes;
          pages.push({ rows, groupIndex });
          kept += rows.length;
          return Effect.void;
        }),
      end: Effect.gen(function* () {
        const sink = collect(
          overflowed
            ? {
                ...admitted,
                returnedCount: kept,
                truncated: true,
                overflowed: true,
              }
            : from !== undefined && from > 0
              ? { ...admitted, returnedCount: kept }
              : admitted,
        );
        for (const page of pages) yield* sink.write(page.rows, page.groupIndex);
        return yield* sink.end;
      }),
    } satisfies QueryConsumer<A, ItemQueryResultTooLarge>;
  });
}

export function collectQuery(
  dataset: QueryDataset,
  request: ItemQueryRequest,
): Effect.Effect<
  QueryResult,
  | ItemQueryError
  | ItemQueryLayoutError
  | ItemQueryDatabaseError
  | ItemQueryTimeLimit
  | ItemQueryMemoryLimit
  | ItemQueryResultTooLarge,
  ItemQueryDatabase
> {
  const counted: ItemQueryRequest = { ...request, countMode: "at-least" };
  return consumeQuery(dataset, counted, (summary) =>
    admitCollectedQuery(summary, (summary) => {
      const rows: QueryRow[] = [];
      const {
        groups: summaries,
        totalCount,
        matchedCount: _matched,
        matchedAtLeast: _atLeast,
        ...metadata
      } = summary;
      const groups =
        summaries &&
        Array.from(summaries, (group) => ({
          ...group,
          rows: [] as QueryRow[],
        }));
      return {
        write: (chunk, groupIndex) =>
          Effect.sync(() => {
            const target =
              groups && groupIndex !== undefined
                ? groups[groupIndex]!.rows
                : rows;
            for (const row of chunk) target.push(row);
          }),
        end: Effect.sync((): QueryResult =>
          groups
            ? { ...metadata, totalCount: totalCount!, groups }
            : { ...metadata, rows },
        ),
      };
    }),
  );
}

export function consumeQuery<A, E, R>(
  dataset: QueryDataset,
  request: ItemQueryRequest,
  begin: (summary: QuerySummary) => Effect.Effect<QueryConsumer<A, E, R>, E, R>,
): Effect.Effect<
  A,
  | ItemQueryError
  | ItemQueryLayoutError
  | ItemQueryDatabaseError
  | ItemQueryTimeLimit
  | ItemQueryMemoryLimit
  | E,
  ItemQueryDatabase | R
> {
  return withQueryStop((work) =>
    consumeDatasetQuery(dataset, request, { begin, work }).pipe(
      Effect.mapError((error) =>
        Predicate.isTagged(error, "ItemQueryDatabaseError") &&
        Predicate.hasProperty(error, "causeTag") &&
        error.causeTag === "ItemQueryMemoryLimit"
          ? ItemQueryMemoryLimit.make({})
          : error,
      ),
      Effect.catchCauseIf(
        (cause) => {
          const defect = Cause.findDefect(cause);
          return (
            Result.isSuccess(defect) &&
            Schema.is(ItemQueryMemoryLimit)(defect.success)
          );
        },
        () => Effect.fail(ItemQueryMemoryLimit.make({})),
      ),
    ),
  );
}

export function withQueryStop<A, E, R>(
  read: (work: QueryStop | undefined) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | ItemQueryTimeLimit, R> {
  return Effect.gen(function* () {
    const startStop = yield* ItemQueryStop;
    const stop = startStop?.();
    return yield* stop === undefined
      ? read(undefined)
      : stopAt(stop, read(stop));
  });
}

function consumeDatasetQuery<A, E, R>(
  dataset: QueryDataset,
  request: ItemQueryRequest,
  {
    begin,
    work,
  }: {
    readonly begin: (
      summary: QuerySummary,
    ) => Effect.Effect<QueryConsumer<A, E, R>, E, R>;
    readonly work: QueryStop | undefined;
  },
) {
  return Effect.gen(function* () {
    const sources = yield* openQuerySources;
    const plan = yield* planRequest(dataset, request, sources);
    const observeFields = yield* ItemQueryFieldObserver;
    observeFields(queryFieldUses(plan));
    const { query, sorts } = plan;
    const { valueLimits } = yield* ItemQueryTuning;
    const clock = {
      ...(yield* readQueryClock),
      work: { charge: work?.charge ?? (() => {}), valueLimits },
    };
    const engine = datasetEngine(dataset);
    const words =
      plan.search !== null && plan.search.terms.length > 0 ? plan.search : null;
    const run = yield* engine.open(plan, request, { clock, sources });
    const papers =
      words &&
      (yield* readPaperSet(engine.search, {
        filter: plan.filter?.root,
        hit: words.hit,
        libraries: request.libraries,
        sources,
      }));
    const { otherMatchesShown = OTHER_MATCHES_SHOWN } = request;
    const search =
      words &&
      (yield* readSearchSet(engine.search, {
        terms: words.terms,
        kinds: words.kinds,
        hit: words.hit,
        libraryIDs: request.libraries.map((library) => library.libraryID),
        otherMatchesShown,
        ...(papers && { within: papers }),
        ...(request.insideHits && { insideHits: request.insideHits }),
      }));
    const rank = (item: { scan: { itemID: number } }) =>
      search?.rows.get(item.scan.itemID)?.rank ?? null;
    const vocabulary = sources.searchVocabulary(request.libraries);
    const paperOf = plan.search?.paperOf ?? null;
    const eachCopy = request.copies === "each";
    const terms = plan.search ? citationTerms(plan.search) : [];
    return yield* consumeDataset(
      {
        ...run,
        betweenRows: work?.betweenRows,
        dataset: engine,
        search,
        searchAnswer: plan.search && searchAnswer(plan.search),
        citations: sources.citationsState(),
        paperOf: eachCopy ? null : paperOf,
        searchColumns: plan.columns.flatMap((column) =>
          column.kind === "search" ? [column.field] : [],
        ),
        otherMatchesShown,
        sources,
        filter: plan.filter?.root,
        query,
        warnings: [
          ...(yield* Effect.forEach(
            [
              ...(plan.requestFilter
                ? [
                    {
                      source: { text: query.filter! },
                      plan: plan.requestFilter,
                    },
                  ]
                : []),
              ...plan.formulas.map((formula) => ({
                source: { text: formula.text, formula: formula.name },
                plan: formula.plan,
              })),
            ],
            (expression) =>
              expressionWarnings(expression.source, expression.plan, {
                dataset,
                libraries: request.libraries,
                sources,
                warning: { clock, dataset, context: query.context },
              }),
            { concurrency: 1 },
          )).flat(),
          ...plan.unusedFormulas.map(diagnoseUnusedFormula),
        ],
        formulaDiagnostics: plan.formulaDiagnostics ?? undefined,
        libraries: request.libraries,
        uses: request.uses,
        needsExactCount: request.countMode !== "at-least",
        sort: plan.order,
        readScanPage: engine.readScanPage,
        readUniverseRows: engine.readUniverseRows,
        keys: (item) =>
          sorts.map((sort) =>
            sort.kind === "relevance" ? rank(item) : sort.key(item, clock),
          ),
        groupValues: plan.group && plan.group.values,
      },
      (summary) =>
        Effect.flatMap(markWithoutRows(summary, vocabulary), (answer) => {
          const begun = begin({
            ...answer,
            ...(eachCopy && paperOf && { paperOf }),
            ...(terms.length > 0 && { citationTerms: terms }),
          });
          return work?.uncounted?.(begun) ?? begun;
        }),
    );
  });
}

function stopAt<A, E, R>(
  stop: QueryStop,
  run: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | ItemQueryTimeLimit, R> {
  const stopped = ItemQueryTimeLimit.make({ limitMs: stop.limitMs });
  return run.pipe(
    Effect.provideService(ItemQueryAfterStatement, stop.afterStatement),
    Effect.mapError((error) => (stoppedIn(error) ? stopped : error)),
    Effect.catchCauseIf(diedStopped, () => Effect.fail(stopped)),
  );
}

function diedStopped<E>(cause: Cause.Cause<E>): boolean {
  const defect = Cause.findDefect(cause);
  return (
    Result.isSuccess(defect) &&
    Predicate.isTagged(defect.success, "ItemQueryStopped")
  );
}

function stoppedIn(error: unknown): boolean {
  return (
    Predicate.isTagged(error, "ItemQueryDatabaseError") &&
    Predicate.hasProperty(error, "causeTag") &&
    error.causeTag === "ItemQueryStopped"
  );
}
