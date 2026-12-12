import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Layer, Redacted } from "effect";
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http";
import { HttpApiClient, HttpApiMiddleware } from "effect/http-api";

import {
  AccountId,
  BearerAuth,
  layerClientVersionClient,
  lineOrigins,
  ZotlitApi,
} from "@zotlit/cloud-contract";
import { layerFake } from "@zotlit/cloud-contract/fake";

const PLAN_ENDS_AT = DateTime.toDateUtc(
  DateTime.makeUnsafe("2099-01-01T00:00:00Z"),
);

const ada = {
  token: "token-ada",
  account: { id: "account-1", email: "ada@example.edu", name: "Ada" },
  planUntil: PLAN_ENDS_AT,
} as const;

const fakeApi = Effect.acquireRelease(
  Effect.sync(() =>
    HttpRouter.toWebHandler(
      layerFake({
        accounts: [ada],
        minimumClientVersion: "1.10.0",
        retryAfterSeconds: 30,
      }).pipe(Layer.provide(HttpServer.layerServices)),
    ),
  ),
  ({ dispose }) => Effect.promise(dispose),
);

describe("the api client over the fetch HttpClient", () => {
  it.effect(
    "decodes the account, its plan and its storage from /v1/account of the fake",
    () =>
      Effect.gen(function* () {
        const { handler } = yield* fakeApi;
        const client = yield* HttpApiClient.make(ZotlitApi, {
          baseUrl: lineOrigins("development").apiOrigin,
        }).pipe(
          Effect.provide([
            Layer.provide(
              FetchHttpClient.layer,
              Layer.succeed(FetchHttpClient.Fetch, (input, init) =>
                handler(new Request(input, init)),
              ),
            ),
            HttpApiMiddleware.layerClientSecurity(
              BearerAuth,
              "bearer",
              Effect.succeed(Redacted.make(ada.token)),
            ),
            layerClientVersionClient("1.10.0"),
          ]),
        );

        const account = yield* client.account.retrieve();

        assert.deepStrictEqual(account, {
          object: "account",
          ...ada.account,
          id: AccountId.make(ada.account.id),
          plan_ends_at: PLAN_ENDS_AT,
          storage: { used_bytes: 0, quota_bytes: 25_000_000_000 },
        });
      }),
  );
});
