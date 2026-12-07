import type { Redacted } from "effect";
import { Effect, Option, Redacted as RedactedValue, Schema } from "effect";
import { HttpClient, HttpClientError, HttpClientRequest } from "effect/http";
import { HttpApiClient, HttpApiMiddleware } from "effect/http-api";

import {
  BearerAuth,
  layerClientVersionClient,
  ZotlitApi,
} from "@zotlit/cloud-contract";
import type {
  InsufficientScope,
  Me,
  ServiceUnavailable,
  Unauthorized,
  UpgradeRequired,
} from "@zotlit/cloud-contract";

import { refusalOf } from "./refusal.ts";
import type { AccountRefreshUnsettled, AccountSignedOut } from "./state.ts";
import { AccountRefused } from "./state.ts";

export class AccountApiFailed extends Schema.TaggedError<
  AccountApiFailed,
  { readonly brand: unique symbol }
>()("AccountApiFailed", {
  category: Schema.Literals(["transport", "status", "malformed"]),
  status: Schema.optionalKey(Schema.Finite),
}) {}

export type AccountApiError =
  | AccountSignedOut
  | AccountRefreshUnsettled
  | AccountRefused
  | AccountApiFailed
  | Unauthorized
  | InsufficientScope
  | ServiceUnavailable
  | UpgradeRequired;

export interface AccountApi {
  readonly me: Effect.Effect<Me, AccountApiError>;
}

function failedRequest({
  reason,
}: HttpClientError.HttpClientError): AccountApiFailed {
  if (!("response" in reason))
    return AccountApiFailed.make({
      category: reason._tag === "TransportError" ? "transport" : "malformed",
    });
  const { status } = reason.response;
  return AccountApiFailed.make({
    category: status >= 200 && status < 300 ? "malformed" : "status",
    status,
  });
}

const sealed = <A, E, R>(
  request: Effect.Effect<A, E, R>,
): Effect.Effect<
  A,
  | Exclude<E, HttpClientError.HttpClientError | Schema.SchemaError>
  | AccountApiFailed,
  R
> =>
  Effect.mapError(request, (error) => {
    if (HttpClientError.isHttpClientError(error)) return failedRequest(error);
    if (Schema.isSchemaError(error))
      return AccountApiFailed.make({ category: "malformed" });
    return error as Exclude<
      E,
      HttpClientError.HttpClientError | Schema.SchemaError
    >;
  });

interface AccountApiOptions {
  readonly http: HttpClient.HttpClient;
  readonly clientVersion: string;
  readonly access: Effect.Effect<
    { readonly token: Redacted.Redacted; readonly apiOrigin: string },
    AccountSignedOut | AccountRefreshUnsettled | AccountRefused
  >;
}

export const makeAccountApi = Effect.fnUntraced(function* ({
  http,
  clientVersion,
  access,
}: AccountApiOptions) {
  const client = yield* HttpApiClient.makeWith(ZotlitApi, {
    httpClient: http.pipe(
      HttpClient.mapRequestEffect((request) =>
        Effect.map(access, ({ token, apiOrigin }) =>
          request.pipe(
            HttpClientRequest.prependUrl(apiOrigin),
            HttpClientRequest.bearerToken(RedactedValue.value(token)),
          ),
        ),
      ),
      HttpClient.transformResponse(
        Effect.flatMap((response) =>
          Effect.flatMap(
            refusalOf(response),
            Option.match({
              onNone: () => Effect.succeed(response),
              onSome: (refusal) =>
                Effect.fail(AccountRefused.make({ refusal })),
            }),
          ),
        ),
      ),
    ),
  }).pipe(
    Effect.provide([
      HttpApiMiddleware.layerClient(BearerAuth, ({ next, request }) =>
        next(request),
      ),
      layerClientVersionClient(clientVersion),
    ]),
  );
  return { me: sealed(client.account.me()) } satisfies AccountApi;
});
