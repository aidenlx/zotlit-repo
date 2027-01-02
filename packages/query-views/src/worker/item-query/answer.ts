import { Effect, Redacted, Schema } from "effect";

import { RELEASE_REPOSITORY } from "@zotlit/config/repositories";
import {
  readDatabaseState,
  readLibraries,
  readUsesByPaper,
} from "@zotlit/db/item-query";
import type {
  ItemQueryDatabase,
  ItemQueryDatabaseError,
  ItemQueryLayoutError,
} from "@zotlit/db/item-query";
import type {
  ItemQueryResultTooLarge,
  ItemQueryMemoryLimit,
  ItemQueryTimeLimit,
} from "@zotlit/item-query";
import { admitCollectedQuery } from "@zotlit/item-query";
import {
  listQueryValues,
  AttachmentFileResolver,
  consumeQuery,
  describeQueryCustomFields,
  ItemQueryFieldObserver,
  ITEMS,
  PAGE_KIND,
  withQueryStop,
} from "@zotlit/item-query";
import type {
  ItemQueryRequest,
  ItemQueryError,
  QueryRow,
  QuerySummary,
  ResolveAttachmentFile,
} from "@zotlit/item-query";
import { withLogCategory } from "@zotlit/plugin-kernel/worker/effect-log-category.ts";
import { resourceReleaseUrl } from "@zotlit/plugin-kernel/worker/release-url.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { decodeJson } from "@zotlit/shared/json";
import { failureFacts } from "@zotlit/shared/log-text";
import type { DbUnavailable } from "@zotlit/zotero-reads/contract/db-unavailable.ts";
import {
  librarySelectorSchema,
  resolveLibraryScope,
  selectorKey,
} from "@zotlit/zotero-reads/contract/library-scope.ts";
import type {
  LibraryScope,
  LibrarySelector,
} from "@zotlit/zotero-reads/contract/library-scope.ts";
import type {
  DecodedQuery,
  NamedLibraries,
} from "@zotlit/zotero-reads/contract/query-codec.ts";
import { QueryFailed } from "@zotlit/zotero-reads/contract/rpc.ts";

import type { HostName, Replay } from "./advice.ts";
import { checkedAdvice } from "./advice.ts";
import type {
  Diagnostic,
  ReceiptSummary,
  LibraryValues,
  QueryCliCommand,
  QueryIdentity,
  QueryOutputFormat,
  LibraryWire,
} from "./contract.ts";
import {
  INLINE_MAX_BYTES,
  DEFAULT_CLI_LIMIT,
  diagnostic,
  envelope,
} from "./contract.ts";
import { CLI_DATASETS } from "./datasets.ts";
import type { EmitPiece } from "./encode.ts";
import { encodeAnswer } from "./encode.ts";
import { withPagePlaces } from "./page-places.ts";
import type {
  QueryViewGroup,
  QueryViewRequest,
  QueryViewResult,
  QueryViewRow,
} from "./query-view.ts";
import { recoverQuery, recoverWarning } from "./recovery.ts";
import type { Reply } from "./render.ts";
import { engineReply, warningReply, formulaReplies } from "./render.ts";
import { readSearchValues } from "./search-values.ts";
import { citingCountWarnings, searchWarnings } from "./search-warnings.ts";
import type {
  QueryAnswer,
  QueryCommand,
  QueryCustomFieldsCommand,
  QuerySearchValuesCommand,
  QueryViewCommand,
  QueryViewReply,
} from "./worker-protocol.ts";

export type AnswerJob = QueryCommand & {
  scope: LibraryScope;
  uses?: Readonly<Record<string, number>>;
};

export interface AnswerEnv {
  readonly host?: HostName | undefined;
  identity: Effect.Effect<QueryIdentity, DbUnavailable>;
  attachmentFiles?: ResolveAttachmentFile;
  instrument?: QueryInstrument;
  onAnswerStep?: (ms: number) => void;
}

export type QueryInstrument = <A, E, R>(
  operation: Effect.Effect<A, E, R>,
) => Effect.Effect<A, E, R>;

export class TargetLibrariesUnavailable extends Schema.TaggedError<
  TargetLibrariesUnavailable,
  { readonly brand: unique symbol }
>()("TargetLibrariesUnavailable", {
  reason: Schema.Literals(["named-missing", "named-none", "scope-none"]),
  missing: Schema.optionalKey(librarySelectorSchema),
}) {}

export type AnswerSummary = ReceiptSummary & {
  readonly ok: true;
  readonly identity: QueryIdentity;
} & Readonly<Record<string, unknown>>;

export interface AnswerSink {
  readonly head: (summary: AnswerSummary) => Effect.Effect<void>;
  readonly emit: EmitPiece<never>;
}

export function encodeCommand(
  job: AnswerJob,
  env: AnswerEnv,
  sink: AnswerSink,
): Effect.Effect<void, AnswerFailure, ItemQueryDatabase> {
  if ("values" in job) return withQueryStop(() => encodeValues(job, env, sink));
  if (job.schema) return withQueryStop(() => encodeSchema(job, env, sink));
  return encodeQuery(job, env, sink);
}

export function queryFailed(job: AnswerJob, env: AnswerEnv) {
  const parameter = namedParameter(job);
  return <A, R>(
    run: Effect.Effect<A, AnswerFailure, R>,
  ): Effect.Effect<A, QueryFailed, R | ItemQueryDatabase> =>
    run.pipe(
      Effect.catch((failed) =>
        Effect.flatMap(
          failureDiagnostic(
            failed,
            parameter,
            !job.schema && job.query !== undefined
              ? {
                  query: job.query,
                  host: env.host ?? "plugin",
                  replay: replayOn(job, env),
                }
              : undefined,
          ),
          (diagnostic) => Effect.fail(QueryFailed.make({ diagnostic })),
        ),
      ),
      Effect.catchDefect((defect) => dieOfDefect(defect)),
      Effect.annotateLogs({ query: shapeOfJob(job) }),
    );
}

const QUERY_PARTS = [
  "search",
  "filter",
  "group",
  "fields",
  "formulas",
  "sort",
] as const;

const shapeOf = (
  query: Pick<QueryViewRequest, "from" | (typeof QUERY_PARTS)[number]>,
) => ({
  from: query.from,
  parts: QUERY_PARTS.filter((part) => query[part] !== undefined),
});

const shapeOfJob = (job: AnswerJob) => {
  if ("values" in job) return { values: job.values.kind };
  return job.schema ? { schema: true } : shapeOf(job.query);
};

const namedParameter = (
  job: AnswerJob,
): NamedLibraries["parameter"] | undefined =>
  "values" in job
    ? job.values.libraries?.parameter
    : job.schema
      ? undefined
      : job.query.libraries?.parameter;

function encodeSchema(
  job: Extract<AnswerJob, { schema: true }>,
  env: AnswerEnv,
  sink: AnswerSink,
): Effect.Effect<void, AnswerFailure, ItemQueryDatabase> {
  const { command, pluginVersion } = job;
  const selected = Object.entries(CLI_DATASETS).filter(
    ([id]) => job.dataset === undefined || id === job.dataset,
  );
  return Effect.all([describeQueryCustomFields(ITEMS), env.identity], {
    concurrency: 1,
  }).pipe(
    Effect.flatMap(([customFields, identity]) => {
      const summary = { ok: true as const, identity };
      return Effect.andThen(
        sink.head(summary),
        sink.emit(
          envelope(command, {
            ...summary,
            schema: {
              url: `${resourceReleaseUrl(RELEASE_REPOSITORY, pluginVersion)}/query.schema.json`,
              fileName: `zotlit-query-${pluginVersion}.schema.json`,
            },
            customFields,
            datasets: Object.fromEntries(
              selected.map(([id, { dataset }]) => [
                id,
                {
                  fields: dataset.names,
                  customPrefix: dataset.customPrefix,
                },
              ]),
            ),
            defaults: Object.fromEntries(
              selected.map(([id, { dataset }]) => [
                id,
                {
                  fields: dataset.defaultFields,
                  sort: dataset.defaultSort,
                  limit: DEFAULT_CLI_LIMIT,
                  library: { source: "library-scope" as const },
                },
              ]),
            ),
          }),
        ),
      );
    }),
  );
}

type QueryJobOf = Extract<AnswerJob, { query: DecodedQuery }>;

function encodeQuery(
  job: QueryJobOf,
  env: AnswerEnv,
  sink: AnswerSink,
): Effect.Effect<void, AnswerFailure, ItemQueryDatabase> {
  return runQuery(job, env, (summary, context) =>
    createDocument(summary, context, { sink, replay: replayOn(job, env) }),
  );
}

function runQuery<A, E, R>(
  job: QueryJobOf,
  env: AnswerEnv,
  consume: (
    summary: QuerySummary,
    context: DocumentContext,
  ) => Effect.Effect<
    {
      write: (
        rows: readonly QueryRow[],
        groupIndex?: number,
      ) => Effect.Effect<void, E>;
      end: Effect.Effect<A, E>;
    },
    E,
    R
  >,
) {
  const { command, query: decoded } = job;
  const named = decoded.libraries;
  const operation = Effect.gen(function* () {
    const identity = yield* env.identity;
    const { available, inScope } = yield* targetLibraries(named, job.scope);
    const request: ItemQueryRequest = {
      ...(job.uses ? { uses: yield* readUsesByPaper(job.uses) } : {}),
      filter: decoded.filter,
      search: decoded.search,
      searchKinds: decoded.searchKinds,
      group: decoded.group,
      fields: decoded.fields,
      formulas: decoded.formulas,
      sort: decoded.sort,
      limit: decoded.limit,
      countMode: "at-least",
      context: decoded.context,
      libraries: available.map(queryLibrary),
      citingLibraries: inScope.map(queryLibrary),
    };
    return yield* consumeQuery(
      CLI_DATASETS[decoded.from].dataset,
      request,
      (summary) =>
        consume(summary, {
          command,
          query: decoded,
          identity,
          libraries: available.map(({ selector, name }) =>
            selector.type === "group"
              ? { ...selector, name: name ?? "" }
              : selector,
          ),
          format: decoded.format,
          host: env.host ?? "plugin",
          onAnswerStep: env.onAnswerStep,
        }).pipe(
          Effect.map((consumer) =>
            decoded.searchKinds?.includes(PAGE_KIND)
              ? {
                  ...consumer,
                  write: (rows: readonly QueryRow[], groupIndex?: number) =>
                    consumer.write(rows.map(withPagePlaces), groupIndex),
                }
              : consumer,
          ),
        ),
    ).pipe(
      Effect.provideService(
        AttachmentFileResolver,
        env.attachmentFiles ?? null,
      ),
    );
  });
  return env.instrument?.(operation) ?? operation;
}

export function answerCustomFields(
  command: QueryCustomFieldsCommand["command"],
): Effect.Effect<QueryAnswer, never, ItemQueryDatabase> {
  return describeQueryCustomFields(ITEMS).pipe(
    Effect.map((fields): QueryAnswer => ({
      command,
      customFields: fields.map(({ name }) => name),
    })),
    Effect.catch((failed) =>
      Effect.as(failureDiagnostic(failed, undefined), { command }),
    ),
    Effect.catchDefect((defect) => dieOfDefect(defect)),
  );
}

export function answerSearchValues(
  job: QuerySearchValuesCommand & { scope: LibraryScope },
): Effect.Effect<QueryAnswer, never, ItemQueryDatabase> {
  const { command, searchValues } = job;
  return Effect.gen(function* () {
    const { available } = yield* targetLibraries(null, job.scope);
    const values = yield* readSearchValues(
      searchValues,
      available.map(queryLibrary),
    ).pipe(Effect.provideService(AttachmentFileResolver, null));
    return {
      command,
      searchValues: { kind: "result" as const, values },
    };
  }).pipe(
    Effect.catch((failed) =>
      Effect.as(failureDiagnostic(failed, undefined), {
        command,
        searchValues: { kind: "failed" as const },
      }),
    ),
    Effect.catchDefect((defect) => dieOfDefect(defect)),
    Effect.annotateLogs({ searchValues: searchValues.key }),
  );
}

export type AnswerViewJob = QueryViewCommand & {
  scope: LibraryScope;
  uses?: Readonly<Record<string, number>>;
};

export function answerView(
  job: AnswerViewJob,
  env: Pick<AnswerEnv, "attachmentFiles">,
): Effect.Effect<QueryViewReply, never, ItemQueryDatabase> {
  const { command, view } = job;
  const named =
    view.libraries === undefined
      ? null
      : { scope: view.libraries, parameter: "library" as const };
  const state = readDatabaseState(view.search !== undefined);
  return Effect.gen(function* () {
    const before = yield* state;
    const { available, inScope } = yield* targetLibraries(named, job.scope);
    const request: ItemQueryRequest = {
      ...(job.uses ? { uses: yield* readUsesByPaper(job.uses) } : {}),
      search: view.search,
      searchKinds: view.searchKinds,
      filter: view.filter,
      group: view.group,
      fields: view.fields,
      formulas: view.formulas,
      onFormulaFault: "leave-out",
      sort: view.sort,
      limit: view.limit ?? null,
      otherMatchesShown: view.otherMatchesShown,
      rowsWithPageText: view.rowsWithPageText,
      countMode: view.countMode,
      context: view.context,
      annotationSource:
        view.context?.attachment && view.context.item === undefined
          ? "standalone"
          : undefined,
      libraries: available.map(queryLibrary),
      citingLibraries: inScope.map(queryLibrary),
    };
    const libraries = available.map(({ selector, name }) =>
      selector.type === "group" ? { ...selector, name: name ?? "" } : selector,
    );
    const result = yield* consumeQuery(
      CLI_DATASETS[view.from].dataset,
      request,
      (summary) =>
        admitCollectedQuery(
          summary,
          (admitted) => collectView(admitted, libraries, view.from),
          view.rowsFrom,
        ),
    ).pipe(
      Effect.provideService(
        AttachmentFileResolver,
        env.attachmentFiles ?? null,
      ),
    );
    const after = yield* state;
    return viewReply(command, {
      kind: "result",
      result: { ...result, libraryState: { from: before, to: after } },
    });
  }).pipe(
    Effect.catch((failed) =>
      Effect.map(failureDiagnostic(failed, named?.parameter), (diagnostic) =>
        viewReply(command, {
          kind: "failed",
          diagnostic,
          ...(failed._tag === "ItemQueryError" &&
            failed.formulaDiagnostics && {
              formulaDiagnostics: formulaReplies(
                failed.formulaDiagnostics,
                view.from,
              ),
            }),
        }),
      ),
    ),
    Effect.catchDefect((defect) => dieOfDefect(defect)),
    Effect.annotateLogs({ query: shapeOf(view) }),
  );
}

const viewReply = (
  command: QueryCliCommand,
  view: QueryViewReply["view"],
): QueryViewReply => ({
  command,
  view,
});

function collectView(
  summary: QuerySummary & { readonly overflowed?: true },
  libraries: readonly LibraryWire[],
  dataset: DecodedQuery["from"],
) {
  const {
    groups: summaries,
    totalCount,
    warnings,
    formulaDiagnostics,
    ...rest
  } = summary;
  const metadata = {
    ...rest,
    warnings: warnings.map(warningReply),
    ...(formulaDiagnostics && {
      formulaDiagnostics: formulaReplies(formulaDiagnostics, dataset),
    }),
  };
  const rows: QueryViewRow[] = [];
  const groups =
    summaries &&
    Array.from(
      summaries,
      (group): QueryViewGroup & { rows: QueryViewRow[] } => ({
        ...group,
        rows: [],
      }),
    );
  return {
    write: (chunk: readonly QueryRow[], groupIndex?: number) =>
      decodeJson(JSON.stringify(chunk)).pipe(
        cannotFail("JSON.stringify wrote the Query View rows as JSON text"),
        Effect.map((wire) => {
          const target =
            groups && groupIndex !== undefined
              ? groups[groupIndex]!.rows
              : rows;
          for (const row of wire as readonly QueryViewRow[]) target.push(row);
        }),
      ),
    end: Effect.sync((): QueryViewResult =>
      groups
        ? { ...metadata, libraries, totalCount: totalCount!, groups }
        : { ...metadata, libraries, rows },
    ),
  };
}

const queryLibrary = ({
  libraryID,
  selector,
}: {
  readonly libraryID: number;
  readonly selector: LibrarySelector;
}) => ({
  libraryID,
  groupID: selector.type === "group" ? selector.groupID : null,
});

const targetLibraries = Effect.fnUntraced(function* (
  named: NamedLibraries | null,
  scope: LibraryScope,
) {
  const requireEach = named !== null;
  const libraries = yield* readLibraries;
  const { available: inScope } = resolveLibraryScope(libraries, scope);
  const { available, unavailable } = resolveLibraryScope(
    libraries,
    named ? named.scope : scope,
  );
  const [missing] = unavailable;
  if (requireEach && missing) {
    return yield* TargetLibrariesUnavailable.make({
      reason: "named-missing",
      missing,
    });
  }
  if (available.length === 0) {
    return yield* TargetLibrariesUnavailable.make({
      reason: requireEach ? "named-none" : "scope-none",
    });
  }
  return { available, inScope };
});

const encodeValues = (
  job: Extract<AnswerJob, { values: unknown }>,
  env: AnswerEnv,
  sink: AnswerSink,
) =>
  Effect.gen(function* () {
    const decoded = job.values;
    const { available } = yield* targetLibraries(decoded.libraries, job.scope);
    const values = [];
    for (const library of available) {
      const listing = yield* listQueryValues(library, decoded);
      values.push({
        library: selectorKey(library.selector),
        name: library.name ?? "My Library",
        ...listing,
      });
    }
    const identity = yield* env.identity;
    const summary = {
      ok: true as const,
      identity,
      libraries: available.map(({ selector, name }) =>
        selector.type === "group"
          ? { ...selector, name: name ?? "" }
          : selector,
      ),
      request: {
        kind: decoded.kind,
        library: available.map(({ selector }) => selectorKey(selector)),
        ...(decoded.match === undefined ? {} : { match: decoded.match }),
        limit: decoded.limit,
      },
      returnedCount: values.reduce(
        (count, library) => count + library.returnedCount,
        0,
      ),
      truncated: values.some((library) => library.truncated),
    };
    yield* sink.head(summary);
    yield* emitListings(
      envelope(job.command, { ...summary, values: [] }),
      values,
      sink.emit,
    );
  });

const EMPTY_LIST_END = "[]\n}";

const emitListings = Effect.fnUntraced(function* (
  head: string,
  listings: readonly LibraryValues[],
  emit: EmitPiece<never>,
) {
  if (listings.length === 0) return yield* emit(head);
  yield* emit(`${head.slice(0, -EMPTY_LIST_END.length)}[`);
  for (const [index, listing] of listings.entries()) {
    const separator = index === 0 ? "" : ",";
    const item = indent(
      JSON.stringify({ ...listing, values: [] }, null, 2),
      "    ",
    );
    if (listing.values.length === 0) {
      yield* emit(`${separator}\n    ${item}`);
      continue;
    }
    yield* emit(
      `${separator}\n    ${item.slice(0, -indent(EMPTY_LIST_END, "    ").length)}[`,
    );
    for (const [at, value] of listing.values.entries())
      yield* emit(
        `${at === 0 ? "" : ","}\n        ${indent(JSON.stringify(value, null, 2), "        ")}`,
      );
    yield* emit("\n      ]\n    }");
  }
  yield* emit("\n  ]\n}");
});

const indent = (text: string, by: string) => text.replaceAll("\n", `\n${by}`);

interface DocumentContext {
  host: HostName;
  query: DecodedQuery;
  command: QueryCliCommand;
  identity: QueryIdentity;
  libraries: readonly LibraryWire[];
  format: QueryOutputFormat;
  onAnswerStep?: (ms: number) => void;
}

function warningAdvice(result: QuerySummary, context: DocumentContext) {
  return [
    ...result.warnings.map((warning) =>
      recoverWarning(context.query, warning, context.libraries),
    ),
    ...searchWarnings(result.search, context.query),
    ...citingCountWarnings(result.citations),
  ];
}

type Warning = Reply<
  ReturnType<typeof warningAdvice>[number]["diagnostic"]["code"]
>;

function answerSummary(
  result: QuerySummary,
  context: DocumentContext,
  warnings: readonly Warning[],
) {
  return {
    ok: true as const,
    identity: context.identity,
    libraries: context.libraries,
    request: {
      from: context.query.from,
      library: context.libraries.map(selectorKey),
      ...result.query,
      ...(context.query.searchKinds && {
        "search-in": context.query.searchKinds,
      }),
    },
    returnedCount: result.returnedCount,
    truncated: result.truncated,
    ...(result.totalCount === undefined
      ? {}
      : { totalCount: result.totalCount }),
    warnings: [
      ...new Map(
        warnings.map((warning) => [JSON.stringify(warning), warning]),
      ).values(),
    ],
    ...(result.search === undefined ? {} : { search: result.search }),
  };
}

const encoder = new TextEncoder();

function replayOn(job: QueryJobOf, env: AnswerEnv): Replay<ItemQueryDatabase> {
  return (query) => {
    let bytes = 0;
    return runQuery(
      { ...job, query, dataset: query.from },
      env,
      (result, context) => {
        if (warningAdvice(result, context).length > 0)
          return Effect.fail("warning");
        const summary = answerSummary(result, context, []);
        return encodeAnswer(result, jsonDocument(result, context, summary), {
          emit: (piece) => {
            bytes += encoder.encode(piece).length;
            return bytes <= INLINE_MAX_BYTES
              ? Effect.void
              : Effect.fail("too-large");
          },
        });
      },
    ).pipe(
      Effect.isSuccess,
      Effect.provideService(ItemQueryFieldObserver, () => {}),
    );
  };
}

function jsonDocument(
  result: QuerySummary,
  context: DocumentContext,
  summary: ReturnType<typeof answerSummary>,
) {
  return {
    format: "json" as const,
    head: envelope(context.command, {
      ...summary,
      ...(result.groups !== undefined ? { groups: [] } : { rows: [] }),
    }),
  };
}

const createDocument = Effect.fnUntraced(function* (
  result: QuerySummary,
  context: DocumentContext,
  { sink, replay }: { sink: AnswerSink; replay: Replay<ItemQueryDatabase> },
) {
  const warnings = yield* Effect.forEach(
    warningAdvice(result, context),
    (entry) =>
      checkedAdvice<Warning, ItemQueryDatabase>(context.host, entry, replay),
    { concurrency: 1 },
  );
  const summary = answerSummary(result, context, warnings);
  yield* sink.head(summary);
  const { format } = context;
  return yield* encodeAnswer(
    result,
    format === "json" ? jsonDocument(result, context, summary) : { format },
    { emit: sink.emit, onAnswerStep: context.onAnswerStep },
  );
});

export type AnswerFailure =
  | ItemQueryResultTooLarge
  | ItemQueryMemoryLimit
  | ItemQueryTimeLimit
  | DbUnavailable
  | ItemQueryError
  | ItemQueryLayoutError
  | ItemQueryDatabaseError
  | TargetLibrariesUnavailable;

const dieOfDefect = (defect: unknown): Effect.Effect<never> =>
  Effect.logError("ZotLit Query failed with a defect").pipe(
    Effect.annotateLogs({ failure: failureFacts(defect) }),
    withLogCategory("item-query"),
    Effect.andThen(
      cannotFail(
        "ZotLit Query failed with an internal error.",
        Redacted.make(defect),
      ),
    ),
  );

function failureDiagnostic(
  failed: AnswerFailure,
  parameter: NamedLibraries["parameter"] | undefined,
  context?: Pick<DocumentContext, "host" | "query"> & {
    replay: Replay<ItemQueryDatabase>;
  },
): Effect.Effect<Diagnostic, never, ItemQueryDatabase> {
  if (failed._tag === "ItemQueryResultTooLarge")
    return Effect.succeed(
      failed.reason === "row"
        ? diagnostic("online-record-too-large", {
            parameter: "fields",
          })
        : diagnostic("online-result-too-large", {
            parameter: "limit",
          }),
    );
  if (failed._tag === "ItemQueryMemoryLimit")
    return Effect.succeed(diagnostic("query-memory-limit"));
  if (failed._tag === "ItemQueryTimeLimit")
    return Effect.succeed(
      diagnostic("query-time-limit", { limitMs: failed.limitMs }),
    );
  if (failed._tag === "TargetLibrariesUnavailable")
    return Effect.succeed(targetLibrariesFailure(failed, parameter));
  if (failed._tag === "ItemQueryError")
    return context
      ? checkedAdvice(
          context.host,
          recoverQuery(context.query, failed),
          context.replay,
        )
      : Effect.succeed(engineReply(failed));
  if (failed._tag === "DbUnavailable")
    return Effect.succeed(diagnostic("database-error"));
  if (failed._tag === "ItemQueryLayoutError")
    return Effect.succeed(
      diagnostic("unsupported-database-layout", { missing: failed.missing }),
    );
  if (failed.causeTag === "ItemQuerySortRecordTooLarge")
    return Effect.succeed(
      diagnostic("online-record-too-large", {
        parameter: "sort",
      }),
    );
  return Effect.logError(
    "ZotLit Query failed to read the Zotero database",
  ).pipe(
    Effect.annotateLogs({ failure: failureFacts(failed) }),
    withLogCategory("item-query"),
    Effect.as(diagnostic("database-error")),
  );
}

function targetLibrariesFailure(
  { reason, missing }: TargetLibrariesUnavailable,
  parameter: NamedLibraries["parameter"] | undefined,
): Diagnostic {
  if (reason === "named-missing" && missing)
    return diagnostic("library-not-found", { library: missing, parameter });
  return diagnostic(
    reason === "named-none" ? "source-unavailable" : "no-library-available",
  );
}
