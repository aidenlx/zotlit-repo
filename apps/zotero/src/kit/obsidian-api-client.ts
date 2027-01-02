import { Effect, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient, HttpApiMiddleware } from "effect/http-api";

import { layerClientVersionClient } from "@zotlit/cloud-contract";
import { ObsidianApi, ObsidianAuth } from "@zotlit/protocol";

import { ZoteroPrefs } from "#kit/prefs.ts";
import { notifyUrl } from "#notify/shared.ts";
import { CompanionPrefs } from "#prefs/index.ts";

export class ObsidianApiPreparationError extends Schema.TaggedError<
  ObsidianApiPreparationError,
  { readonly brand: unique symbol }
>()("ObsidianApiPreparationError", { cause: Schema.Defect() }) {}

export const makeObsidianApiClient = Effect.fn("makeObsidianApiClient")(
  function* (version: string) {
    const http = yield* HttpClient.HttpClient;
    const prefs = yield* CompanionPrefs;
    const zoteroPrefs = yield* ZoteroPrefs;
    const transport = HttpClient.mapRequestEffect(
      http,
      Effect.fnUntraced(function* (request) {
        const base = notifyUrl(prefs);
        if (!base)
          return yield* ObsidianApiPreparationError.make({
            cause: new Error("no notify URL"),
          });
        const origin = yield* Effect.try({
          try: () => new URL("/", base).origin,
          catch: (cause) => ObsidianApiPreparationError.make({ cause }),
        });
        const token = yield* zoteroPrefs.companionToken;
        return request.pipe(
          HttpClientRequest.prependUrl(origin),
          HttpClientRequest.bearerToken(Redacted.value(token)),
        );
      }),
    );
    return yield* HttpApiClient.makeWith(ObsidianApi, {
      httpClient: transport,
    }).pipe(
      Effect.provide([
        HttpApiMiddleware.layerClient(ObsidianAuth, ({ next, request }) =>
          next(request),
        ),
        layerClientVersionClient(version),
      ]),
    );
  },
);
