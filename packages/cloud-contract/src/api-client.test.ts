import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Layer, Redacted } from "effect";
import { HttpClient, HttpRouter, HttpServer } from "effect/http";
import {
  HttpApiBuilder,
  HttpApiClient,
  HttpApiMiddleware,
} from "effect/http-api";

import {
  BearerAuth,
  layerClientVersionClient,
  lineOrigins,
  ZotlitApi,
} from "@zotlit/cloud-contract";
import { layerFake } from "@zotlit/cloud-contract/fake";
import type { RequestUrl } from "@zotlit/obsidian-kit/http-client.ts";
import { requestUrlHttpClient } from "@zotlit/obsidian-kit/http-client.ts";

const ada = {
  token: "token-ada",
  account: { id: "account-1", email: "ada@example.edu", name: "Ada" },
  plan: "pro",
  interval: "year",
  periodEnd: DateTime.toDateUtc(DateTime.makeUnsafe("2027-01-01T00:00:00Z")),
  ending: false,
} as const;

const fakeApi = Effect.acquireRelease(
  Effect.sync(() =>
    HttpRouter.toWebHandler(
      HttpApiBuilder.layer(ZotlitApi).pipe(
        Layer.provide(
          layerFake({ accounts: [ada], minimumClientVersion: "1.10.0" }),
        ),
        Layer.provide(HttpServer.layerServices),
      ),
    ),
  ),
  ({ dispose }) => Effect.promise(dispose),
);

function requestUrlOver(
  handler: (request: Request) => Promise<Response>,
): RequestUrl {
  return async ({ url, method, headers, body }) => {
    const response = await handler(new Request(url, { method, headers, body }));
    const arrayBuffer = await response.arrayBuffer();
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers),
      arrayBuffer,
      json: undefined,
      text: new TextDecoder().decode(arrayBuffer),
    };
  };
}

describe("the api client over the requestUrl HttpClient", () => {
  it.effect("decodes the account and its plan from /me of the fake", () =>
    Effect.gen(function* () {
      const { handler } = yield* fakeApi;
      const client = yield* HttpApiClient.make(ZotlitApi, {
        baseUrl: lineOrigins("development").apiOrigin,
      }).pipe(
        Effect.provide([
          Layer.succeed(
            HttpClient.HttpClient,
            requestUrlHttpClient(requestUrlOver(handler)),
          ),
          HttpApiMiddleware.layerClientSecurity(
            BearerAuth,
            "bearer",
            Effect.succeed(Redacted.make(ada.token)),
          ),
          layerClientVersionClient("1.10.0"),
        ]),
      );

      const me = yield* client.account.me();

      const { token: _token, ...expected } = ada;
      assert.deepStrictEqual(me, expected);
    }),
  );
});
