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
import { noCorrection } from "@zotlit/query-views/worker/item-query/advice.ts";
import {
  QUERY_COMMAND,
  QUERY_GUIDE_COMMAND,
  QUERY_SCHEMA_COMMAND,
  QUERY_VALUES_COMMAND,
  CONTRACT_VERSION,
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
import type { QueryCommand } from "@zotlit/query-views/worker/item-query/worker-protocol.ts";
import type { DbUnavailable } from "@zotlit/zotero-reads/contract/db-unavailable.ts";
import { MY_LIBRARY_SCOPE } from "@zotlit/zotero-reads/contract/library-scope.ts";
import type { DecodedQuery } from "@zotlit/zotero-reads/contract/query-codec.ts";
import type { QueryFailed } from "@zotlit/zotero-reads/contract/rpc.ts";
import type { Connection } from "@zotlit/zotero-reads/worker/connection.ts";

import type {
  CliAnswer,
  CliArguments,
  NoCopyDiagnostic,
  NoCopyStatus,
} from "./interface.ts";
import { CLI_ARGUMENTS_SHAPE, QUERY_CAPABILITIES } from "./interface.ts";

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
        DbUnavailable: () =>
          Effect.succeed(failure(command, diagnostic("source-unavailable"))),
        QueryFailed: (error) =>
          Effect.succeed(failure(command, error.diagnostic)),
        DeliveryFailure: ({ code }) =>
          Effect.succeed(failure(command, diagnostic(code))),
      }),
    );
}

const REPLICA_ERRORS = {
  "invalid-argument": CLI_ARGUMENTS_SHAPE,
  "internal-error":
    "ZotLit Query failed with an internal error of the replica.",
};

export function replicaFailure(
  command: QueryCliCommand,
  code: keyof typeof REPLICA_ERRORS,
): CliAnswer {
  const diagnostic = noCorrection(
    renderDiagnostic({ code, message: REPLICA_ERRORS[code], hint: "" }),
  );
  return JSON.stringify(
    { contractVersion: CONTRACT_VERSION, command, ok: false, diagnostic },
    null,
    2,
  );
}

const NO_COPY_REASON = {
  "never-synced": "The library has never synced.",
  syncing: "The first sync is in progress.",
  refused: "Zotero refused the key for the last sync.",
  failed: "The library copy is missing or unreadable.",
  outdated: "The copy has an older storage format.",
} satisfies Record<NoCopyStatus["state"], string>;

export function noCopyAnswer(
  command: QueryCliCommand,
  status: NoCopyStatus,
): CliAnswer {
  const reason = NO_COPY_REASON[status.state];
  const replica: NoCopyStatus =
    "reason" in status ? { state: status.state, reason, copy: null } : status;
  const value: NoCopyDiagnostic = {
    ...noCorrection(
      renderDiagnostic({
        code: "source-unavailable",
        message: `The replica holds no copy of the library. ${reason}`,
        hint: "",
      }),
    ),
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
    const run = (query: DecodedQuery) =>
      answerJob(
        { schema: false, dataset: query.from, command: QUERY_COMMAND, query },
        source,
        answerTarget(query),
      );
    return decodeQuery(cliInput(args)).pipe(
      Effect.matchEffect({
        onFailure: (rejection) =>
          Effect.map(
            queryRejection(rejection, QUERY_CAPABILITIES.wordSearch, {
              decodeQuery,
              replay: replayInline(run),
            }),
            (diagnostic) => failure(QUERY_COMMAND, diagnostic),
          ),
        onSuccess: run,
      }),
    );
  },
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
