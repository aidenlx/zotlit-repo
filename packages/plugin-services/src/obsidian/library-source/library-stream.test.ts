import { describe, expect, it } from "@effect/vitest";
import {
  Effect,
  PubSub,
  Queue,
  Redacted,
  Stream,
  SubscriptionRef,
} from "effect";
import { Socket } from "effect/socket";
import { TestClock } from "effect/testing";
import { inspect } from "node:util";

import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { STREAM_ORIGIN, StreamCloseReasons } from "@zotlit/zotero-api";
import type { MemoryWebSocket } from "@zotlit/zotero-api/memory-socket";
import { memoryStreamServer } from "@zotlit/zotero-api/memory-socket";

import { sleepArmed } from "./__fixtures__/library-source.ts";
import type { LibraryVersion } from "./library-stream.ts";
import { libraryStream } from "./library-stream.ts";
import type { StreamSignal } from "./schedule.ts";

const KEY = "invented0stream0key00000";
const OTHER_KEY = "another0stream0key00000";

const frame = (event: string, data: Record<string, unknown> = {}) =>
  JSON.stringify({ event, ...data });

const setup = Effect.fn("setup")(function* (
  options: {
    readonly active?: boolean;
    readonly committed?: readonly LibraryVersion[];
  } = {},
) {
  const server = yield* memoryStreamServer;
  const key = yield* SubscriptionRef.make<Redacted.Redacted<string> | null>(
    Redacted.make(KEY),
  );
  const active = yield* SubscriptionRef.make(options.active ?? true);
  const synced = yield* SubscriptionRef.make(0);
  const online = yield* PubSub.unbounded<void>();
  const signals = yield* Queue.unbounded<StreamSignal>();
  yield* Stream.runForEach(
    libraryStream({
      key: SubscriptionRef.changes(key),
      active: SubscriptionRef.changes(active),
      synced: SubscriptionRef.changes(synced),
      networkReturns: Stream.fromPubSub(online),
      committed: Effect.succeed(options.committed ?? []),
    }),
    (signal) => Queue.offer(signals, signal),
  ).pipe(
    Effect.provideService(Socket.WebSocketConstructor, server.open),
    Effect.forkScoped({ startImmediately: true }),
  );
  const subscribe = (
    socket: MemoryWebSocket,
    { retry = 10_000, apiKey = KEY } = {},
  ) =>
    Effect.gen(function* () {
      socket.receive(frame("connected", { retry }));
      const command = yield* socket.nextSent;
      const sent: unknown = JSON.parse(command);
      socket.receive(
        frame("subscriptionsCreated", {
          subscriptions: [{ apiKey, topics: ["/users/42", "/groups/9"] }],
          errors: [],
        }),
      );
      return sent;
    });
  const settled = Effect.gen(function* () {
    for (let turn = 0; turn < 10; turn++) yield* Effect.yieldNow;
  });
  return {
    server,
    key,
    active,
    synced,
    networkReturns: PubSub.publish(online, undefined),
    subscribe,
    next: (signal: StreamSignal) =>
      Effect.map(Queue.take(signals), (taken) => expect(taken).toBe(signal)),
    quiet: Effect.andThen(
      settled,
      Effect.map(Queue.size(signals), (size) => expect(size).toBe(0)),
    ),
    opened: (count: number) =>
      Effect.map(settled, () => expect(server.sockets).toHaveLength(count)),
  };
});

const subscribed = Effect.fn("subscribed")(function* (
  stream: Effect.Success<ReturnType<typeof setup>>,
) {
  const socket = yield* stream.server.nextSocket;
  yield* stream.next("unsubscribed");
  yield* stream.subscribe(socket);
  yield* stream.next("subscribed");
  return socket;
});

describe("libraryStream", () => {
  it.effect(
    "opens one socket to the stream origin with no key in its address, and subscribes with the key after connected",
    () =>
      Effect.gen(function* () {
        const stream = yield* setup();
        const socket = yield* stream.server.nextSocket;
        expect(stream.server.urls).toEqual([STREAM_ORIGIN]);
        expect(stream.server.urls.join()).not.toContain(KEY);
        yield* stream.next("unsubscribed");
        yield* stream.quiet;
        expect(socket.sent).toEqual([]);
        const sent = yield* stream.subscribe(socket);
        expect(sent).toEqual({
          action: "createSubscriptions",
          subscriptions: [{ apiKey: KEY }],
        });
        yield* stream.next("subscribed");
        yield* stream.quiet;
        yield* stream.opened(1);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "skips a topicUpdated at the committed version of its library and the topics of styles and translators, and makes a sync due for each other change",
    () =>
      Effect.gen(function* () {
        const stream = yield* setup({
          committed: [
            { library: { type: "user", id: 42 }, committedVersion: 7 },
            { library: { type: "group", id: 9 }, committedVersion: 3 },
          ],
        });
        const socket = yield* subscribed(stream);
        socket.receive(
          frame("topicUpdated", { topic: "/users/42", version: 7 }),
          frame("topicUpdated", {
            topic: "/users/42/publications",
            version: 7,
          }),
          frame("topicUpdated", { topic: "/groups/9", version: 3 }),
          frame("topicUpdated", { topic: "styles", delay: 61_000 }),
          frame("topicUpdated", { topic: "translators", delay: 61_000 }),
        );
        yield* stream.quiet;
        for (const changed of [
          frame("topicUpdated", { topic: "/groups/9", version: 4 }),
          frame("topicUpdated", { topic: "/users/42", version: 8 }),
          frame("topicUpdated", { topic: "/users/42" }),
          frame("topicUpdated", { topic: "/groups/11", version: 1 }),
          frame("topicAdded", { apiKey: KEY, topic: "/groups/12" }),
          frame("topicRemoved", { apiKey: KEY, topic: "/groups/9" }),
        ]) {
          socket.receive(changed);
          yield* stream.next("changed");
          yield* stream.quiet;
        }
      }).pipe(Effect.scoped),
  );

  it.effect(
    "connects again after the retry of the last connected event, two times longer for each failure in a row, to at most 10 minutes, and makes a sync due at the next subscription",
    () =>
      Effect.gen(function* () {
        const stream = yield* setup();
        const first = yield* subscribed(stream);
        first.close(1006);
        yield* stream.next("unsubscribed");
        yield* stream.quiet;
        let socket = first;
        const delays = [10, 20, 40, 80, 160, 320, 600, 600];
        for (const [index, seconds] of delays.entries()) {
          if (index > 0) socket.close(1000);
          yield* sleepArmed(`${seconds} seconds`);
          yield* TestClock.adjust(`${seconds - 1} seconds`);
          yield* stream.opened(index + 1);
          yield* TestClock.adjust("1 second");
          socket = yield* stream.server.nextSocket;
        }
        yield* stream.subscribe(socket);
        yield* stream.next("subscribed");
        yield* stream.next("changed");
        yield* stream.quiet;
        yield* TestClock.adjust("10 minutes");
        socket.close(1000);
        yield* stream.next("unsubscribed");
        yield* sleepArmed("10 seconds");
        yield* TestClock.adjust("10 seconds");
        yield* stream.server.nextSocket;
      }).pipe(Effect.scoped),
  );

  it.effect("waits for the retry that the connected event names", () =>
    Effect.gen(function* () {
      const stream = yield* setup();
      const socket = yield* stream.server.nextSocket;
      yield* stream.next("unsubscribed");
      yield* stream.subscribe(socket, { retry: 30_000 });
      yield* stream.next("subscribed");
      socket.close(1006);
      yield* stream.next("unsubscribed");
      yield* sleepArmed("30 seconds");
      yield* TestClock.adjust("29 seconds");
      yield* stream.opened(1);
      yield* TestClock.adjust("1 second");
      yield* stream.server.nextSocket;
    }).pipe(Effect.scoped),
  );

  it.effect("connects again only while the user is active", () =>
    Effect.gen(function* () {
      const stream = yield* setup();
      const socket = yield* subscribed(stream);
      yield* SubscriptionRef.set(stream.active, false);
      socket.close(1006);
      yield* stream.next("unsubscribed");
      yield* TestClock.adjust("3 hours");
      yield* stream.opened(1);
      yield* SubscriptionRef.set(stream.active, true);
      yield* stream.server.nextSocket;
    }).pipe(Effect.scoped),
  );

  it.effect(
    "makes a sync due when the server refuses the key, and connects again only after a sync succeeded or the key changed",
    () =>
      Effect.gen(function* () {
        const stream = yield* setup();
        const first = yield* subscribed(stream);
        first.close(4403);
        yield* stream.next("unsubscribed");
        yield* stream.next("changed");
        yield* TestClock.adjust("3 hours");
        yield* stream.opened(1);
        yield* SubscriptionRef.update(stream.synced, (count) => count + 1);
        yield* sleepArmed("10 seconds");
        yield* TestClock.adjust("9 seconds");
        yield* stream.opened(1);
        yield* TestClock.adjust("1 second");
        const second = yield* stream.server.nextSocket;
        yield* stream.subscribe(second);
        yield* stream.next("subscribed");
        yield* stream.next("changed");
        second.close(4403);
        yield* stream.next("unsubscribed");
        yield* stream.next("changed");
        yield* TestClock.adjust("3 hours");
        yield* stream.opened(2);
        yield* SubscriptionRef.set(stream.key, Redacted.make(OTHER_KEY));
        const third = yield* stream.server.nextSocket;
        const sent = yield* stream.subscribe(third, { apiKey: OTHER_KEY });
        expect(sent).toEqual({
          action: "createSubscriptions",
          subscriptions: [{ apiKey: OTHER_KEY }],
        });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "waits at least 1 minute after a rate limit, and backs off after another refusal",
    () =>
      Effect.gen(function* () {
        const stream = yield* setup();
        const first = yield* subscribed(stream);
        first.close(4429);
        yield* stream.next("unsubscribed");
        yield* sleepArmed("1 minute");
        yield* TestClock.adjust("59 seconds");
        yield* stream.opened(1);
        yield* TestClock.adjust("1 second");
        const second = yield* stream.server.nextSocket;
        second.close(4400);
        yield* sleepArmed("20 seconds");
        yield* TestClock.adjust("19 seconds");
        yield* stream.opened(2);
        yield* TestClock.adjust("1 second");
        yield* stream.server.nextSocket;
      }).pipe(Effect.scoped),
  );

  it.effect(
    "connects again with a changed key, and closes the socket when no key is left",
    () =>
      Effect.gen(function* () {
        const stream = yield* setup();
        const first = yield* subscribed(stream);
        yield* SubscriptionRef.set(stream.key, Redacted.make(OTHER_KEY));
        const second = yield* stream.server.nextSocket;
        expect(first.closedByClient()).toBe(true);
        yield* stream.next("unsubscribed");
        const sent = yield* stream.subscribe(second, { apiKey: OTHER_KEY });
        expect(sent).toEqual({
          action: "createSubscriptions",
          subscriptions: [{ apiKey: OTHER_KEY }],
        });
        yield* stream.next("subscribed");
        yield* SubscriptionRef.set(stream.key, null);
        yield* stream.next("unsubscribed");
        expect(second.closedByClient()).toBe(true);
        yield* TestClock.adjust("3 hours");
        yield* stream.opened(2);
      }).pipe(Effect.scoped),
  );

  it.effect.each(
    Object.entries(StreamCloseReasons).map(([reason, { codes }]) => ({
      reason,
      code: codes[0],
    })),
  )(
    "connects at most 12 times in an hour when each subscription ends with $reason and the server asks for an immediate retry",
    ({ reason, code }) =>
      Effect.gen(function* () {
        const server = yield* memoryStreamServer;
        const key =
          yield* SubscriptionRef.make<Redacted.Redacted<string> | null>(
            Redacted.make(KEY),
          );
        const active = yield* SubscriptionRef.make(true);
        const synced = yield* SubscriptionRef.make(0);
        let connections = 0;
        let syncs = 0;
        yield* Effect.forever(
          Effect.gen(function* () {
            const socket = yield* server.nextSocket;
            connections++;
            if (connections > 50) return;
            socket.receive(frame("connected", { retry: 0 }));
            yield* socket.nextSent;
            socket.close(code);
          }),
        ).pipe(Effect.forkScoped({ startImmediately: true }));
        yield* Stream.runForEach(
          libraryStream({
            key: SubscriptionRef.changes(key),
            active: SubscriptionRef.changes(active),
            synced: SubscriptionRef.changes(synced),
            networkReturns: Stream.never,
            committed: Effect.succeed([]),
          }),
          (signal) =>
            signal === "changed"
              ? Effect.andThen(
                  Effect.sync(() => {
                    syncs++;
                  }),
                  SubscriptionRef.update(synced, (count) => count + 1),
                )
              : Effect.void,
        ).pipe(
          Effect.provideService(Socket.WebSocketConstructor, server.open),
          Effect.forkScoped({ startImmediately: true }),
        );
        for (let minute = 0; minute < 60; minute++)
          yield* TestClock.adjust("1 minute");
        expect(connections).toBeGreaterThan(1);
        expect(connections).toBeLessThanOrEqual(12);
        expect(syncs).toBe(reason === "invalidKey" ? connections : 0);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "connects again as soon as the network returns, but not before the retry of the server",
    () =>
      Effect.gen(function* () {
        const stream = yield* setup();
        let socket = yield* stream.server.nextSocket;
        for (const seconds of [10, 20, 40, 80]) {
          socket.close(1006);
          yield* sleepArmed(`${seconds} seconds`);
          yield* TestClock.adjust(`${seconds} seconds`);
          socket = yield* stream.server.nextSocket;
        }
        socket.close(1006);
        yield* sleepArmed("160 seconds");
        yield* TestClock.adjust("3 seconds");
        yield* stream.networkReturns;
        yield* stream.opened(5);
        yield* TestClock.adjust("7 seconds");
        yield* stream.opened(6);
        (yield* stream.server.nextSocket).close(1006);
        yield* sleepArmed("320 seconds");
        yield* TestClock.adjust("30 seconds");
        yield* stream.networkReturns;
        yield* stream.opened(7);
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    { reason: "rate limit", code: 4429, seconds: 60 },
    { reason: "refusal", code: 4400, seconds: 20 },
    { reason: "refused key", code: 4403, seconds: 20 },
  ])(
    "keeps the wait after a $reason when the network returns",
    ({ code, seconds }) =>
      Effect.gen(function* () {
        const stream = yield* setup();
        (yield* stream.server.nextSocket).close(1006);
        yield* sleepArmed("10 seconds");
        yield* TestClock.adjust("10 seconds");
        (yield* stream.server.nextSocket).close(code);
        yield* stream.opened(2);
        yield* SubscriptionRef.set(stream.synced, 1);
        yield* sleepArmed(`${seconds} seconds`);
        yield* TestClock.adjust(`${seconds - 1} seconds`);
        yield* stream.networkReturns;
        yield* stream.opened(2);
        yield* TestClock.adjust("1 second");
        yield* stream.opened(3);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "starts the backoff again at 10 seconds after a subscription that stayed up for 10 minutes",
    () =>
      Effect.gen(function* () {
        const stream = yield* setup();
        const first = yield* subscribed(stream);
        first.close(1006);
        yield* stream.next("unsubscribed");
        yield* sleepArmed("10 seconds");
        yield* TestClock.adjust("10 seconds");
        const second = yield* stream.server.nextSocket;
        yield* stream.subscribe(second);
        yield* stream.next("subscribed");
        yield* stream.next("changed");
        yield* TestClock.adjust("60 seconds");
        second.close(1006);
        yield* stream.next("unsubscribed");
        yield* sleepArmed("20 seconds");
        yield* TestClock.adjust("20 seconds");
        const third = yield* stream.server.nextSocket;
        yield* stream.subscribe(third);
        yield* stream.next("subscribed");
        yield* stream.next("changed");
        yield* TestClock.adjust("10 minutes");
        third.close(1006);
        yield* stream.next("unsubscribed");
        yield* sleepArmed("10 seconds");
        yield* TestClock.adjust("10 seconds");
        yield* stream.server.nextSocket;
      }).pipe(Effect.scoped),
  );

  it.effect(
    "keeps the backoff after a subscription of 60 seconds, also hours after the clock started",
    () =>
      Effect.gen(function* () {
        yield* TestClock.adjust("3 hours");
        const stream = yield* setup();
        const first = yield* subscribed(stream);
        first.close(1006);
        yield* stream.next("unsubscribed");
        yield* sleepArmed("10 seconds");
        yield* TestClock.adjust("10 seconds");
        const second = yield* stream.server.nextSocket;
        yield* stream.subscribe(second);
        yield* stream.next("subscribed");
        yield* stream.next("changed");
        yield* TestClock.adjust("60 seconds");
        second.close(1006);
        yield* stream.next("unsubscribed");
        yield* stream.quiet;
        yield* TestClock.adjust("19 seconds");
        yield* stream.opened(2);
        yield* TestClock.adjust("1 second");
        yield* stream.opened(3);
      }).pipe(Effect.scoped),
  );

  it.effect("writes no key and no frame in a log", () => {
    const logs = captureLogRecords();
    return Effect.gen(function* () {
      const stream = yield* setup();
      const socket = yield* subscribed(stream);
      socket.receive(frame("topicAdded", { apiKey: KEY, topic: "/groups/12" }));
      yield* stream.next("changed");
      socket.receive(frame("topicUpdated", { topic: 5 }));
      yield* stream.next("unsubscribed");
      yield* sleepArmed("10 seconds");
      yield* TestClock.adjust("10 seconds");
      const again = yield* stream.server.nextSocket;
      yield* stream.subscribe(again);
      yield* stream.next("subscribed");
      yield* stream.next("changed");
      again.close(4403);
      yield* stream.next("unsubscribed");
      expect(logs.records.length).toBeGreaterThan(0);
      const shown = inspect(logs.records, {
        depth: Infinity,
        showHidden: true,
      });
      expect(shown).not.toContain(KEY);
      expect(shown).not.toContain("/groups/12");
    }).pipe(Effect.scoped, Effect.ensuring(Effect.sync(logs.release)));
  });
});
