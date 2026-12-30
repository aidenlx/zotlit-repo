import { Effect, Fiber } from "effect";
import { HttpClient } from "effect/http";
import type { HttpClientResponse } from "effect/http";
import { vi } from "vitest";

import type { FakeZoteroApi } from "@zotlit/web-library/fake-zotero-api";

/**
 * Answers the next sync of `api` as the Zotero Web API slows down a client
 * (Web API basics, Rate Limiting): the key with `Backoff: 30` on its 200, the
 * group list first with a 429 and `Retry-After: 20`, then with `Backoff: 10`
 * on its 200. The client sends nothing for those seconds. A sync sends each
 * of these requests alone, so a request that reaches the API in a wait was
 * sent in it.
 */
export const rateLimitNextSync = (api: FakeZoteroApi) => {
  const groups = (path: string) => path.endsWith("/groups");
  api.inject({ match: ({ path }) => path === "/keys/current", backoff: 30 });
  api.inject({
    match: ({ path }) => groups(path),
    answer: {
      status: 429,
      headers: { "Retry-After": "20" },
      body: "Request rate limit exceeded",
    },
  });
  api.inject({ match: ({ path }) => groups(path), backoff: 10 });
};

const secondsOf = (
  { headers }: HttpClientResponse.HttpClientResponse,
  name: string,
) => Number(headers[name] ?? 0);

export const countRequestsInWaits = (client: HttpClient.HttpClient) => {
  let waitEnds = 0;
  let inWaits = 0;
  const http = HttpClient.transformResponse(client, (answer) =>
    Effect.suspend(() => {
      if (performance.now() < waitEnds) inWaits++;
      return Effect.tap(answer, (response) =>
        Effect.sync(() => {
          const wait = Math.max(
            secondsOf(response, "backoff"),
            response.status === 429 ? secondsOf(response, "retry-after") : 0,
          );
          if (wait > 0)
            waitEnds = Math.max(waitEnds, performance.now() + wait * 1000);
        }),
      );
    }),
  );
  return { http, inWaits: () => inWaits };
};

/**
 * A Worker root runs on the live clock of its own runtime, which `TestClock`
 * does not reach. Under the fake timers of Vitest, the clock moves to each
 * timer that the root arms, so no wait is real.
 */
export const withFakeTimers = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() =>
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "Date", "performance"],
      }),
    ),
    () =>
      Effect.gen(function* () {
        let done = false;
        const fiber = yield* Effect.forkChild(
          Effect.ensuring(
            effect,
            Effect.sync(() => {
              done = true;
            }),
          ),
          { startImmediately: true },
        );
        while (!done) {
          yield* Effect.yieldNow;
          if (!done && vi.getTimerCount() > 0) vi.advanceTimersToNextTimer();
        }
        return yield* Fiber.join(fiber);
      }),
    () => Effect.sync(() => vi.useRealTimers()),
  );
