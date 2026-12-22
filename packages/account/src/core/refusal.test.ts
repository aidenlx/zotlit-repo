import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Option } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";

import { refusalOf, shownRetryTime } from "./refusal.ts";

const REQUEST = HttpClientRequest.get("https://api.test/v1/account");

const answer = (
  status: number,
  body: string,
  headers: Record<string, string> = {},
) =>
  HttpClientResponse.fromWeb(REQUEST, new Response(body, { status, headers }));

describe("the refusal of a cloud answer", () => {
  it.effect.each([
    [
      "a 429 with the code of the api",
      answer(429, JSON.stringify({ code: "TOO_MANY_REQUESTS" }), {
        "retry-after": "30",
      }),
      { kind: "limit", code: "TOO_MANY_REQUESTS", retryAt: 30_000 },
    ],
    [
      "a 429 with an OAuth error",
      answer(429, JSON.stringify({ error: "slow_down" }), {
        "retry-after": " 5 ",
      }),
      { kind: "limit", code: "slow_down", retryAt: 10_000 },
    ],
    [
      "a 503 with a past retry date",
      answer(503, "", { "retry-after": "Wed, 31 Dec 1969 23:59:59 GMT" }),
      { kind: "unavailable", code: "TEMPORARILY_UNAVAILABLE", retryAt: 10_000 },
    ],
    [
      "a 503 with a tagged api error",
      answer(503, JSON.stringify({ _tag: "ServiceUnavailable" }), {
        "retry-after": "120",
      }),
      { kind: "unavailable", code: "ServiceUnavailable", retryAt: 120_000 },
    ],
    [
      "a 503 with no body and no Retry-After",
      answer(503, ""),
      { kind: "unavailable", code: "TEMPORARILY_UNAVAILABLE", retryAt: 60_000 },
    ],
    [
      "a 429 whose Retry-After is a date",
      answer(429, "slow down", {
        "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT",
      }),
      {
        kind: "limit",
        code: "TOO_MANY_REQUESTS",
        retryAt: DateTime.toEpochMillis(
          DateTime.makeUnsafe("2026-10-21T07:28:00Z"),
        ),
      },
    ],
    [
      "a 503 whose Retry-After overflows safe milliseconds",
      answer(503, "", { "retry-after": "9007199254741" }),
      { kind: "unavailable", code: "TEMPORARILY_UNAVAILABLE", retryAt: 60_000 },
    ],
    [
      "a 503 whose Retry-After is not a number of seconds",
      answer(503, "", { "retry-after": "1.5" }),
      { kind: "unavailable", code: "TEMPORARILY_UNAVAILABLE", retryAt: 60_000 },
    ],
  ] as const)("reads %s", ([, response, refusal]) =>
    Effect.gen(function* () {
      const found = yield* refusalOf(response);
      assert.deepStrictEqual(found, Option.some(refusal));
    }),
  );

  it.effect.each([
    ["a 401", answer(401, JSON.stringify({ _tag: "Unauthorized" }))],
    ["a 500", answer(500, "", { "retry-after": "30" })],
  ] as const)("finds no refusal in %s", ([, response]) =>
    Effect.gen(function* () {
      const found = yield* refusalOf(response);
      assert.deepStrictEqual(found, Option.none());
    }),
  );
});

describe("the time to try again that a warning shows", () => {
  it("rounds a time up to the next minute, and keeps a time on the minute", () => {
    const at = (time: string) =>
      DateTime.toEpochMillis(DateTime.makeUnsafe(`2026-12-07T${time}Z`));
    assert.deepStrictEqual(
      [shownRetryTime(at("09:01:30")), shownRetryTime(at("09:01:00"))],
      [at("09:02:00"), at("09:01:00")],
    );
  });
});
