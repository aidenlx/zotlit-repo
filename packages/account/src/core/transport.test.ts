import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect, Fiber, Tracer } from "effect";
import { HttpClient } from "effect/http";
import { TestClock } from "effect/testing";

import { REQUEST_DEADLINE } from "@zotlit/device-grant/transport.ts";

import { fetchCloud, transportOver } from "#__fixtures__/fetch-cloud.ts";

const URL_OF_ME = "https://api.test/v1/account";

describe("the transport of the account", () => {
  it.effect(
    "refuses a redirect, sends no cookie and adds no tracing header; sends a request with a bearer token in the default cache mode, so the WebView reuses its preflight, and keeps every other request out of the HTTP cache",
    () =>
      Effect.gen(function* () {
        const cloud = fetchCloud();
        cloud.script.me = () => Response.json({});

        yield* HttpClient.get(URL_OF_ME, {
          headers: { authorization: "Bearer token" },
        }).pipe(
          Effect.provideService(Tracer.DisablePropagation, false),
          Effect.provide(cloud.layer),
        );
        yield* HttpClient.get(URL_OF_ME).pipe(Effect.provide(cloud.layer));

        assert.deepStrictEqual(
          cloud.requests.map(({ init, headers }) => ({
            redirect: init.redirect,
            credentials: init.credentials,
            cache: init.cache,
            headers,
          })),
          [
            {
              redirect: "error",
              credentials: "omit",
              cache: "default",
              headers: { authorization: "Bearer token" },
            },
            {
              redirect: "error",
              credentials: "omit",
              cache: "no-store",
              headers: {},
            },
          ],
        );
      }),
  );

  const stalled = (fetch: typeof globalThis.fetch) =>
    Effect.gen(function* () {
      const request = yield* Effect.forkChild(
        Effect.flip(HttpClient.get(URL_OF_ME)).pipe(
          Effect.provide(transportOver(fetch)),
        ),
      );
      yield* TestClock.adjust(REQUEST_DEADLINE);
      return yield* Fiber.join(request);
    });

  it.effect(
    "fails a request that gets no answer before the deadline, and aborts it",
    () =>
      Effect.gen(function* () {
        const signals: AbortSignal[] = [];

        const error = yield* stalled((_input, init) => {
          if (init?.signal) signals.push(init.signal);
          return new Promise<Response>(() => undefined);
        });

        assert.strictEqual(error.reason._tag, "TransportError");
        assert.deepStrictEqual(
          signals.map((signal) => signal.aborted),
          [true],
        );
      }),
  );

  it.effect(
    "Tokens-u5 and Tokens-neg-u5-noTimeout: ends a request with no answer after fifteen seconds",
    () =>
      Effect.gen(function* () {
        const request = yield* Effect.forkChild(
          Effect.flip(HttpClient.get(URL_OF_ME)).pipe(
            Effect.provide(
              transportOver(() => new Promise<Response>(() => undefined)),
            ),
          ),
        );
        yield* TestClock.adjust(Duration.millis(14_999));
        const waiting = request.pollUnsafe();
        yield* TestClock.adjust(Duration.millis(1));
        const error = yield* Fiber.join(request);

        assert.isUndefined(waiting);
        assert.strictEqual(error.reason._tag, "TransportError");
      }),
  );

  it.effect(
    "fails a request whose answer starts and does not end before the deadline",
    () =>
      Effect.gen(function* () {
        const error = yield* stalled(() =>
          Promise.resolve(new Response(new ReadableStream<Uint8Array>())),
        );

        assert.strictEqual(error.reason._tag, "TransportError");
      }),
  );
});
