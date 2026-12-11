import { Effect, Fiber } from "effect";
import { vi } from "vitest";

import type { HttpPortSend } from "@zotlit/plugin-kernel/worker/http-port.ts";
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

const seconds = (
  headers: Awaited<ReturnType<HttpPortSend>>["headers"],
  name: string,
) => {
  const value = Object.entries(headers).find(
    ([header]) => header.toLowerCase() === name,
  )?.[1];
  return typeof value === "string" ? Number(value) : 0;
};

export const countRequestsInWaits = (send: HttpPortSend) => {
  let waitEnds = 0;
  let inWaits = 0;
  const counted: HttpPortSend = async (request) => {
    if (performance.now() < waitEnds) inWaits++;
    const response = await send(request);
    const wait = Math.max(
      seconds(response.headers, "backoff"),
      response.status === 429 ? seconds(response.headers, "retry-after") : 0,
    );
    if (wait > 0) waitEnds = Math.max(waitEnds, performance.now() + wait * 1000);
    return response;
  };
  return { send: counted, inWaits: () => inWaits };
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
