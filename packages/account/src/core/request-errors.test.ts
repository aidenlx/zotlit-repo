import type { Scripted } from "#__fixtures__/scripted-cloud.ts";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { HttpClient } from "effect/http";

import { OAUTH_REDIRECT_URI } from "@zotlit/cloud-contract";

import { makeAccountApi } from "./api.ts";
import { oauthClient } from "./oauth.ts";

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

const clientOver = (
  cloud: ReturnType<typeof scriptedCloud>,
  config = SCRIPTED_CLOUD,
) =>
  oauthClient.pipe(
    Effect.map((clientFor) => clientFor(config)),
    Effect.provideService(HttpClient.HttpClient, cloud.client),
    Effect.provide([SecureRandom.layerWebCrypto, Digest.layerWebCrypto]),
  );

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
        const client = yield* clientOver(cloud);

        const exchange = yield* Effect.flip(
          client.exchangeCode({
            code: Redacted.make(SECRETS.code),
            codeVerifier: Redacted.make(SECRETS.verifier),
            redirectUri: OAUTH_REDIRECT_URI,
          }),
        );
        const refresh = yield* Effect.flip(
          client.refresh(Redacted.make(SECRETS.refresh)),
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
        const client = yield* clientOver(cloud);

        const error = yield* Effect.flip(
          client.revoke(Redacted.make(SECRETS.refresh), {
            tokenTypeHint: "refresh_token",
          }),
        );

        holdsNoSecret(error);
        assert.strictEqual(error.invalidGrant, undefined);
        assert.include(cloud.requests[0]?.body, SECRETS.refresh);
      }),
  );

  it.effect(
    "of a token request or a revocation to an account address that is plain HTTP on another computer is refused before a request leaves",
    () =>
      Effect.gen(function* () {
        const cloud = scriptedCloud();
        cloud.script.token = refused;
        const client = yield* clientOver(cloud, {
          ...SCRIPTED_CLOUD,
          issuer: "http://account.test/api/auth",
        });

        const errors = yield* Effect.forEach(
          [
            client.exchangeCode({
              code: Redacted.make(SECRETS.code),
              codeVerifier: Redacted.make(SECRETS.verifier),
              redirectUri: OAUTH_REDIRECT_URI,
            }),
            client.refresh(Redacted.make(SECRETS.refresh)),
            client.revoke(Redacted.make(SECRETS.refresh), {
              tokenTypeHint: "refresh_token",
            }),
          ],
          (request) => Effect.flip(request),
          { concurrency: 1 },
        );

        assert.deepStrictEqual(
          errors.map(({ reason }) => reason),
          ["insecure", "insecure", "insecure"],
        );
        assert.lengthOf(cloud.requests, 0);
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
    ["a malformed answer", malformed, { category: "malformed", status: 200 }],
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
