import type { Scripted } from "#__fixtures__/scripted-cloud.ts";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Redacted } from "effect";

import { AccountId, ERROR_CODES } from "@zotlit/cloud-contract";
import type { Account as CloudAccount } from "@zotlit/cloud-contract";
import type { ErrorCode } from "@zotlit/cloud-contract";
import { lineOrigins } from "@zotlit/cloud-contract/lines";

import { makeAccountApi } from "./api.ts";
import { failedRead } from "./read-failure.ts";
import { Warning } from "./state.ts";

import { textIn } from "#__fixtures__/log-values.ts";
import {
  answers,
  SCRIPTED_CLOUD,
  scriptedCloud,
} from "#__fixtures__/scripted-cloud.ts";

const BODY_TEXT = "BodyMarker";

const unknownProblem = (
  status: number,
  headers: Readonly<Record<string, string>> = {},
): Scripted =>
  Effect.succeed({
    status,
    body: JSON.stringify({
      type: "https://zotlit.com/problems/later_code",
      status,
      title: BODY_TEXT,
      detail: BODY_TEXT,
      code: "later_code",
    }),
    headers: { "content-type": "application/problem+json", ...headers },
  });

const readWith = (answer: Scripted) =>
  Effect.gen(function* () {
    const cloud = scriptedCloud();
    cloud.script.me = answer;
    const api = yield* makeAccountApi({
      http: cloud.client,
      clientVersion: "2.3.0",
      access: Effect.succeed({
        token: Redacted.make("AccessMarker"),
        apiOrigin: SCRIPTED_CLOUD.apiOrigin,
      }),
    });
    return yield* api.me;
  });

const failureWith = (answer: Scripted) => Effect.flip(readWith(answer));

const EXPECTED_WARNINGS: Partial<Record<ErrorCode, Warning>> = {
  invalid_request: Warning.Other(),
  unauthorized: Warning.Other(),
  plan_required: Warning.PlanRequired({
    pricingUrl: lineOrigins("beta").pricingUrl,
  }),
  insufficient_scope: Warning.Refused(),
  zotero_unavailable: Warning.Unavailable({
    retryAt: 60_000,
    wait: "running",
  }),
  client_update_required: Warning.UpdateRequired(),
  rate_limited: Warning.TooMany({ retryAt: 60_000, wait: "running" }),
  internal_error: Warning.ServerFailed({ requestId: "req_code" }),
};

describe("a read refused with an error code of the contract", () => {
  it.effect.each(Object.keys(EXPECTED_WARNINGS) as ErrorCode[])(
    "shows the warning of %s at its status",
    (code) =>
      Effect.gen(function* () {
        const status = ERROR_CODES[code];
        const error = yield* failureWith(
          Effect.succeed({
            status,
            body: JSON.stringify({
              type: `https://zotlit.com/problems/${code}`,
              status,
              title: BODY_TEXT,
              code,
            }),
            headers: {
              "content-type": "application/problem+json",
              "request-id": "req_code",
            },
          }),
        );

        const { warning, requestId } = failedRead(error);
        assert.deepStrictEqual(warning, EXPECTED_WARNINGS[code]);
        if (code !== "unauthorized") assert.strictEqual(requestId, "req_code");
      }),
  );
});

it.effect(
  "opens the pricing address of the answer before the one of the line",
  () =>
    Effect.gen(function* () {
      const error = yield* failureWith(
        Effect.succeed({
          status: 402,
          body: JSON.stringify({
            type: "https://zotlit.com/problems/plan_required",
            status: 402,
            title: BODY_TEXT,
            code: "plan_required",
            pricing_url: "https://account.test/billing",
          }),
          headers: { "content-type": "application/problem+json" },
        }),
      );

      assert.deepStrictEqual(
        failedRead(error).warning,
        Warning.PlanRequired({ pricingUrl: "https://account.test/billing" }),
      );
    }),
);

describe("a read refused with a code that this version does not know", () => {
  it.effect.each([
    [400, Warning.Other()],
    [402, Warning.PlanRequired({ pricingUrl: lineOrigins("beta").pricingUrl })],
    [403, Warning.Refused()],
    [426, Warning.UpdateRequired()],
    [500, Warning.ServerFailed({ requestId: "req_later" })],
  ] as const)(
    "falls back to the action of status %s and keeps no text of the answer",
    ([status, warning]) =>
      Effect.gen(function* () {
        const error = yield* failureWith(
          unknownProblem(status, { "request-id": "req_later" }),
        );

        const failure = failedRead(error);
        assert.deepStrictEqual(failure.warning, warning);
        assert.strictEqual(failure.status, status);
        assert.isUndefined(failure.code);
        assert.strictEqual(failure.requestId, "req_later");
        assert.notInclude(textIn(error), BODY_TEXT);
      }),
  );

  it.effect("answers a 401 as Unauthorized, which forces one refresh", () =>
    Effect.gen(function* () {
      const error = yield* failureWith(unknownProblem(401));
      assert.strictEqual(error._tag, "Unauthorized");
    }),
  );

  it.effect.each([
    [429, "30", Warning.TooMany({ retryAt: 30_000, wait: "running" })],
    [503, undefined, Warning.Unavailable({ retryAt: 60_000, wait: "running" })],
  ] as const)(
    "waits for the Retry-After of a %s (%s), or 60 s without one",
    ([status, retryAfter, warning]) =>
      Effect.gen(function* () {
        const error = yield* failureWith(
          unknownProblem(status, {
            "request-id": "req_wait",
            ...(retryAfter === undefined ? {} : { "retry-after": retryAfter }),
          }),
        );

        const failure = failedRead(error);
        assert.deepStrictEqual(failure.warning, warning);
        assert.strictEqual(failure.requestId, "req_wait");
      }),
  );
});

describe("an answer of the cloud that does not decode", () => {
  it.effect("keeps the Request-Id of a 200 answer that does not decode", () =>
    Effect.gen(function* () {
      const error = yield* failureWith(
        Effect.succeed({
          status: 200,
          body: JSON.stringify({ object: "account", id: 7 }),
          headers: { "request-id": "req_malformed" },
        }),
      );

      const failure = failedRead(error);
      assert.deepStrictEqual(failure.warning, Warning.Other());
      assert.strictEqual(failure.category, "malformed");
      assert.strictEqual(failure.requestId, "req_malformed");
    }),
  );
});

describe("the id of the account", () => {
  it.effect("is an opaque string that the plugin keeps as it is", () =>
    Effect.gen(function* () {
      const id = "Wz68 adVq/DL1t:6Knw-odd";
      const answer: CloudAccount = {
        object: "account",
        id: AccountId.make(id),
        email: "ada@example.edu",
        name: "Ada",
        plan_ends_at: null,
        storage: null,
      };

      const read = yield* readWith(answers.json(200, answer));

      assert.strictEqual(read.id, id);
    }),
  );
});
