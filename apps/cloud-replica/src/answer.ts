import { Effect, FileSystem, Stream } from "effect";

import { renderDiagnostic } from "@zotlit/item-query";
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
  deliveryDiagnostic,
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
import { queryRejection } from "@zotlit/query-views/worker/item-query/recovery.ts";
import type { QueryCommand } from "@zotlit/query-views/worker/item-query/worker-protocol.ts";
import type { DbUnavailable } from "@zotlit/zotero-reads/contract/db-unavailable.ts";
import { MY_LIBRARY_SCOPE } from "@zotlit/zotero-reads/contract/library-scope.ts";
import type { QueryFailed } from "@zotlit/zotero-reads/contract/rpc.ts";
import type { Connection } from "@zotlit/zotero-reads/worker/connection.ts";

import type {
  CliAnswer,
  CliArguments,
  NoCopyDiagnostic,
  NoCopyStatus,
} from "./interface.ts";
import { QUERY_CAPABILITIES } from "./interface.ts";

export interface AnswerSource {
  readonly connection: Connection["Service"];
  readonly budgetBytes: number;
  readonly pluginVersion: string;
}

const renderGuide = guideFor(QUERY_CAPABILITIES);
const runner = makeQueryJobRunner({ meter: {}, ...QUERY_CAPABILITIES });
let jobs = 0;
const decodeQuery = queryDecoder(() => true);
const NO_VAULT = { name: "", path: "" };
const NO_ATTACHMENT_FILES = { dataDir: null, baseAttachmentPath: null };
const noFileSystem = FileSystem.layerNoop({});

function answerJob(
  command: QueryCommand,
  { connection, budgetBytes }: AnswerSource,
  target: AnswerTarget = { kind: "inline" },
): Effect.Effect<CliAnswer> {
  const answer = Stream.unwrap(
    Effect.gen(function* () {
      const client = yield* connection.borrow;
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
          ...(revision && {
            libraryRevision: (id: number) => revision(client, id),
          }),
          ...(recentRows && { recentRows }),
        },
      );
    }),
  ).pipe(Stream.provide(noFileSystem));
  return deliverAnswer({
    command: command.command,
    target,
    answer,
    files: undefined,
  }).pipe(replyFailure(command.command));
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
        DbUnavailable: (error) =>
          Effect.succeed(
            failure(command, diagnostic("source-unavailable", error.message)),
          ),
        QueryFailed: (error) =>
          Effect.succeed(failure(command, error.diagnostic)),
        DeliveryFailure: ({ code, message }) =>
          Effect.succeed(
            failure(
              command,
              deliveryDiagnostic(
                { code, message },
                command,
                QUERY_CAPABILITIES.wordSearch,
              ),
            ),
          ),
      }),
    );
}

const NO_COPY_HINT =
  "Read diagnostic.replica for the state of the copy. When no sync runs, call sync with a Zotero API key that can read the library. When status() gives ready, run the command again.";

function noCopyMessage(replica: NoCopyStatus): string {
  switch (replica.state) {
    case "never-synced":
      return "The replica holds no copy of the library: no sync ran.";
    case "syncing":
      return "The replica holds no copy of the library yet: the first sync runs.";
    case "refused":
      return `The replica holds no copy of the library: Zotero refused the key of the last sync. ${replica.reason}`;
    case "failed":
    case "outdated":
      return `The replica holds no copy of the library. ${replica.reason}`;
  }
}

export function noCopyAnswer(
  command: QueryCliCommand,
  replica: NoCopyStatus,
): CliAnswer {
  const value: NoCopyDiagnostic = {
    ...renderDiagnostic({
      code: "source-unavailable",
      message: noCopyMessage(replica),
      hint: NO_COPY_HINT,
    }),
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
        command === QUERY_COMMAND
          ? Effect.map(
              queryRejection(
                rejection,
                QUERY_CAPABILITIES.wordSearch,
                decodeQuery,
              ),
              (diagnostic) => failure(command, diagnostic),
            )
          : Effect.succeed(failure(command, rejectionDiagnostic(rejection))),
      onSuccess: answer,
    }),
  );
}

export const answerCli = {
  query: (args: CliArguments, source: AnswerSource) =>
    decoded(QUERY_COMMAND, decodeQuery(cliInput(args)), (request) => {
      const { query, target } = answerTarget(request);
      return answerJob(
        { schema: false, dataset: query.from, command: QUERY_COMMAND, query },
        source,
        target,
      );
    }),
  values: (args: CliArguments, source: AnswerSource) =>
    decoded(QUERY_VALUES_COMMAND, decodeValues(cliInput(args)), (values) =>
      answerJob(
        { schema: false, command: QUERY_VALUES_COMMAND, values },
        source,
      ),
    ),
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
      decodeGuideArguments(cliInput(args), QUERY_CAPABILITIES.wordSearch),
      (topic) => Effect.succeed(renderGuide(topic)),
    ),
};
