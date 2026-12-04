import type { Scripted } from "#__fixtures__/scripted-cloud.ts";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Redacted } from "effect";

import { makeAccountApi } from "./api.ts";
import { exchangeCode, refreshTokens, revokeRefreshToken } from "./oauth.ts";

import { textIn } from "#__fixtures__/log-values.ts";
import {
  answers,
  SCRIPTED_CLOUD,
  scriptedCloud,
} from "#__fixtures__/scripted-cloud.ts";

const SECRETS = {
  code: "CodeMarker",
  verifier: "VerifierMarker",
  access: "AccessMarker",
  refresh: "RefreshMarker",
  body: "BodyMarker",
};
const refused = answers.json(400, {
  error: "invalid_grant",
  error_description: SECRETS.body,
});
const malformed = answers.text(200, SECRETS.body);

const holdsNoSecret = (error: unknown) => {
  const text = textIn(error);
  for (const secret of Object.values(SECRETS)) assert.notInclude(text, secret);
};

describe("the error of a request to the cloud", () => {
  it.effect.each([
    [
      "a refusal",
      refused,
      { reason: "refused", status: 400, invalidGrant: true },
    ],
    [
      "a refusal with other text as its code",
      answers.json(400, { error: SECRETS.body }),
      { reason: "refused", status: 400 },
    ],
    [
      "a failure of the server",
      answers.text(500, SECRETS.body),
      { reason: "status", status: 500 },
    ],
    [
      "a failure of the server with a JSON body",
      answers.json(503, { message: SECRETS.body }),
      { reason: "status", status: 503 },
    ],
    ["a malformed answer", malformed, { reason: "malformed", status: 200 }],
    ["no answer", answers.transport, { reason: "transport" }],
  ] as const)(
    "of a token request with %s holds the category, the status and whether the grant is invalid, and no text of the answer",
    ([, answer, expected]) =>
      Effect.gen(function* () {
        const cloud = scriptedCloud();
        cloud.script.token = answer;

        const exchange = yield* Effect.flip(
          exchangeCode(cloud.client, SCRIPTED_CLOUD, {
            code: SECRETS.code,
            verifier: SECRETS.verifier,
          }),
        );
        const refresh = yield* Effect.flip(
          refreshTokens(
            cloud.client,
            SCRIPTED_CLOUD,
            Redacted.make(SECRETS.refresh),
          ),
        );

        for (const error of [exchange, refresh]) {
          holdsNoSecret(error);
          assert.strictEqual(error._tag, "TokenRequestFailed");
          assert.deepStrictEqual(
            {
              reason: error.reason,
              status: error.status,
              invalidGrant: error.invalidGrant,
            },
            { status: undefined, invalidGrant: undefined, ...expected },
          );
        }
        assert.include(cloud.requests[0]?.body, SECRETS.verifier);
        assert.include(cloud.requests[1]?.body, SECRETS.refresh);
      }),
  );

  it.effect.each<[string, Scripted]>([
    ["a refusal", answers.json(400, { error: SECRETS.body })],
    ["a failure of the server", answers.text(500, SECRETS.body)],
    ["no answer", answers.transport],
  ])(
    "of a revocation with %s holds no text of the answer and no token",
    ([, answer]) =>
      Effect.gen(function* () {
        const cloud = scriptedCloud();
        cloud.script.revoke = answer;

        const error = yield* Effect.flip(
          revokeRefreshToken(
            cloud.client,
            SCRIPTED_CLOUD,
            Redacted.make(SECRETS.refresh),
          ),
        );

        holdsNoSecret(error);
        assert.strictEqual(error.invalidGrant, undefined);
        assert.include(cloud.requests[0]?.body, SECRETS.refresh);
      }),
  );

  const meWith = (answer: Scripted) =>
    Effect.gen(function* () {
      const cloud = scriptedCloud();
      cloud.script.me = answer;
      const api = yield* makeAccountApi({
        http: cloud.client,
        clientVersion: "2.3.0",
        access: Effect.succeed({
          token: Redacted.make(SECRETS.access),
          apiOrigin: SCRIPTED_CLOUD.apiOrigin,
        }),
      });
      const error = yield* Effect.flip(api.me);
      return { cloud, error };
    });

  it.effect.each([
    [
      "a status of 500",
      answers.text(500, SECRETS.body),
      { category: "status", status: 500 },
    ],
    ["a malformed answer", malformed, { category: "malformed" }],
    ["no answer", answers.transport, { category: "transport" }],
  ] as const)(
    "of an api request with %s holds the category and the status, and no credential",
    ([, answer, expected]) =>
      Effect.gen(function* () {
        const { cloud, error } = yield* meWith(answer);

        holdsNoSecret(error);
        assert.strictEqual(error._tag, "AccountApiFailed");
        assert.deepStrictEqual(
          error._tag === "AccountApiFailed" && {
            category: error.category,
            status: error.status,
          },
          { status: undefined, ...expected },
        );
        assert.include(
          cloud.requests[0]?.headers["authorization"],
          SECRETS.access,
        );
      }),
  );
});
