import type {
  QueryViewOutcome,
  QueryViewRequest,
  QueryViewResult,
  QueryViewRow,
} from "#worker/item-query/query-view.ts";
import { Cause, Effect, Schema } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { keyFilter } from "@zotlit/item-query";
import { viewRuntime } from "@zotlit/obsidian-kit/view-atoms.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { ReadRefusalNotice } from "@zotlit/plugin-services/obsidian/library-source/read-feedback.ts";
import type { FilterValues } from "@zotlit/template-workbench/obsidian/workbench-ui/index.tsx";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { selectorKey } from "@zotlit/zotero-reads/contract/library-scope.ts";

import type { SkippedNote } from "./view-plan/vault-filter.ts";
import type { SkippedNotesRead } from "./view-plan/view-plan.ts";
import type { QueryRowPass } from "./view.tsx";

import { QueryService } from "#obsidian/item-query/service.ts";

const listed = (
  result: QueryViewResult,
  change: Pick<
    QueryViewResult,
    "returnedCount" | "matchedCount" | "truncated" | "libraryState"
  > & {
    rows: NonNullable<QueryViewResult["rows"]>;
    warnings?: QueryViewResult["warnings"];
  },
): QueryViewResult => {
  const {
    groups: _groups,
    totalCount: _totalCount,
    libraryState: _libraryState,
    ...list
  } = result;
  return { ...list, ...change };
};

const across = (first: QueryViewResult, last: QueryViewResult) =>
  first.libraryState && last.libraryState
    ? {
        libraryState: {
          from: first.libraryState.from,
          to: last.libraryState.to,
        },
      }
    : {};

export const readQueryView = Effect.fn("QueryView.read")(function* (
  request: QueryViewRequest,
  pass: QueryRowPass | null,
) {
  const query = yield* QueryService;
  if (!pass) return yield* query.run(request);
  const { rowsFrom, ...whole } = request;
  const keys = yield* query.run({ ...whole, fields: [], limit: null });
  if (keys.kind !== "result") return keys;
  const kept = (keys.result.rows ?? [])
    .map((row) => row.indexedKey)
    .filter((key) => pass.keeps(key));
  const listedKeys =
    request.limit === null || request.limit === undefined
      ? kept
      : kept.slice(0, request.limit);
  const from = rowsFrom ?? 0;
  const page = listedKeys.slice(from);
  if (page.length === 0)
    return {
      ...keys,
      result: listed(keys.result, {
        returnedCount: 0,
        matchedCount: kept.length,
        truncated: listedKeys.length < kept.length,
        rows: [],
        ...across(keys.result, keys.result),
      }),
    };
  const read = yield* query.run({
    ...request,
    filter: [
      keyFilter("indexedKey", page),
      ...(request.filter === undefined ? [] : [`(${request.filter})`]),
    ].join(" && "),
    limit: null,
    ...(rowsFrom !== undefined && { rowsFrom: 0 }),
  });
  if (read.kind !== "result") return read;
  const byKey = new Map(
    (read.result.rows ?? []).map((row) => [row.indexedKey, row]),
  );
  const rows = page.flatMap((key) => byKey.get(key) ?? []);
  return {
    ...read,
    result: listed(read.result, {
      returnedCount: rows.length,
      matchedCount: kept.length,
      truncated: from + rows.length < kept.length,
      rows,
      warnings: [...keys.result.warnings, ...read.result.warnings],
      ...across(keys.result, read.result),
    }),
  };
});

export class QueryRowsUnread extends Schema.TaggedError<
  QueryRowsUnread,
  { readonly brand: unique symbol }
>()("QueryRowsUnread", {
  reason: Schema.Literals(["failed", "cancelled", "changed"]),
}) {}

const readPartsOfOneState = Effect.fnUntraced(function* (
  request: QueryViewRequest,
  pass: QueryRowPass | null,
) {
  const rows: QueryViewRow[] = [];
  let state: string | undefined;
  for (;;) {
    const outcome = yield* readQueryView(
      { ...request, rowsFrom: rows.length },
      pass,
    );
    if (outcome.kind !== "result")
      return yield* QueryRowsUnread.make({ reason: outcome.kind });
    const { result } = outcome;
    const read = result.libraryState;
    state ??= read?.from;
    if (read === undefined || read.from !== state || read.to !== state)
      return null;
    rows.push(...(result.rows ?? []));
    if (!result.overflowed) return rows;
  }
});

export const READS_OF_A_CHANGING_LIBRARY = 3;

export const readEveryRow = Effect.fn("QueryView.readEveryRow")(function* (
  request: QueryViewRequest,
  pass: QueryRowPass | null,
) {
  for (let read = 0; read < READS_OF_A_CHANGING_LIBRARY; read++) {
    const rows = yield* readPartsOfOneState(request, pass);
    if (rows !== null) return rows;
  }
  return yield* QueryRowsUnread.make({ reason: "changed" });
});

class QueryOutcomeLandFailed extends Schema.TaggedError<
  QueryOutcomeLandFailed,
  { readonly brand: unique symbol }
>()("QueryOutcomeLandFailed", {
  cause: Schema.Defect(),
}) {}

const readStoredKeys = Effect.fnUntraced(function* (
  { from, libraries, context }: QueryViewRequest,
  annotationKeys: readonly string[],
) {
  if (annotationKeys.length === 0) return new Set<string>();
  const outcome = yield* (yield* QueryService).run({
    from,
    ...(libraries && { libraries }),
    ...(context && { context }),
    filter: keyFilter("indexedKey", annotationKeys),
    fields: [],
    limit: null,
  });
  return new Set(
    outcome.kind === "result"
      ? outcome.result.rows?.map((row) => row.indexedKey)
      : [],
  );
});

export const readSkippedNotes = Effect.fn("QueryView.readSkippedNotes")(
  function* (skipped: SkippedNotesRead | null, pass: QueryRowPass | null) {
    if (skipped === null) return [];
    const rows = yield* readEveryRow(skipped.request, pass);
    const shown = new Set(
      rows.map((row) => row.itemIndexedKey ?? row.indexedKey),
    );
    return skipped.notes.filter(({ itemKey }) => shown.has(itemKey));
  },
  recover(
    (error) =>
      Effect.logWarning("The skipped notes of a Query View could not be read", {
        error,
      }),
    Effect.succeed<readonly SkippedNote[]>([]),
  ),
);

const readRowsAfterStoredKeys = Effect.fnUntraced(function* (job: {
  request: QueryViewRequest;
  skipped: SkippedNotesRead | null;
  pass: QueryRowPass | null;
  awaitedKeys: readonly string[];
}) {
  const storedKeys = yield* readStoredKeys(job.request, job.awaitedKeys);
  const outcome = yield* readQueryView(job.request, job.pass);
  const skipped =
    outcome.kind === "result"
      ? yield* readSkippedNotes(job.skipped, job.pass)
      : [];
  return { outcome, storedKeys, skipped };
});

export interface QueryViewAnswer {
  readonly outcome: QueryViewOutcome;
  readonly storedKeys: ReadonlySet<string>;
  readonly skipped: readonly SkippedNote[];
}

export const makeRunQueryCommand = () =>
  viewRuntime.fn(
    (job: {
      request: QueryViewRequest;
      skipped: SkippedNotesRead | null;
      pass: QueryRowPass | null;
      awaitedKeys: readonly string[];
      land(answer: QueryViewAnswer): Promise<void>;
      fail(error: unknown): void;
      done(): void;
    }) =>
      readRowsAfterStoredKeys(job).pipe(
        Effect.flatMap((answer) =>
          Effect.tryPromise({
            try: (_signal) => job.land(answer),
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
