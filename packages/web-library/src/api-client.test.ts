import { expect, it } from "@effect/vitest";
import { Clock, Effect, Option, PubSub, Queue, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";

import type { WebApiFetch } from "./__fixtures__/fake-zotero-api.ts";
import { layerWebApiFetch } from "./__fixtures__/fake-zotero-api.ts";
import type { WebApiClientOptions } from "./api-client.ts";
import { makeWebApiClient } from "./api-client.ts";

const networkLost = () => {
  throw new TypeError("fetch failed");
};

const startReads = Effect.fnUntraced(function* (
  count: number,
  answer: () => Response,
  options: Pick<WebApiClientOptions, "networkReturns"> = {},
) {
  const clock = yield* Clock.Clock;
  const sent = yield* Queue.unbounded<number>();
  const fetch: WebApiFetch = async () => {
    Queue.offerUnsafe(sent, clock.currentTimeMillisUnsafe() / 1000);
    return answer();
  };
  const client = yield* makeWebApiClient({
    apiKey: Redacted.make("made-up-key"),
    ...options,
  }).pipe(Effect.provide(layerWebApiFetch(fetch)));
  const read = client.read({
    path: "/keys/current",
    send: (api) => api.currentKey({ responseMode: "response-only" }),
    decode: () => Effect.void,
  });
  for (let index = 0; index < count; index++)
    yield* Effect.forkScoped(read, { startImmediately: true });
  return {
    sendsNextAt: (second: number) =>
      Queue.take(sent).pipe(
        Effect.timeoutOption("1 second"),
        TestClock.withLive,
        Effect.map((next) => expect(Option.getOrNull(next)).toBe(second)),
      ),
    waiting: TestClock.testClockWith((test) =>
      Effect.gen(function* () {
        while (test.stateUnsafe().sleeps.length < count) yield* Effect.yieldNow;
      }),
    ),
  };
});

it.effect(
  "sends each request that waits after a network error again as soon as the network returns",
  () =>
    Effect.gen(function* () {
      const online = yield* PubSub.unbounded<void>();
      const reads = yield* startReads(2, networkLost, {
        networkReturns: Stream.fromPubSub(online),
      });
      yield* reads.sendsNextAt(0);
      yield* reads.sendsNextAt(0);
      yield* reads.waiting;
      yield* TestClock.adjust("3 seconds");
      yield* PubSub.publish(online, undefined);
      yield* reads.sendsNextAt(3);
      yield* reads.sendsNextAt(3);
    }).pipe(Effect.scoped),
);

it.effect(
  "waits 30 and then 60 seconds after a failed request when nothing tells of the network",
  () =>
    Effect.gen(function* () {
      const reads = yield* startReads(1, networkLost);
      yield* reads.sendsNextAt(0);
      for (const [wait, at] of [
        [30, 30],
        [60, 90],
      ] as const) {
        yield* reads.waiting;
        yield* TestClock.adjust(`${wait - 1} seconds`);
        yield* TestClock.adjust("1 second");
        yield* reads.sendsNextAt(at);
      }
    }).pipe(Effect.scoped),
);

it.effect.each([
  { status: 429, header: "Retry-After" },
  { status: 500, header: "Backoff" },
])(
  "keeps the $header that zotero.org asks for with a $status when the network returns",
  ({ status, header }) =>
    Effect.gen(function* () {
      const online = yield* PubSub.unbounded<void>();
      const reads = yield* startReads(
        1,
        () => new Response("", { status, headers: { [header]: "40" } }),
        { networkReturns: Stream.fromPubSub(online) },
      );
      yield* reads.sendsNextAt(0);
      yield* reads.waiting;
      yield* TestClock.adjust("3 seconds");
      yield* PubSub.publish(online, undefined);
      yield* TestClock.adjust("36 seconds");
      yield* TestClock.adjust("1 second");
      yield* reads.sendsNextAt(40);
    }).pipe(Effect.scoped),
);
