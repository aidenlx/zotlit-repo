import type { Scope } from "effect";
import { Deferred, Effect, Schema, Stream } from "effect";
import type { RpcMessage } from "effect/rpc";
import type { Worker as EffectWorker } from "effect/workers";

import type {
  CitationParseClient,
  ParseError,
  ParseRequest,
  ParseReply,
} from "./client.ts";
import {
  decodeElements,
  decodeWritten,
  decodeParseReply,
  ParseFailed,
  ParseSuperseded,
  ParseWorkerDied,
} from "./client.ts";
import { decodeDocumentChunks } from "./document-reply.ts";
import {
  isMeasuringScans,
  measuredScan,
  scanMeasurementClock,
} from "./scan-timings.ts";
import { RecordsReply, RestoreReply } from "./store-replies.ts";
import { makeParseWorkerClient } from "./worker-client.ts";

class EarlyMessageWorker extends EventTarget {
  declare onerror: Worker["onerror"];
  declare onmessage: Worker["onmessage"];
  declare onmessageerror: Worker["onmessageerror"];
  readonly #worker: Worker;
  readonly #earlyMessages: unknown[] = [];
  readonly #measurements = __DEV__
    ? new Map<string | number, NonNullable<ReturnType<typeof measuredScan>>>()
    : undefined;
  #listening = false;

  constructor(worker: Worker) {
    super();
    this.#worker = worker;
    worker.addEventListener("message", (event) => {
      if (!this.#listening) {
        this.#earlyMessages.push(event.data);
        return;
      }
      const measurements = __DEV__ ? this.#measurements : undefined;
      const now =
        (measurements?.size ?? 0) > 0 ? scanMeasurementClock() : undefined;
      const receivedAt = now?.();
      const data = event.data as EffectWorker.PlatformMessage;
      const forwarded = new MessageEvent("message", { data });
      if (measurements && receivedAt !== undefined && data[0] === 1) {
        const reply = data[1] as RpcMessage.FromServerEncoded;
        if (reply._tag === "Exit") {
          const scan = measurements.get(reply.requestId);
          if (scan) {
            measurements.delete(reply.requestId);
            scan.replyAt = receivedAt;
            scan.timings.receiveMs = scan.now() - receivedAt;
          }
        }
      }
      this.dispatchEvent(forwarded);
    });
    worker.addEventListener("error", (event) => {
      const error: unknown = event.error;
      this.dispatchEvent(
        new ErrorEvent("error", {
          message: event.message,
          error,
        }),
      );
    });
  }

  override addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ): void {
    super.addEventListener(type, listener, options);
    if (type !== "message" || this.#listening) return;
    this.#listening = true;
    for (const data of this.#earlyMessages.splice(0))
      this.dispatchEvent(new MessageEvent("message", { data }));
  }

  postMessage(message: unknown, options?: StructuredSerializeOptions): void {
    if (__DEV__ && this.#measurements && isMeasuringScans()) {
      const [, request] = message as readonly [
        number,
        RpcMessage.FromClientEncoded?,
      ];
      if (request?._tag === "Interrupt") {
        this.#measurements.delete(request.requestId);
      } else if (request?._tag === "Request") {
        const scan = measuredScan(request.payload as ParseRequest);
        if (scan) {
          this.#measurements.set(request.id, scan);
          const start = scan.now();
          this.#worker.postMessage(message, options);
          const end = scan.now();
          scan.timings.postMs = end - start;
          scan.timings.requestMs = end - scan.requestAt;
          return;
        }
      }
    }
    this.#worker.postMessage(message, options);
  }

  terminate(): void {
    this.#worker.terminate();
  }
}

export interface ParseConnection extends Omit<CitationParseClient, "states"> {
  readonly died: Effect.Effect<ParseWorkerDied>;
}

export const connectParseWorker = Effect.fnUntraced(function* (
  source: BlobPart,
): Effect.fn.Return<ParseConnection, ParseWorkerDied, Scope.Scope> {
  const url = yield* Effect.acquireRelease(
    Effect.sync(() =>
      URL.createObjectURL(new Blob([source], { type: "text/javascript" })),
    ),
    (url) => Effect.sync(() => URL.revokeObjectURL(url)),
  );
  const death = yield* Deferred.make<ParseWorkerDied>();
  const worker = yield* Effect.acquireRelease(
    Effect.try({
      try: () => new Worker(url, { name: "zotlit-citation-parse" }),
      catch: (error) => ParseWorkerDied.make({ message: String(error) }),
    }),
    (worker) => Effect.sync(() => worker.terminate()),
  );
  const stop = (error: ParseWorkerDied): void => {
    Deferred.doneUnsafe(death, Effect.succeed(error));
  };
  yield* Effect.addFinalizer(() =>
    Effect.sync(() =>
      stop(ParseWorkerDied.make({ message: "Parse worker disposed" })),
    ),
  );
  worker.addEventListener("error", (event) =>
    stop(ParseWorkerDied.make({ message: event.message })),
  );
  worker.addEventListener("messageerror", () =>
    stop(ParseWorkerDied.make({ message: "Parse worker message failed" })),
  );
  const workerPort = new EarlyMessageWorker(worker);
  const client = yield* makeParseWorkerClient(
    () => workerPort as Worker,
    __DEV__
      ? () => {
          const now = scanMeasurementClock();
          if (!now) return undefined;
          const start = now();
          return (payload) => {
            if (payload === undefined) return;
            const scan = measuredScan(payload as ParseRequest);
            if (scan) scan.timings.encodeMs = now() - start;
          };
        }
      : undefined,
  ).pipe(
    Effect.mapError((error) =>
      ParseWorkerDied.make({ message: String(error) }),
    ),
  );
  const guard = <A>(
    effect: Effect.Effect<A, ParseFailed | ParseSuperseded>,
  ): Effect.Effect<A, ParseError> =>
    Effect.raceFirst(
      Deferred.await(death).pipe(Effect.flatMap((error) => Effect.fail(error))),
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.flatMap(Deferred.isDone(death), (stopped) =>
            stopped
              ? Effect.flatMap(
                  Deferred.await(death),
                  (error): Effect.Effect<never, ParseError> =>
                    Effect.fail(error),
                )
              : Effect.failCause(cause),
          ),
        ),
      ),
    );
  const failed = (error: unknown) =>
    ParseFailed.make({ message: String(error) });
  const decodeRestore = Schema.decodeEffect(RestoreReply);
  const decodeRecords = Schema.decodeEffect(RecordsReply);
  return {
    died: Deferred.await(death),
    parseElements: (texts) =>
      guard(
        client.ParseElements({ texts }).pipe(
          Effect.mapError((error) => failed(error)),
          Effect.flatMap((json) =>
            Effect.try({ try: () => decodeElements(json), catch: failed }),
          ),
        ),
      ),
    parseWritten: (texts) =>
      guard(
        client.ParseWritten({ texts }).pipe(
          Effect.mapError((error) => failed(error)),
          Effect.flatMap((json) =>
            Effect.try({ try: () => decodeWritten(json), catch: failed }),
          ),
        ),
      ),
    parse: (request, isCurrent) =>
      guard(
        client.Parse(request).pipe(
          Effect.mapError((error) => failed(error)),
          Effect.flatMap(
            (json): Effect.Effect<ParseReply, ParseFailed | ParseSuperseded> =>
              isCurrent && !isCurrent()
                ? Effect.fail(
                    ParseSuperseded.make({
                      path: request.path,
                      generation: request.generation,
                    }),
                  )
                : Effect.try({
                    try: () => decodeParseReply(json),
                    catch: (error) => failed(error),
                  }),
          ),
        ),
      ),
    index: (appId, request) =>
      guard(
        client
          .Index({ appId, ...request })
          .pipe(Effect.mapError((error) => failed(error))),
      ),
    restore: (appId) =>
      guard(
        client.Restore({ appId }).pipe(
          Effect.mapError((error) => failed(error)),
          Effect.flatMap((json) =>
            decodeRestore(json).pipe(Effect.mapError((error) => failed(error))),
          ),
        ),
      ),
    records: (appId, paths) =>
      guard(
        client.Records({ appId, paths }).pipe(
          Effect.mapError((error) => failed(error)),
          Effect.flatMap((json) =>
            decodeRecords(json).pipe(Effect.mapError((error) => failed(error))),
          ),
        ),
      ),
    document: (appId, path) =>
      guard(
        decodeDocumentChunks(
          client
            .Document({ appId, path })
            .pipe(Stream.mapError((error) => failed(error))),
        ),
      ),
    move: (appId, oldPath, path) =>
      guard(
        client
          .Move({ appId, oldPath, path })
          .pipe(Effect.mapError((error) => failed(error))),
      ),
    drop: (appId, path) =>
      guard(
        client
          .Drop({ appId, path })
          .pipe(Effect.mapError((error) => failed(error))),
      ),
    clear: (appId) =>
      guard(
        client.Clear({ appId }).pipe(Effect.mapError((error) => failed(error))),
      ),
  };
});
