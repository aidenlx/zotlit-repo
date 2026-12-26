import type { ExportFiles } from "#core/item-query/export-files.ts";
import type { Replay } from "#worker/item-query/advice.ts";
import type {
  Diagnostic,
  QueryCliCommand,
} from "#worker/item-query/contract.ts";
import type { ExportPathCheck } from "#worker/item-query/decode.ts";
import type {
  QueryViewOutcome,
  QueryViewRequest,
} from "#worker/item-query/query-view.ts";
import type {
  SearchValuesReply,
  SearchValuesRequest,
} from "#worker/item-query/search-values.ts";
import type { QueryObserver } from "#worker/item-query/trace.ts";
import type {
  QueryAnswer,
  QueryCommand,
  QueryJob,
  QueryTypedCommand,
  QueryTypedJob,
  QueryViewCommand,
} from "#worker/item-query/worker-protocol.ts";
import {
  Cause,
  Context,
  Effect,
  Exit,
  Fiber,
  FiberMap,
  Layer,
  Option,
  Result,
  Schema,
  Scope,
  Stream,
} from "effect";
import { SecureRandom } from "effect/crypto";
import type { RpcClientError } from "effect/rpc";

import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import { VaultDiskOption } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import type { CliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import type { CliRejection } from "@zotlit/obsidian-kit/worker/cli-params.ts";
import { awaitOwned } from "@zotlit/plugin-kernel/effect-fiber.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { isScopeClosed } from "@zotlit/plugin-kernel/effect-scope.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { libraryFilePaths } from "@zotlit/plugin-services/obsidian/library-source/paths.ts";
import { UseLedger } from "@zotlit/plugin-services/obsidian/use-ledger/service.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type {
  DbUnavailable,
  ReadTooLarge,
} from "@zotlit/zotero-reads/contract/db-unavailable.ts";
import type {
  QueryFailed,
  SnapshotExpired,
} from "@zotlit/zotero-reads/contract/rpc.ts";

import type { DeliveryFailure } from "./delivery.ts";
import type { AnswerTarget } from "./delivery.ts";
import { answerTarget, deliverAnswer, reportCancel } from "./delivery.ts";

import {
  QUERY_COMMAND,
  QUERY_SCHEMA_COMMAND,
  QUERY_VALUES_COMMAND,
  diagnostic,
  failure,
  queryCancelledText,
  queryIdInUseFailure,
  rejectionDiagnostic,
} from "#worker/item-query/contract.ts";
import {
  decodeSchemaArguments,
  decodeValues,
  queryDecoder,
} from "#worker/item-query/decode.ts";
import { queryRejection, replayInline } from "#worker/item-query/recovery.ts";

function readRefusal(error: ReadTooLarge): Diagnostic {
  return diagnostic(
    (
      {
        queue: "online-read-busy",
        record: "online-record-too-large",
        request: "online-request-too-large",
      } as const
    )[error.reason],
  );
}

function failedAnswer(
  typed: QueryTypedCommand,
  reason: Diagnostic,
): QueryAnswer {
  const { command } = typed;
  if ("view" in typed)
    return { command, view: { kind: "failed", diagnostic: reason } };
  return "searchValues" in typed
    ? { command, searchValues: { kind: "failed" } }
    : { command };
}

export type ItemQueryError = SnapshotExpired | RpcClientError.RpcClientError;

export class QueryCancelled extends Schema.TaggedError<
  QueryCancelled,
  { readonly brand: unique symbol }
>()("QueryCancelled", { message: Schema.String }) {}

export type QueryMeasure = QueryObserver & { heap: boolean };

export class QueryService extends Context.Service<
  QueryService,
  {
    query(
      params: CliInput,
    ): Effect.Effect<string, QueryCancelled | ItemQueryError>;
    measure(
      params: CliInput,
      measure: QueryMeasure,
    ): Effect.Effect<string, QueryCancelled | ItemQueryError>;
    values(
      params: CliInput,
    ): Effect.Effect<string, QueryCancelled | ItemQueryError>;
    schema(
      params: CliInput,
    ): Effect.Effect<string, QueryCancelled | ItemQueryError>;
    run(
      request: QueryViewRequest,
    ): Effect.Effect<QueryViewOutcome, ItemQueryError>;
    readonly customFieldNames: Effect.Effect<readonly string[], ItemQueryError>;
    /** The values of a search key in the papers that the rest of a search leaves; null when the read was cancelled. */
    searchValues(
      request: SearchValuesRequest,
    ): Effect.Effect<SearchValuesReply | null, ItemQueryError>;
    cancel(id: string): Effect.Effect<boolean>;
    readonly runningJobs: Effect.Effect<number>;
    readonly viewRuns: Effect.Effect<number>;
    readonly changed: Stream.Stream<void>;
  }
>()("zotlit/item-query/QueryService") {}

const unnamedKey = (): string => `:${SecureRandom.uuidV4Unsafe()}`;

export interface QueryExports {
  readonly files: ExportFiles;
  readonly isPath: ExportPathCheck;
}

export function layerQueryService({
  pluginVersion,
  exports,
}: {
  readonly pluginVersion: string;
  readonly exports: QueryExports | undefined;
}): Layer.Layer<
  QueryService,
  never,
  | ZoteroReads
  | ZoteroPref
  | LibraryScope
  | UseLedger
  | ObsidianEnv
  | VaultDiskOption
> {
  const decodeQuery = queryDecoder(exports?.isPath ?? (() => true));
  return Layer.effect(
    QueryService,
    Effect.gen(function* () {
      const { reads } = yield* ZoteroReads;
      const pref = yield* ZoteroPref;
      const libraryScope = yield* LibraryScope;
      const useLedger = yield* UseLedger;
      const env = yield* ObsidianEnv;
      const disk = yield* VaultDiskOption;
      const scope = yield* Scope.Scope;
      const jobs = yield* FiberMap.make<string, unknown, ItemQueryError>();
      let viewRuns = 0;

      const jobRunner = Effect.map(
        FiberMap.runtime(jobs)<never>(),
        (run) =>
          <A>(key: string, job: Effect.Effect<A, ItemQueryError>) =>
            run(key, job, { uninterruptible: true }),
      );

      const forkUnnamed = <A>(job: Effect.Effect<A, ItemQueryError>) =>
        Effect.map(jobRunner, (fork) => fork(unnamedKey(), job));

      const claim = <A>(
        job: Effect.Effect<A, ItemQueryError>,
        id: string,
      ): Effect.Effect<Fiber.Fiber<A, ItemQueryError> | undefined> =>
        Effect.map(jobRunner, (fork) =>
          FiberMap.hasUnsafe(jobs, id) ? undefined : fork(id, job),
        );

      const settle = <A>(
        fork: Effect.Effect<Fiber.Fiber<A, ItemQueryError> | undefined>,
      ): Effect.Effect<Option.Option<A> | undefined, ItemQueryError> =>
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const fiber = yield* fork;
            if (fiber === undefined) return undefined;
            const exit = yield* awaitOwned(fiber, restore);
            if (Exit.isSuccess(exit)) return Option.some(exit.value);
            if (Cause.hasInterruptsOnly(exit.cause)) return Option.none();
            return yield* Effect.failCause(exit.cause);
          }),
        );

      const contextOf = (id: string) =>
        Effect.gen(function* () {
          return {
            id,
            vault: {
              name: env.vaultName,
              path: Option.match(disk, {
                onNone: () => "",
                onSome: ({ basePath }) => basePath,
              }),
            },
            scope: yield* libraryScope.effective,
            uses: yield* useLedger.uses,
            attachmentPaths: yield* libraryFilePaths.pipe(
              Effect.provideService(ZoteroPref, pref),
            ),
          };
        });

      const jobOf = (
        command: QueryCommand,
        measure: QueryMeasure | undefined,
      ) =>
        Effect.map(
          contextOf(SecureRandom.uuidV4Unsafe()),
          (context) =>
            ({
              ...context,
              ...command,
              measure: measure !== undefined,
              ...(measure ? { heap: measure.heap } : {}),
            }) satisfies QueryJob,
        );

      const send = (
        command: QueryTypedCommand,
      ): Effect.Effect<QueryAnswer, ItemQueryError> =>
        Effect.gen(function* () {
          const id = SecureRandom.uuidV4Unsafe();
          const call = yield* Effect.forkChild(
            reads
              .ItemQuery({
                job: {
                  ...(yield* contextOf(id)),
                  ...command,
                } satisfies QueryTypedJob,
              })
              .pipe(
                Effect.catchTags({
                  ReadTooLarge: (error) =>
                    Effect.succeed(failedAnswer(command, readRefusal(error))),
                  DbUnavailable: () =>
                    Effect.succeed(
                      failedAnswer(command, diagnostic("source-unavailable")),
                    ),
                }),
              ),
          );
          const result = yield* Effect.interruptible(Fiber.join(call)).pipe(
            Effect.onInterrupt(() =>
              reads
                .CancelItemQuery({ id })
                .pipe(Effect.ignoreCause, Effect.ensuring(Fiber.await(call))),
            ),
          );
          if (result.cancelled) return yield* Effect.interrupt;
          return result;
        });

      const job = (
        command: QueryCommand,
        measure?: QueryMeasure,
        target: AnswerTarget = { kind: "inline" },
      ): Effect.Effect<string, ItemQueryError> =>
        Effect.gen(function* () {
          const job = yield* jobOf(command, measure);
          return yield* deliverAnswer({
            command: command.command,
            target,
            answer: reads.QueryAnswer({ job }),
            files: exports?.files,
            observer: measure,
          });
        }).pipe(
          replyFailure(command),
          Effect.onInterrupt(() => reportCancel(measure, "cleanup-finished")),
          withLogCategory("item-query"),
        );

      const start = Effect.fnUntraced(function* (
        command: QueryCliCommand,
        job: Effect.Effect<string, ItemQueryError>,
        id?: string,
      ) {
        const settled = yield* settle(
          id === undefined ? forkUnnamed(job) : claim(job, id),
        );
        if (settled === undefined)
          return queryIdInUseFailure(id ?? "", command);
        if (Option.isSome(settled)) return settled.value;
        return yield* QueryCancelled.make({
          message:
            id === undefined || isScopeClosed(scope)
              ? "The query was cancelled."
              : queryCancelledText(id),
        });
      });

      const query = (params: CliInput, measure?: QueryMeasure) =>
        Effect.gen(function* () {
          const command = QUERY_COMMAND;
          const request = yield* decodeOrAnswer(command, decodeQuery(params), {
            decodeQuery,
            replay: replayInline((query) =>
              start(
                command,
                job({ schema: false, dataset: query.from, command, query }),
                query.id,
              ),
            ),
          });
          if (Result.isFailure(request)) return request.failure;
          const query = request.success;
          return yield* start(
            command,
            job(
              { schema: false, dataset: query.from, command, query },
              measure,
              answerTarget(query),
            ),
            query.id,
          );
        });

      return QueryService.of({
        query: Effect.fn("QueryService.query")((params: CliInput) =>
          query(params),
        ),
        measure: Effect.fn("QueryService.measure")(
          (params: CliInput, measure: QueryMeasure) => query(params, measure),
        ),
        values: Effect.fn("QueryService.values")(function* (params: CliInput) {
          const command = QUERY_VALUES_COMMAND;
          const request = yield* decodeOrAnswer(command, decodeValues(params));
          if (Result.isFailure(request)) return request.failure;
          return yield* start(
            command,
            job({ schema: false, command, values: request.success }),
          );
        }),
        schema: Effect.fn("QueryService.schema")(function* (params: CliInput) {
          const command = QUERY_SCHEMA_COMMAND;
          const request = yield* decodeOrAnswer(
            command,
            decodeSchemaArguments(params),
          );
          if (Result.isFailure(request)) return request.failure;
          const { from } = request.success;
          return yield* start(
            command,
            job({
              schema: true,
              ...(from === undefined ? {} : { dataset: from }),
              command,
              pluginVersion,
            }),
          );
        }),
        run: Effect.fn("QueryService.run")(function* (
          request: QueryViewRequest,
        ) {
          if (__DEV__) viewRuns++;
          const command: QueryViewCommand = {
            command: QUERY_COMMAND,
            schema: false,
            view: request,
          };
          const settled = yield* settle(
            forkUnnamed(
              send(command).pipe(
                Effect.flatMap((answer) =>
                  answer.view
                    ? Effect.succeed(answer.view)
                    : cannotFail(
                        "The Worker answers a typed query with a view",
                        new Error(
                          "ZotLit Query answered a typed query with text.",
                        ),
                      ),
                ),
              ),
            ),
          );
          return Option.getOrElse(
            settled ?? Option.none(),
            (): QueryViewOutcome => ({ kind: "cancelled" }),
          );
        }),
        customFieldNames: Effect.gen(function* () {
          const settled = yield* settle(
            forkUnnamed(
              send({
                command: QUERY_SCHEMA_COMMAND,
                schema: false,
                customFields: true,
              }).pipe(Effect.map((answer) => answer.customFields ?? [])),
            ),
          );
          return Option.getOrElse(
            settled ?? Option.none(),
            (): readonly string[] => [],
          );
        }).pipe(Effect.withSpan("QueryService.customFieldNames")),
        searchValues: Effect.fn("QueryService.searchValues")(function* (
          request: SearchValuesRequest,
        ) {
          const settled = yield* settle(
            forkUnnamed(
              send({
                command: QUERY_VALUES_COMMAND,
                schema: false,
                searchValues: request,
              }).pipe(
                Effect.map(
                  ({ searchValues = { kind: "failed" as const } }) =>
                    searchValues,
                ),
              ),
            ),
          );
          return Option.getOrNull(settled ?? Option.none());
        }),
        cancel: Effect.fn("QueryService.cancel")(function* (id: string) {
          if (!FiberMap.hasUnsafe(jobs, id)) return false;
          yield* Effect.forkIn(FiberMap.remove(jobs, id), scope, {
            startImmediately: true,
          });
          return true;
        }),
        runningJobs: FiberMap.size(jobs).pipe(
          Effect.withSpan("QueryService.runningJobs"),
        ),
        viewRuns: Effect.sync(() => viewRuns).pipe(
          Effect.withSpan("QueryService.viewRuns"),
        ),
        changed: useLedger.changes.pipe(
          Stream.drop(1),
          Stream.map(() => undefined),
        ),
      });
    }).pipe(withLogCategory("item-query")),
  );
}

function replyFailure(command: QueryCommand) {
  return <R>(
    reply: Effect.Effect<
      string,
      | ItemQueryError
      | DbUnavailable
      | ReadTooLarge
      | QueryFailed
      | DeliveryFailure,
      R
    >,
  ): Effect.Effect<string, ItemQueryError, R> =>
    reply.pipe(
      Effect.catchTags({
        DbUnavailable: () =>
          Effect.succeed(
            failure(command.command, diagnostic("source-unavailable")),
          ),
        ReadTooLarge: (error) =>
          Effect.succeed(failure(command.command, readRefusal(error))),
        QueryFailed: (error) =>
          Effect.succeed(failure(command.command, error.diagnostic)),
        DeliveryFailure: ({ code }) =>
          Effect.succeed(failure(command.command, diagnostic(code))),
      }),
    );
}

function decodeOrAnswer<A>(
  command: QueryCliCommand,
  decode: Effect.Effect<A, CliRejection>,
  recovery?: {
    decodeQuery: ReturnType<typeof queryDecoder>;
    replay: Replay<never>;
  },
): Effect.Effect<Result.Result<A, string>> {
  return decode.pipe(
    Effect.catch((rejection) =>
      Effect.flatMap(
        recovery
          ? queryRejection(rejection, "plugin", recovery)
          : Effect.succeed(rejectionDiagnostic(rejection)),
        (diagnostic) => Effect.fail(failure(command, diagnostic)),
      ),
    ),
    Effect.result,
  );
}

declare module "@zotlit/obsidian-kit/view-atoms.ts" {
  interface ViewServiceRegistry {
    QueryService: QueryService;
  }
}
