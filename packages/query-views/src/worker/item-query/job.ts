import { Clock, Effect, Queue, Stream } from "effect";
import { Scheduler } from "effect";

import type { ZoteroDatabase } from "@zotlit/db";
import { ItemQueryDatabase } from "@zotlit/db/item-query";
import {
  deadlineStop,
  ItemQueryScheduler,
  ItemQuerySearch,
  ItemQueryStop,
} from "@zotlit/item-query";
import type {
  QueryStop,
  ResolveAttachmentFile,
  SearchPort,
} from "@zotlit/item-query";
import type { CloudPages } from "@zotlit/item-query/cloud-pages";
import { monotonicMillis } from "@zotlit/plugin-kernel/worker/effect-clock.ts";
import { scheduleWorkerTask } from "@zotlit/plugin-kernel/worker/scheduling.ts";
import type { DbUnavailable } from "@zotlit/zotero-reads/contract/db-unavailable.ts";
import { cancelledItemQuery } from "@zotlit/zotero-reads/contract/item-query.ts";
import type { QueryAnswerPart } from "@zotlit/zotero-reads/contract/rpc.ts";
import { QueryFailed } from "@zotlit/zotero-reads/contract/rpc.ts";
import { cloudPagePort } from "@zotlit/zotero-reads/worker/cloud-pages.ts";
import type { QueryJobRunner } from "@zotlit/zotero-reads/worker/handlers.ts";
import { searchWithPages } from "@zotlit/zotero-reads/worker/pdf-texts.ts";

import type { HostName } from "./advice.ts";
import type { AnswerSink } from "./answer.ts";
import {
  encodeCommand,
  queryFailed,
  answerCustomFields,
  answerSearchValues,
  answerView,
} from "./answer.ts";
import { makeAttachmentFileResolver } from "./attachment-files.ts";
import type { QueryIdentity } from "./contract.ts";
import { LOCAL_QUERY_TIME_LIMIT_MS } from "./contract.ts";
import type { QueryMeter, WorkerMeasurement } from "./trace.ts";
import { createTrace, finishTrace } from "./trace.ts";
import type {
  QueryAnswer,
  QueryJob,
  QueryTypedJob,
} from "./worker-protocol.ts";

const oneDeadlineForJob = () => {
  let stop: QueryStop | undefined;
  return () => (stop ??= deadlineStop(LOCAL_QUERY_TIME_LIMIT_MS));
};

export interface QueryJobEnv {
  readonly host?: HostName;
  readonly yieldToForeground?: boolean;
  readonly stop?: () => QueryStop;
  readonly budgetBytes?: number;
  client: ZoteroDatabase;
  readonly libraryRevision?: (libraryID: number) => object;
  readonly state?: (readsSearchIndex: boolean) => string;
  readonly recentRows?: true;
  readonly search?: SearchPort;
  identity: Effect.Effect<QueryIdentity, DbUnavailable>;
  attachmentFiles: ResolveAttachmentFile;
  meter: QueryMeter;
}

export function runQueryJob(
  job: QueryTypedJob,
  env: Pick<
    QueryJobEnv,
    | "client"
    | "attachmentFiles"
    | "yieldToForeground"
    | "stop"
    | "libraryRevision"
    | "state"
    | "recentRows"
    | "budgetBytes"
    | "search"
  >,
): Effect.Effect<QueryAnswer> {
  const answer = (): Effect.Effect<QueryAnswer, never, ItemQueryDatabase> => {
    if ("view" in job)
      return answerView(job, { attachmentFiles: env.attachmentFiles });
    if ("searchValues" in job) return answerSearchValues(job);
    return answerCustomFields(job.command);
  };
  return answer().pipe(
    onItemQueryDatabase({ ...env, search: searchFor(job, env) }),
  );
}

function searchFor(
  job: QueryTypedJob,
  { client, search }: Pick<QueryJobEnv, "client" | "search">,
): SearchPort | undefined {
  let pages: CloudPages | undefined;
  if ("view" in job) pages = job.view.cloudPages;
  else if ("searchValues" in job) pages = job.searchValues.cloudPages;
  return search === undefined || pages === undefined
    ? search
    : searchWithPages(search, {
        ...cloudPagePort(client, pages),
        citations: search.citations,
      });
}

export function answerParts(
  job: QueryJob,
  env: QueryJobEnv,
): Stream.Stream<QueryAnswerPart, QueryFailed> {
  return Stream.unwrap(
    Effect.gen(function* () {
      const clock = yield* Clock.Clock;
      const now = monotonicMillis(clock);
      const startedAt = now();
      const trace = job.measure
        ? createTrace(env.meter, job.heap ?? false, now)
        : undefined;
      const answerSteps: number[] = [];
      const measured =
        trace &&
        ((): WorkerMeasurement =>
          JSON.parse(
            JSON.stringify(finishTrace(trace, { startedAt, answerSteps })),
          ) as WorkerMeasurement);
      return answerStream(
        (sink) =>
          encodeCommand(
            job,
            {
              identity: env.identity,
              host: env.host,
              attachmentFiles: env.attachmentFiles,
              instrument: trace?.instrument,
              onAnswerStep: trace && ((ms: number) => answerSteps.push(ms)),
            },
            sink,
          ).pipe(
            queryFailed(job, env),
            Effect.mapError((failed) =>
              measured
                ? QueryFailed.make({
                    diagnostic: failed.diagnostic,
                    measurement: measured(),
                  })
                : failed,
            ),
            onItemQueryDatabase(env),
          ),
        measured,
        env.budgetBytes,
      );
    }),
  );
}

const onItemQueryDatabase =
  ({
    client,
    yieldToForeground,
    stop,
    libraryRevision,
    state,
    recentRows,
    budgetBytes,
    search,
  }: Pick<
    QueryJobEnv,
    | "client"
    | "yieldToForeground"
    | "stop"
    | "libraryRevision"
    | "state"
    | "recentRows"
    | "budgetBytes"
    | "search"
  >) =>
  <A, E>(run: Effect.Effect<A, E, ItemQueryDatabase>): Effect.Effect<A, E> =>
    run.pipe(
      Effect.provideService(ItemQueryDatabase, {
        client,
        libraryRevision,
        budgetBytes,
        ...(state && { state }),
        ...(recentRows && { recentRows }),
      }),
      Effect.provideService(ItemQuerySearch, search ?? null),
      Effect.provideService(ItemQueryStop, stop),
      Effect.provideService(
        Scheduler.Scheduler,
        new ItemQueryScheduler(
          yieldToForeground ? { pause: scheduleWorkerTask } : undefined,
        ),
      ),
    );

export function answerStream<E, R>(
  produce: (sink: AnswerSink) => Effect.Effect<void, E, R>,
  measured?: () => WorkerMeasurement,
  budgetBytes?: number,
): Stream.Stream<QueryAnswerPart, E, R> {
  return Stream.callback<QueryAnswerPart, E, R>(
    (queue) =>
      Effect.gen(function* () {
        const offer = (part: QueryAnswerPart) =>
          Effect.asVoid(Queue.offer(queue, part));
        let pending = "";
        const chunkBytes =
          budgetBytes === undefined
            ? 256 * 1024
            : Math.max(4, Math.floor(budgetBytes / 128));
        const flush = Effect.gen(function* () {
          for (let at = 0; at < pending.length;) {
            const bytes = new Uint8Array(
              Math.min(chunkBytes, (pending.length - at) * 3),
            );
            const encoded = encoder.encodeInto(pending.slice(at), bytes);
            at += encoded.read;
            yield* offer({
              _tag: "Chunk",
              bytes: bytes.subarray(0, encoded.written),
            });
          }
          pending = "";
        });
        yield* produce({
          head: (summary) => offer({ _tag: "Head", summary }),
          emit: (piece) =>
            Effect.gen(function* () {
              for (let at = 0; at < piece.length;) {
                let end = Math.min(
                  piece.length,
                  at + Math.max(1, chunkBytes - pending.length),
                );
                const tail = piece.charCodeAt(end - 1);
                if (end < piece.length && tail >= 0xd800 && tail <= 0xdbff)
                  end++;
                pending += piece.slice(at, end);
                at = end;
                if (
                  pending.length >= chunkBytes &&
                  !(end === piece.length && tail >= 0xd800 && tail <= 0xdbff)
                )
                  yield* flush;
              }
            }),
        });
        yield* flush;
        if (measured) yield* offer({ _tag: "Trace", measurement: measured() });
        yield* Queue.end(queue);
      }),
    { bufferSize: 0 },
  );
}

export interface QueryJobRoot {
  readonly host?: HostName;
  readonly yieldToForeground?: boolean;
  readonly stop?: () => QueryStop;
  readonly meter: QueryMeter;
}

export const makeQueryJobRunner = ({
  meter,
  host = "plugin",
  yieldToForeground,
  stop,
}: QueryJobRoot): QueryJobRunner => ({
  run: (
    job,
    { client, libraryRevision, state, recentRows, budgetBytes, search },
  ) =>
    Effect.gen(function* () {
      return yield* runQueryJob(job, {
        yieldToForeground,
        stop: stop ?? oneDeadlineForJob(),
        budgetBytes,
        client,
        libraryRevision,
        state,
        search,
        ...(recentRows && { recentRows }),
        attachmentFiles: yield* makeAttachmentFileResolver(job.attachmentPaths),
      });
    }),
  answer: (
    job,
    {
      client,
      identity,
      libraryRevision,
      state,
      recentRows,
      budgetBytes,
      search,
    },
  ) =>
    Stream.unwrap(
      Effect.map(
        makeAttachmentFileResolver(job.attachmentPaths),
        (attachmentFiles) =>
          answerParts(job, {
            host,
            yieldToForeground,
            stop: stop ?? oneDeadlineForJob(),
            budgetBytes,
            client,
            libraryRevision,
            state,
            search,
            ...(recentRows && { recentRows }),
            attachmentFiles,
            meter,
            identity: Effect.map(identity, (source) => ({
              vault: job.vault,
              source,
            })),
          }),
      ),
    ),
  cancelled: cancelledItemQuery,
});

const encoder = new TextEncoder();
