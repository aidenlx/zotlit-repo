import type { GeneratedEntry } from "#decode.ts";
import type { OutlineModelFiles } from "#model.ts";
import type {
  OutlineMessage,
  OutlineReply,
  OutlineRequest,
} from "#worker/protocol.ts";
import type { Scope } from "effect";
import { Effect, RcRef, Schema, Semaphore } from "effect";

import { failureFacts } from "@zotlit/shared/log-text";

const IDLE_TIME = "1 minute";

export class OutlineFailed extends Schema.TaggedError<
  OutlineFailed,
  { readonly brand: unique symbol }
>()("OutlineFailed", { message: Schema.String }) {}

type OutlineWorker = Pick<Worker, "postMessage" | "onerror" | "terminate">;

export interface OutlinerOptions<E> {
  /** The bundle of `worker/root.ts`. */
  readonly workerSource: Effect.Effect<Blob>;
  readonly modelFiles: Effect.Effect<OutlineModelFiles, E>;
  readonly spawn?: (url: string) => OutlineWorker;
}

export interface Outliner<E> {
  /** Gives the outline kept for `key`, or generates it from `parts`: the parts of the page-structure record, each compressed with raw deflate. */
  readonly generate: <E2>(
    key: string,
    parts: Effect.Effect<readonly Uint8Array<ArrayBuffer>[], E2>,
  ) => Effect.Effect<readonly GeneratedEntry[], E | E2 | OutlineFailed>;
}

const buffersOf = (request: OutlineRequest): ArrayBuffer[] =>
  request.kind === "outline" ? request.parts.map(({ buffer }) => buffer) : [];

const ask = (worker: OutlineWorker, request: OutlineRequest) =>
  Effect.callback<Extract<OutlineReply, { ok: true }>, OutlineFailed>(
    (resume) => {
      const { port1, port2 } = new MessageChannel();
      const fail = (message: string) =>
        resume(Effect.fail(OutlineFailed.make({ message })));
      port1.onmessage = ({ data }: MessageEvent<OutlineReply>) => {
        port1.close();
        if (data.ok) resume(Effect.succeed(data));
        else fail(data.message);
      };
      worker.onerror = ({ message }) => fail(message);
      const message: OutlineMessage = { request, reply: port2 };
      worker.postMessage(message, [port2, ...buffersOf(request)]);
      return Effect.sync(() => port1.close());
    },
  );

const startWorker = Effect.fnUntraced(function* <E>({
  workerSource,
  modelFiles,
  spawn = (url) => new Worker(url, { name: "zotlit-pdf-outline" }),
}: OutlinerOptions<E>): Effect.fn.Return<
  OutlineWorker,
  E | OutlineFailed,
  Scope.Scope
> {
  const files = yield* modelFiles;
  const source = yield* workerSource;
  const url = yield* Effect.acquireRelease(
    Effect.sync(() => URL.createObjectURL(source)),
    (made) => Effect.sync(() => URL.revokeObjectURL(made)),
  );
  const worker = yield* Effect.acquireRelease(
    Effect.sync(() => spawn(url)),
    (started) => Effect.sync(() => started.terminate()),
  );
  yield* ask(worker, { kind: "load", files });
  return worker;
});

export const makeOutliner = Effect.fnUntraced(function* <E>(
  options: OutlinerOptions<E>,
): Effect.fn.Return<Outliner<E>, never, Scope.Scope> {
  const workers = yield* RcRef.make({
    acquire: startWorker(options),
    idleTimeToLive: IDLE_TIME,
  });
  const turn = yield* Semaphore.make(1);
  const outlines = new Map<string, readonly GeneratedEntry[]>();
  return {
    generate: (key, readParts) =>
      Effect.gen(function* () {
        const known = outlines.get(key);
        if (known !== undefined) return known;
        const worker = yield* RcRef.get(workers);
        const parts = yield* readParts;
        const { entries, backend } = yield* ask(worker, {
          kind: "outline",
          parts,
        });
        yield* Effect.logDebug("Generated the outline of a PDF").pipe(
          Effect.annotateLogs({
            backend: backend.kind,
            ...("gpuFailure" in backend && {
              gpuFailure: failureFacts(backend.gpuFailure),
            }),
          }),
        );
        outlines.set(key, entries);
        return entries;
      }).pipe(
        // Only the end of a worker stops its calculation.
        Effect.onError(() => RcRef.invalidate(workers)),
        Effect.scoped,
        turn.withPermits(1),
      ),
  };
});
