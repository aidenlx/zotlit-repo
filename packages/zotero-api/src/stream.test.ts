import { describe, expect, expectTypeOf, it } from "@effect/vitest";
import { Effect, Redacted, Schema, Stream } from "effect";
import { readFileSync } from "node:fs";

import type { RetryDelay } from "@zotlit/shared/retry-delay";

import { memorySocket } from "./__fixtures__.ts";
import type { StreamConnection } from "./index.ts";
import { STREAM_ORIGIN, StreamEvent, topicLibrary } from "./index.ts";

const KEY = "made-up-stream-key-Rk4pL2";

const fixture = (name: string) =>
  readFileSync(
    new URL(`../fixtures/stream/${name}.json`, import.meta.url),
    "utf8",
  );

const serverFrame = (event: string, data: Record<string, unknown>) =>
  JSON.stringify({ event, ...data });

const collect = (events: StreamConnection["events"], count: number) =>
  Stream.runCollect(Stream.take(events, count));

const decode = Schema.decodeUnknownSync(StreamEvent);

it("exposes only the checked delay on a decoded connected event", () => {
  expectTypeOf<Extract<StreamEvent, { event: "connected" }>>().toEqualTypeOf<{
    readonly event: "connected";
    readonly retryMs: RetryDelay;
  }>();
});

it.each(
  [Number.MIN_SAFE_INTEGER, 0, 10_000, 30_000, 600_000, Number.MAX_SAFE_INTEGER]
    .flatMap((edge) => [edge - 1, edge, edge + 1])
    .filter(Number.isSafeInteger),
)("bounds the retry of a connected frame with %i ms", (retry) => {
  const event = decode({ event: "connected", retry });
  expect(event).toEqual({
    event: "connected",
    retryMs: retry < 10_000 ? 10_000 : retry > 600_000 ? 600_000 : retry,
  });
  expect(Schema.is(StreamEvent)({ event: "connected", retryMs: retry })).toBe(
    retry >= 10_000 && retry <= 600_000,
  );
});

it.each([null, "10000", 10_000.5, Number.MAX_SAFE_INTEGER + 1])(
  "rejects a retry that is not a safe integer (%s)",
  (retry) => {
    expect(() => decode({ event: "connected", retry })).toThrow();
  },
);

describe("connectStream", () => {
  it.effect(
    "opens one WebSocket to the stream origin with no key in its address",
    () => {
      const server = memorySocket();
      return server
        .connect(() => Effect.void)
        .pipe(Effect.map(() => expect(server.urls).toEqual([STREAM_ORIGIN])));
    },
  );

  it.effect(
    "gives the events of the captured frames, typed and in order",
    () => {
      const server = memorySocket();
      return server.connect(({ events }) =>
        Effect.gen(function* () {
          server.receive(fixture("connected"), fixture("subscriptionsCreated"));
          const [connected, created] = yield* collect(events, 2);
          expect(connected).toEqual({ event: "connected", retryMs: 10_000 });
          expect(created?.event).toBe("subscriptionsCreated");
          if (created?.event !== "subscriptionsCreated") return;
          expect(created.errors).toEqual([]);
          expect(created.subscriptions.map((sub) => sub.topics)).toEqual([
            [
              "/users/1234567",
              "/users/1234567/publications",
              "/groups/7654321",
            ],
          ]);
          expect(
            created.subscriptions.map(
              (sub) => sub.apiKey && Redacted.value(sub.apiKey),
            ),
          ).toEqual([KEY]);
        }),
      );
    },
  );

  it.effect(
    "gives topicUpdated, topicAdded and topicRemoved from frames built as the server builds them",
    () => {
      const server = memorySocket();
      return server.connect(({ events }) =>
        Effect.gen(function* () {
          server.receive(
            serverFrame("topicUpdated", {
              topic: "/users/1234567",
              version: 4567,
            }),
            serverFrame("topicAdded", {
              apiKey: KEY,
              topic: "/groups/7654321",
            }),
            serverFrame("topicRemoved", {
              apiKey: KEY,
              topic: "/groups/7654321",
            }),
            serverFrame("topicUpdated", { topic: "styles", delay: 61000 }),
          );
          const received = yield* collect(events, 4);
          expect(
            received.map((event) => [
              event.event,
              "topic" in event && event.topic,
            ]),
          ).toEqual([
            ["topicUpdated", "/users/1234567"],
            ["topicAdded", "/groups/7654321"],
            ["topicRemoved", "/groups/7654321"],
            ["topicUpdated", "styles"],
          ]);
          expect(received[0]).toMatchObject({ version: 4567 });
          const added = received[1];
          expect(
            added?.event === "topicAdded" &&
              added.apiKey &&
              Redacted.value(added.apiKey),
          ).toBe(KEY);
          const removed = received[2];
          expect(
            removed?.event === "topicRemoved" &&
              removed.apiKey &&
              Redacted.value(removed.apiKey),
          ).toBe(KEY);
        }),
      );
    },
  );

  it.effect("skips an event it does not know and keeps the connection", () => {
    const server = memorySocket();
    return server.connect(({ events }) =>
      Effect.gen(function* () {
        server.receive(
          serverFrame("loginComplete", {
            topic: "login-session:abc",
            userID: 1,
          }),
          serverFrame("topicUpdated", {
            topic: "/groups/7654321",
            version: 9,
            unnamed: true,
          }),
        );
        const received = yield* collect(events, 1);
        expect(received).toEqual([
          { event: "topicUpdated", topic: "/groups/7654321", version: 9 },
        ]);
      }),
    );
  });

  it.effect(
    "fails with InvalidStreamEvent when a known event has a field of the wrong type",
    () => {
      const server = memorySocket();
      return server.connect(({ events }) =>
        Effect.gen(function* () {
          server.receive(serverFrame("topicUpdated", { topic: 5 }));
          const error = yield* Effect.flip(Stream.runDrain(events));
          expect(error).toMatchObject({
            _tag: "InvalidStreamEvent",
            event: "topicUpdated",
          });
        }),
      );
    },
  );

  it.effect("sends the JSON frame of createSubscriptions", () => {
    const server = memorySocket();
    return server.connect(({ send }) =>
      Effect.gen(function* () {
        yield* send({
          action: "createSubscriptions",
          subscriptions: [{ apiKey: Redacted.make(KEY) }],
        });
        expect(
          server.sent.map((frame): unknown => JSON.parse(String(frame))),
        ).toEqual([
          { action: "createSubscriptions", subscriptions: [{ apiKey: KEY }] },
        ]);
      }),
    );
  });

  it.effect.each([
    [4403, "invalidKey"],
    [4429, "rateLimited"],
    [4409, "refused"],
    [4400, "refused"],
    [4500, "dropped"],
    [1000, "dropped"],
    [1006, "dropped"],
  ] as const)(
    "ends the events with StreamClosed when the server closes with %i: %s",
    ([code, reason]) => {
      const server = memorySocket();
      return server.connect(({ events }) =>
        Effect.gen(function* () {
          server.receive(fixture("connected"));
          server.close(code);
          const received: StreamEvent[] = [];
          const error = yield* Effect.flip(
            Stream.runForEach(events, (event) =>
              Effect.sync(() => received.push(event)),
            ),
          );
          expect(received.map((event) => event.event)).toEqual(["connected"]);
          expect(error).toMatchObject({ _tag: "StreamClosed", reason, code });
        }),
      );
    },
  );

  it.effect(
    "ends the events with StreamClosed dropped and no code when the transport fails with no close",
    () => {
      const server = memorySocket();
      return server.connect(({ events }) =>
        Effect.gen(function* () {
          server.fail();
          const error = yield* Effect.flip(Stream.runDrain(events));
          expect(error).toMatchObject({
            _tag: "StreamClosed",
            reason: "dropped",
            code: undefined,
          });
        }),
      );
    },
  );
});

describe("topicLibrary", () => {
  it.each([
    ["/users/1234567", { type: "user", id: 1234567 }],
    ["/users/1234567/publications", { type: "user", id: 1234567 }],
    ["/groups/7654321", { type: "group", id: 7654321 }],
    ["styles", undefined],
    ["translators", undefined],
    ["plugin-blocklist", undefined],
    ["login-session:abc", undefined],
    ["/groups/7654321/publications", undefined],
    ["/users/abc", undefined],
    ["/users/99999999999999999999", undefined],
  ] as const)("%s gives %o", (topic, library) => {
    expect(topicLibrary(topic)).toEqual(library);
  });
});
