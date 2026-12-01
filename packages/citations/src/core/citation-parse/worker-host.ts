import type { Scope } from "effect";
import { Deferred, Effect } from "effect";
import type { RpcMessage } from "effect/rpc";
import type { Worker as EffectWorker } from "effect/workers";

import type { ParseRequest, ParseReply } from "./client.ts";
import { decodeParseReply, ParseFailed, ParseWorkerDied } from "./client.ts";
import {
  isMeasuringScans,
  measuredScan,
  scanMeasurementClock,
} from "./scan-timings.ts";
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

export interface ParseConnection {
  readonly died: Effect.Effect<ParseWorkerDied>;
  readonly parse: (
    request: ParseRequest,
  ) => Effect.Effect<ParseReply, ParseWorkerDied | ParseFailed>;
}

export const connectParseWorker = Effect.fnUntraced(function* (
  source: string,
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
  return {
    died: Deferred.await(death),
    parse: (request) =>
      Effect.raceFirst(
        Deferred.await(death).pipe(
          Effect.flatMap((error) => Effect.fail(error)),
        ),
        client.Parse(request).pipe(
          Effect.mapError((error) =>
            ParseFailed.make({ message: String(error) }),
          ),
          Effect.flatMap((json) =>
            Effect.try({
              try: () => {
                const scan = __DEV__ ? measuredScan(request) : undefined;
                const start = scan?.now() ?? 0;
                const reply = decodeParseReply(json);
                if (scan) scan.timings.decodeMs = scan.now() - start;
                return reply;
              },
              catch: (error) => ParseFailed.make({ message: String(error) }),
            }),
          ),
          Effect.catchCause((cause) =>
            Effect.flatMap(Deferred.isDone(death), (stopped) =>
              stopped
                ? Effect.flatMap(
                    Deferred.await(death),
                    (
                      error,
                    ): Effect.Effect<never, ParseWorkerDied | ParseFailed> =>
                      Effect.fail(error),
                  )
                : Effect.failCause(cause),
            ),
          ),
        ),
      ),
  };
});
