import type { Redacted } from "effect";
import { Clock, Duration, Effect, Equal, Queue, Stream } from "effect";
import type { Socket } from "effect/socket";

import type { RetryDelay } from "@zotlit/shared/retry-delay";
import { retryDelayMs, sleepForRetry } from "@zotlit/shared/retry-delay";
import { makeWake } from "@zotlit/shared/wait";
import type {
  InvalidStreamEvent,
  StreamCloseReason,
  StreamConnection,
  StreamEvent,
} from "@zotlit/zotero-api";
import {
  connectStream,
  STREAM_RETRY_MS,
  StreamClosed,
  topicLibrary,
} from "@zotlit/zotero-api";
import type { WebSyncStatus } from "@zotlit/zotero-reads/contract/web-worker-rpc.ts";

import type { StreamSignal } from "./schedule.ts";

export const FIRST_RETRY = STREAM_RETRY_MS.minimum;
export const LONGEST_RETRY = Duration.millis(STREAM_RETRY_MS.maximum);
export const RATE_LIMIT_WAIT = Duration.minutes(1);

export type LibraryVersion = Pick<
  WebSyncStatus["libraries"][number],
  "library" | "committedVersion"
>;

export interface LibraryStreamPorts {
  readonly key: Stream.Stream<Redacted.Redacted<string> | null>;
  readonly active: Stream.Stream<boolean>;
  readonly synced: Stream.Stream<number>;
  readonly networkReturns: Stream.Stream<unknown>;
  readonly committed: Effect.Effect<readonly LibraryVersion[]>;
}

const sameKey = (
  a: Redacted.Redacted<string> | null,
  b: Redacted.Redacted<string> | null,
) => (a === null || b === null ? a === b : Equal.equals(a, b));

const changesNothing = (
  event: StreamEvent,
  committed: readonly LibraryVersion[],
): boolean => {
  if (event.event !== "topicUpdated") return false;
  const library = topicLibrary(event.topic);
  if (!library) return true;
  return committed.some(
    (entry) =>
      entry.library.type === library.type &&
      entry.library.id === library.id &&
      entry.committedVersion === event.version,
  );
};

const delayAfter = (
  reason: StreamCloseReason,
  retryMs: RetryDelay,
  failures: number,
) => {
  const backoff = Math.min(
    retryMs * 2 ** (failures - 1),
    Duration.toMillis(LONGEST_RETRY),
  );
  return retryDelayMs(
    reason === "rateLimited"
      ? Math.max(backoff, Duration.toMillis(RATE_LIMIT_WAIT))
      : backoff,
  );
};

const session = (key: Redacted.Redacted<string>, ports: LibraryStreamPorts) =>
  Stream.callback<StreamSignal, never, Socket.WebSocketConstructor>((queue) =>
    Effect.gen(function* () {
      const emit = (signal: StreamSignal) =>
        Effect.asVoid(Queue.offer(queue, signal));
      let retryMs = FIRST_RETRY;
      let failures = 0;
      let subscribed = false;
      let subscribedAt = 0;
      const handle = (event: StreamEvent, send: StreamConnection["send"]) =>
        Effect.gen(function* () {
          switch (event.event) {
            case "connected":
              retryMs = event.retryMs;
              return yield* send({
                action: "createSubscriptions",
                subscriptions: [{ apiKey: key }],
              });
            case "subscriptionsCreated":
              if (event.subscriptions.length === 0) return;
              subscribed = true;
              subscribedAt = yield* Clock.currentTimeMillis;
              yield* emit("subscribed");
              yield* Effect.logInfo(
                "The Zotero stream reports the changes of the libraries",
              );
              if (failures > 0) yield* emit("changed");
              return;
            default: {
              const committed = yield* ports.committed;
              if (changesNothing(event, committed)) return;
              yield* Effect.logDebug("The Zotero stream reports a change").pipe(
                Effect.annotateLogs({ event: event.event }),
              );
              return yield* emit("changed");
            }
          }
        });
      const connection: Effect.Effect<
        StreamClosed | InvalidStreamEvent,
        never,
        Socket.WebSocketConstructor
      > = Effect.gen(function* () {
        const { events, send } = yield* connectStream;
        yield* Stream.runForEach(events, (event) => handle(event, send));
        return yield* StreamClosed.make({ reason: "dropped" });
      }).pipe(Effect.scoped, Effect.flip);
      const waitFor = <A>(stream: Stream.Stream<A>, holds: (a: A) => boolean) =>
        Effect.asVoid(Stream.runHead(Stream.filter(stream, (a) => holds(a))));

      const untilNetworkReturns = makeWake(ports.networkReturns);

      yield* emit("unsubscribed");
      for (;;) {
        const error = yield* connection;
        const reason = error._tag === "StreamClosed" ? error.reason : "dropped";
        const closedAt = yield* Clock.currentTimeMillis;
        if (subscribed) {
          yield* emit("unsubscribed");
          if (closedAt - subscribedAt >= Duration.toMillis(LONGEST_RETRY))
            failures = 0;
        }
        subscribed = false;
        failures++;
        yield* Effect.logInfo("The Zotero stream closed").pipe(
          Effect.annotateLogs({
            reason,
            ...(error._tag === "StreamClosed" &&
              error.code !== undefined && { code: error.code }),
            failures,
          }),
        );
        if (reason === "invalidKey") {
          const seen = yield* Stream.runHead(ports.synced);
          yield* emit("changed");
          yield* waitFor(
            ports.synced,
            (count) => seen._tag === "None" || count > seen.value,
          );
        }
        const wait = sleepForRetry(delayAfter(reason, retryMs, failures));
        yield* reason === "dropped"
          ? Effect.all([sleepForRetry(retryMs), untilNetworkReturns(wait)], {
              concurrency: "unbounded",
            })
          : wait;
        yield* waitFor(ports.active, (on) => on);
      }
    }),
  );

export const libraryStream = (
  ports: LibraryStreamPorts,
): Stream.Stream<StreamSignal, never, Socket.WebSocketConstructor> =>
  ports.key.pipe(
    Stream.changesWith(sameKey),
    Stream.switchMap((key) =>
      key === null ? Stream.make("unsubscribed" as const) : session(key, ports),
    ),
  );
