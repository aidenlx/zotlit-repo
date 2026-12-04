import type {
  QueryViewOutcome,
  QueryViewRequest,
  QueryViewResult,
} from "#worker/item-query/query-view.ts";
import { Cause, Effect, Schema } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { viewRuntime } from "@zotlit/obsidian-kit/view-atoms.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { ReadRefusalNotice } from "@zotlit/plugin-services/obsidian/library-source/read-feedback.ts";
import type { FilterValues } from "@zotlit/template-workbench/obsidian/workbench-ui/index.tsx";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { selectorKey } from "@zotlit/zotero-reads/contract/library-scope.ts";

import type { QueryRowPass } from "./view.tsx";

import { QueryService } from "#obsidian/item-query/service.ts";

const listed = (
  result: QueryViewResult,
  change: Pick<
    QueryViewResult,
    "returnedCount" | "matchedCount" | "truncated"
  > & {
    rows: NonNullable<QueryViewResult["rows"]>;
    warnings?: QueryViewResult["warnings"];
  },
): QueryViewResult => {
  const { groups: _groups, totalCount: _totalCount, ...list } = result;
  return { ...list, ...change };
};

export const readQueryView = Effect.fn("QueryView.read")(function* (
  request: QueryViewRequest,
  pass: QueryRowPass | null,
) {
  const query = yield* QueryService;
  if (!pass) return yield* query.run(request);
  const keys = yield* query.run({ ...request, fields: [], limit: null });
  if (keys.kind !== "result") return keys;
  const kept = (keys.result.rows ?? [])
    .map((row) => row.indexedKey)
    .filter((key) => pass.keeps(key));
  const page =
    request.limit === null || request.limit === undefined
      ? kept
      : kept.slice(0, request.limit);
  const counts = {
    returnedCount: page.length,
    matchedCount: kept.length,
    truncated: page.length < kept.length,
  };
  if (page.length === 0)
    return { ...keys, result: listed(keys.result, { ...counts, rows: [] }) };
  const read = yield* query.run({
    ...request,
    filter: [
      `${JSON.stringify(page)}.contains(indexedKey)`,
      ...(request.filter === undefined ? [] : [`(${request.filter})`]),
    ].join(" && "),
    limit: null,
  });
  if (read.kind !== "result") return read;
  const byKey = new Map(
    (read.result.rows ?? []).map((row) => [row.indexedKey, row]),
  );
  return {
    ...read,
    result: listed(read.result, {
      ...counts,
      rows: page.flatMap((key) => byKey.get(key) ?? []),
      warnings: [...keys.result.warnings, ...read.result.warnings],
    }),
  };
});

class QueryOutcomeLandFailed extends Schema.TaggedError<
  QueryOutcomeLandFailed,
  { readonly brand: unique symbol }
>()("QueryOutcomeLandFailed", {
  cause: Schema.Defect(),
}) {}

export const makeRunQueryCommand = () =>
  viewRuntime.fn(
    (job: {
      request: QueryViewRequest;
      pass: QueryRowPass | null;
      land(outcome: QueryViewOutcome): Promise<void>;
      fail(error: unknown): void;
      done(): void;
    }) =>
      readQueryView(job.request, job.pass).pipe(
        Effect.flatMap((outcome) =>
          Effect.tryPromise({
            try: (_signal) => job.land(outcome),
            catch: (cause) => QueryOutcomeLandFailed.make({ cause }),
          }),
        ),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.gen(function* () {
                const error = Cause.squash(cause);
                yield* Effect.logWarning(
                  "A Query View could not run its query",
                  { error },
                );
                job.fail(error);
              }),
        ),
        Effect.ensuring(Effect.sync(() => job.done())),
        withLogCategory("query-view"),
      ),
  );

export const readFilterValues = Effect.gen(function* () {
  const libraries = (yield* (yield* LibraryScope).current)?.available ?? [];
  const reads = yield* (yield* ZoteroReads).snapshot;
  const tags = new Set<string>();
  for (const { libraryID } of libraries)
    for (const tag of yield* reads.TagNames({ libraryID })) tags.add(tag);
  const collections = yield* reads.CollectionPaths({
    libraryIDs: libraries.map(({ libraryID }) => libraryID),
  });
  return {
    tags: [...tags].sort(),
    collections: collections.map((path) => path.join("/")),
    libraries: libraries.map(({ selector, name }) => ({
      id: selectorKey(selector),
      name,
    })),
  };
}).pipe(Effect.scoped, Effect.provideService(ReadRefusalNotice, true));

const NO_FILTER_VALUES: FilterValues = {
  tags: [],
  collections: [],
  libraries: [],
};

export const filterValuesAtom = viewRuntime.atom(
  readFilterValues.pipe(
    recover(
      (error) =>
        Effect.logWarning("The filter values could not be read", { error }),
      Effect.succeed(NO_FILTER_VALUES),
    ),
    withLogCategory("query-view"),
  ),
);

const closedFilterValues = Atom.make(AsyncResult.success(NO_FILTER_VALUES));

export function valuesForFilter(open: boolean) {
  return open ? filterValuesAtom : closedFilterValues;
}

export const customFieldNamesAtom = viewRuntime.atom(
  Effect.flatMap(QueryService, (query) => query.customFieldNames).pipe(
    recover(
      (error) =>
        Effect.logWarning("The custom fields could not be read", { error }),
      Effect.succeed<readonly string[]>([]),
    ),
    withLogCategory("query-view"),
  ),
);
