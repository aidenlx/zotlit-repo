import { Context, Effect, FileSystem, Layer, Stream } from "effect";

import { ItemQueryStatementMeter } from "@zotlit/db/item-query";
import { searchSizes } from "@zotlit/db/search";
import { ItemQueryFieldObserver } from "@zotlit/item-query";
import type { QueryStop } from "@zotlit/item-query";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import type { CliRejection } from "@zotlit/obsidian-kit/worker/cli-params.ts";
import type {
  AnswerTarget,
  DeliveryFailure,
} from "@zotlit/query-views/obsidian/item-query/delivery.ts";
import {
  answerTarget,
  deliverAnswer,
} from "@zotlit/query-views/obsidian/item-query/delivery.ts";
import {
  QUERY_COMMAND,
  QUERY_GUIDE_COMMAND,
  QUERY_SCHEMA_COMMAND,
  QUERY_VALUES_COMMAND,
  diagnostic,
  failure,
  rejectionDiagnostic,
} from "@zotlit/query-views/worker/item-query/contract.ts";
import type { QueryCliCommand } from "@zotlit/query-views/worker/item-query/contract.ts";
import {
  decodeSchemaArguments,
  decodeValues,
  queryDecoder,
} from "@zotlit/query-views/worker/item-query/decode.ts";
import {
  decodeGuideArguments,
  guideFor,
} from "@zotlit/query-views/worker/item-query/guide.ts";
import { makeQueryJobRunner } from "@zotlit/query-views/worker/item-query/job.ts";
import {
  queryRejection,
  replayInline,
} from "@zotlit/query-views/worker/item-query/recovery.ts";
import { problem, line } from "@zotlit/query-views/worker/item-query/render.ts";
import type { QueryCommand } from "@zotlit/query-views/worker/item-query/worker-protocol.ts";
import type { DbUnavailable } from "@zotlit/zotero-reads/contract/db-unavailable.ts";
import { MY_LIBRARY_SCOPE } from "@zotlit/zotero-reads/contract/library-scope.ts";
import type { DecodedQuery } from "@zotlit/zotero-reads/contract/query-codec.ts";
import type { QueryFailed } from "@zotlit/zotero-reads/contract/rpc.ts";
import { Connection } from "@zotlit/zotero-reads/worker/connection.ts";
import {
  ItemSearch,
  layerFullTextItemSearch,
} from "@zotlit/zotero-reads/worker/item-search.ts";
import {
  layerNoPdfTexts,
  PdfTexts,
  searchWithPages,
} from "@zotlit/zotero-reads/worker/pdf-texts.ts";
import { INDEX_BUDGET_MIB } from "@zotlit/zotero-reads/worker/replica-driver.ts";

import type { CliAnswer, CliArguments, NoCopyStatus } from "./interface.ts";
import type { ReadCostRecorder } from "./read-cost.ts";

export interface AnswerSource {
  readonly connection: Connection["Service"];
  readonly budgetBytes: number;
  readonly stop: () => QueryStop;
  readonly pluginVersion: string;
  readonly cost: ReadCostRecorder;
}

const HOST = "cloud";
const renderGuide = guideFor(HOST);
let jobs = 0;
const decodeQuery = queryDecoder(() => true);
const NO_VAULT = { name: "", path: "" };
const NO_ATTACHMENT_FILES = { dataDir: null, baseAttachmentPath: null };
const noFileSystem = FileSystem.layerNoop({});
const layerSearch = Layer.merge(
  layerFullTextItemSearch({
    slipTerms: searchSizes(INDEX_BUDGET_MIB).slipTerms,
  }),
  layerNoPdfTexts,
);

function answerJob(
  command: QueryCommand,
  { connection, budgetBytes, stop, cost }: AnswerSource,
  target: AnswerTarget = { kind: "inline" },
): Effect.Effect<CliAnswer> {
  const runner = makeQueryJobRunner({ meter: {}, stop, host: HOST });
  const answer = Stream.unwrap(
    Effect.gen(function* () {
      const client = yield* connection.borrow;
      // Each part of the job reads through this borrow: a second one can wait for a sync that waits for this one.
      const services = yield* Layer.build(
        Layer.provide(
          layerSearch,
          Layer.succeed(Connection)({
            ...connection,
            borrow: Effect.succeed(client),
          }),
        ),
      );
      const itemSearch = Context.get(services, ItemSearch);
      const pdfTexts = Context.get(services, PdfTexts);
      const revision = connection.libraryRevision;
      const recentRows =
        connection.recentRows !== undefined && (yield* connection.recentRows);
      return runner.answer(
        {
          ...command,
          id: `cloud-${++jobs}`,
          vault: NO_VAULT,
          scope: MY_LIBRARY_SCOPE,
          attachmentPaths: NO_ATTACHMENT_FILES,
          measure: false,
        },
        {
          client,
          identity: connection.identity(client),
          budgetBytes,
          search: searchWithPages(itemSearch, pdfTexts),
          ...(revision && {
            libraryRevision: (id: number) => revision(client, id),
          }),
          ...(recentRows && { recentRows }),
        },
      );
    }),
  ).pipe(
    Stream.tap((part) =>
      Effect.sync(() => {
        if (
          part._tag === "Head" &&
          typeof part.summary.returnedCount === "number"
        )
          cost.note({ rowsReturned: part.summary.returnedCount });
      }),
    ),
    Stream.provide(noFileSystem),
  );
  return deliverAnswer({
    command: command.command,
    target,
    answer,
    files: undefined,
  }).pipe(
    replyFailure(command.command),
    Effect.provideService(ItemQueryStatementMeter, cost.meter),
    Effect.provideService(ItemQueryFieldObserver, cost.note),
  );
}

function replyFailure(command: QueryCliCommand) {
  return (
    reply: Effect.Effect<
      CliAnswer,
      DbUnavailable | QueryFailed | DeliveryFailure
    >,
  ): Effect.Effect<CliAnswer> =>
    reply.pipe(
      Effect.catchTags({
        DbUnavailable: () =>
          Effect.succeed(failure(command, diagnostic("source-unavailable"))),
        QueryFailed: (error) =>
          Effect.succeed(failure(command, error.diagnostic)),
        DeliveryFailure: ({ code }) =>
          Effect.succeed(failure(command, diagnostic(code))),
      }),
    );
}

export function replicaFailure(
  command: QueryCliCommand,
  code:
    | "internal-error"
    | "invalid-argument"
    | "invalid-id"
    | "query-id-in-use",
): CliAnswer {
  const diagnostic = problem(
    code === "invalid-id" ? "invalid-argument" : code,
    line("replica", code),
  );
  return failure(command, diagnostic);
}

export function noCopyAnswer(
  command: QueryCliCommand,
  status: NoCopyStatus,
): CliAnswer {
  const replica = "reason" in status ? { state: status.state } : status;
  const value = {
    ...problem("source-unavailable", line("no-copy", status.state)),
    replica,
  };
  return failure(command, value);
}

function decoded<A>(
  command: QueryCliCommand,
  decode: Effect.Effect<A, CliRejection>,
  answer: (request: A) => Effect.Effect<CliAnswer>,
): Effect.Effect<CliAnswer> {
  return decode.pipe(
    Effect.matchEffect({
      onFailure: (rejection) =>
        Effect.succeed(failure(command, rejectionDiagnostic(rejection))),
      onSuccess: answer,
    }),
  );
}

export const answerCli = {
  query: (args: CliArguments, source: AnswerSource) => {
    const run = (query: DecodedQuery, cost: ReadCostRecorder) => {
      cost.note({ from: query.from });
      return answerJob(
        { schema: false, dataset: query.from, command: QUERY_COMMAND, query },
        { ...source, cost },
        answerTarget(query),
      );
    };
    const corrected = { ...source.cost, note: () => {} };
    return decodeQuery(cliInput(args)).pipe(
      Effect.matchEffect({
        onFailure: (rejection) =>
          Effect.map(
            queryRejection(rejection, HOST, {
              decodeQuery,
              replay: replayInline((query) => run(query, corrected)),
            }),
            (diagnostic) => failure(QUERY_COMMAND, diagnostic),
          ),
        onSuccess: (query) => run(query, source.cost),
      }),
    );
  },
  values: (args: CliArguments, source: AnswerSource) =>
    decoded(QUERY_VALUES_COMMAND, decodeValues(cliInput(args)), (values) => {
      source.cost.note({ from: values.kind });
      return answerJob(
        { schema: false, command: QUERY_VALUES_COMMAND, values },
        source,
      );
    }),
  schema: (args: CliArguments, source: AnswerSource) =>
    decoded(
      QUERY_SCHEMA_COMMAND,
      decodeSchemaArguments(cliInput(args)),
      ({ from }) =>
        answerJob(
          {
            schema: true,
            ...(from === undefined ? {} : { dataset: from }),
            command: QUERY_SCHEMA_COMMAND,
            pluginVersion: source.pluginVersion,
          },
          source,
        ),
    ),
  guide: (args: CliArguments) =>
    decoded(
      QUERY_GUIDE_COMMAND,
      decodeGuideArguments(cliInput(args), HOST),
      (topic) => Effect.succeed(renderGuide(topic)),
    ),
};
