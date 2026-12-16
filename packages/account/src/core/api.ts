import type { Redacted } from "effect";
import { Effect, Option, Redacted as RedactedValue, Schema } from "effect";
import type { HttpClientResponse } from "effect/http";
import { HttpClient, HttpClientError, HttpClientRequest } from "effect/http";
import { HttpApiClient, HttpApiMiddleware } from "effect/http-api";

import {
  BearerAuth,
  ERROR_CODES,
  layerClientVersionClient,
  REQUEST_ID_HEADER,
  Unauthorized,
  ZotlitApi,
} from "@zotlit/cloud-contract";
import type {
  Account as CloudAccount,
  AttachmentFile,
  AttachmentKey,
  ErrorCode,
  ZoteroConnection,
  ZoteroKeyCheck,
} from "@zotlit/cloud-contract";

import type { AccountFiles } from "./files.ts";
import { refusalOf } from "./refusal.ts";
import {
  AccountRefreshUnsettled,
  AccountRefused,
  AccountSignedOut,
} from "./state.ts";

export class AccountApiFailed extends Schema.TaggedError<
  AccountApiFailed,
  { readonly brand: unique symbol }
>()("AccountApiFailed", {
  category: Schema.Literals(["transport", "status", "malformed"]),
  status: Schema.optionalKey(Schema.Finite),
  code: Schema.optionalKey(Schema.String),
  requestId: Schema.optionalKey(Schema.String),
  minimumVersion: Schema.optionalKey(Schema.String),
  pricingUrl: Schema.optionalKey(Schema.String),
}) {}

export type AccountApiError =
  | AccountSignedOut
  | AccountRefreshUnsettled
  | AccountRefused
  | AccountApiFailed
  | Unauthorized;

export interface AccountApi {
  readonly me: Effect.Effect<CloudAccount, AccountApiError>;
  readonly files: AccountFiles;
  readonly zotero: {
    readonly connection: Effect.Effect<ZoteroConnection, AccountApiError>;
    readonly checkKey: Effect.Effect<ZoteroKeyCheck, AccountApiError>;
  };
}

const ProblemBody = Schema.Struct({
  code: Schema.optionalKey(Schema.String),
  minimum_version: Schema.optionalKey(Schema.String),
  pricing_url: Schema.optionalKey(Schema.String),
});
const decodeProblem = Schema.decodeUnknownOption(ProblemBody);

const isErrorCode = (code: string): code is ErrorCode =>
  Object.hasOwn(ERROR_CODES, code);

const requestIdOf = (response: HttpClientResponse.HttpClientResponse) => {
  const requestId = response.headers[REQUEST_ID_HEADER];
  return requestId === undefined ? {} : { requestId };
};

const problemOf = (response: HttpClientResponse.HttpClientResponse) =>
  Effect.map(Effect.option(response.json), (body) => {
    const problem = Option.getOrUndefined(
      Option.flatMap(body, (value) => decodeProblem(value)),
    );
    const code = problem?.code;
    return {
      status: response.status,
      ...requestIdOf(response),
      ...(code !== undefined && isErrorCode(code) ? { code } : {}),
      ...(problem?.minimum_version === undefined
        ? {}
        : { minimumVersion: problem.minimum_version }),
      ...(problem?.pricing_url === undefined
        ? {}
        : { pricingUrl: problem.pricing_url }),
    };
  });

const failedResponse = (
  response: HttpClientResponse.HttpClientResponse,
): Effect.Effect<never, AccountApiFailed | Unauthorized> =>
  response.status >= 200 && response.status < 300
    ? Effect.fail(
        AccountApiFailed.make({
          category: "malformed",
          status: response.status,
          ...requestIdOf(response),
        }),
      )
    : Effect.flatMap(problemOf(response), (problem) =>
        Effect.fail(
          problem.status === 401
            ? Unauthorized.make({})
            : AccountApiFailed.make({ category: "status", ...problem }),
        ),
      );

function failedRequest({
  reason,
}: HttpClientError.HttpClientError): Effect.Effect<
  never,
  AccountApiFailed | Unauthorized
> {
  if (!("response" in reason) || reason.response === undefined)
    return Effect.fail(
      AccountApiFailed.make({
        category: reason._tag === "TransportError" ? "transport" : "malformed",
      }),
    );
  return failedResponse(reason.response);
}

const isAccountApiError = Schema.is(
  Schema.Union([
    AccountSignedOut,
    AccountRefreshUnsettled,
    AccountRefused,
    AccountApiFailed,
    Unauthorized,
  ]),
);

const sealed = <A, E extends object, R>(
  request: Effect.Effect<A, E, R>,
): Effect.Effect<A, AccountApiError, R> =>
  request.pipe(
    Effect.catch((error): Effect.Effect<never, AccountApiError> => {
      if (HttpClientError.isHttpClientError(error)) return failedRequest(error);
      if (Schema.isSchemaError(error))
        return Effect.fail(AccountApiFailed.make({ category: "malformed" }));
      if (isAccountApiError(error)) return Effect.fail(error);
      return Effect.fail(AccountApiFailed.make({ category: "malformed" }));
    }),
  );

const answered = (
  response: HttpClientResponse.HttpClientResponse,
): Effect.Effect<
  HttpClientResponse.HttpClientResponse,
  AccountRefused | AccountApiFailed | Unauthorized
> =>
  Effect.flatMap(
    refusalOf(response),
    (
      refusal,
    ): Effect.Effect<
      HttpClientResponse.HttpClientResponse,
      AccountRefused | AccountApiFailed | Unauthorized
    > => {
      if (Option.isSome(refusal))
        return Effect.fail(AccountRefused.make({ refusal: refusal.value }));
      return response.status >= 200 && response.status < 300
        ? Effect.succeed(response)
        : failedResponse(response);
    },
  );

const decodeAccount = HttpApiClient.decodeResponse(ZotlitApi, {
  group: "account",
  endpoint: "retrieve",
});

const accountOf = (response: HttpClientResponse.HttpClientResponse) =>
  decodeAccount(response).pipe(Effect.catch(() => failedResponse(response)));

const decodeFile = HttpApiClient.decodeResponse(ZotlitApi, {
  group: "files",
  endpoint: "locate",
});

const fileOf = (response: HttpClientResponse.HttpClientResponse) =>
  decodeFile(response).pipe(Effect.catch(() => failedResponse(response)));

const decodeZoteroConnection = HttpApiClient.decodeResponse(ZotlitApi, {
  group: "zoteroConnection",
  endpoint: "retrieve",
});

const decodeZoteroKeyCheck = HttpApiClient.decodeResponse(ZotlitApi, {
  group: "zoteroConnection",
  endpoint: "check",
});

interface AccountApiOptions<R> {
  readonly http: HttpClient.HttpClient;
  readonly clientVersion: string;
  readonly access: Effect.Effect<
    { readonly token: Redacted.Redacted; readonly apiOrigin: string },
    AccountSignedOut | AccountRefreshUnsettled | AccountRefused,
    R
  >;
}

export const makeAccountApi = Effect.fnUntraced(function* <R>({
  http,
  clientVersion,
  access,
}: AccountApiOptions<R>) {
  const client = yield* HttpApiClient.makeWith(ZotlitApi, {
    httpClient: http.pipe(
      HttpClient.mapRequestEffect((request) =>
        Effect.map(access, (granted) =>
          request.pipe(
            HttpClientRequest.prependUrl(granted.apiOrigin),
            HttpClientRequest.bearerToken(RedactedValue.value(granted.token)),
          ),
        ),
      ),
      HttpClient.transformResponse(
        Effect.flatMap((response) => answered(response)),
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
  return {
    me: sealed(
      Effect.flatMap(
        client.account.retrieve({ responseMode: "response-only" }),
        (response) => accountOf(response),
      ),
    ),
    file: (
      id: AttachmentKey,
    ): Effect.Effect<AttachmentFile, AccountApiError, R> =>
      sealed(
        Effect.flatMap(
          client.files.locate({
            payload: { file: id },
            responseMode: "response-only",
          }),
          (response) => fileOf(response),
        ),
      ),
    zoteroConnection: sealed(
      Effect.flatMap(
        client.zoteroConnection.retrieve({ responseMode: "response-only" }),
        (response) =>
          decodeZoteroConnection(response).pipe(
            Effect.catch(() => failedResponse(response)),
          ),
      ),
    ),
    zoteroKeyCheck: sealed(
      Effect.flatMap(
        client.zoteroConnection.check({ responseMode: "response-only" }),
        (response) =>
          decodeZoteroKeyCheck(response).pipe(
            Effect.catch(() => failedResponse(response)),
          ),
      ),
    ),
  };
});
