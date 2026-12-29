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
  AttachmentKey,
  ErrorCode,
  Library as CloudLibrary,
  ZoteroConnection,
  ZoteroKeyCheck,
} from "@zotlit/cloud-contract";
import { refusalOf } from "@zotlit/device-grant/refusal.ts";
import {
  PDF_TEXT_DEADLINE,
  RequestDeadline,
} from "@zotlit/device-grant/transport.ts";

import type { AccountFiles } from "./files.ts";
import type { AccountPdfTexts, PdfTextRequests } from "./pdf-text.ts";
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
  readonly library: {
    readonly state: Effect.Effect<CloudLibrary, AccountApiError>;
    readonly sync: Effect.Effect<CloudLibrary, AccountApiError>;
  };
  readonly pdfText: AccountPdfTexts;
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

const read = <A, E extends object, R, Malformed>(
  request: Effect.Effect<HttpClientResponse.HttpClientResponse, E, R>,
  decode: (
    response: HttpClientResponse.HttpClientResponse,
  ) => Effect.Effect<A, Malformed>,
): Effect.Effect<A, AccountApiError, R> =>
  sealed(
    Effect.flatMap(request, (response) =>
      decode(response).pipe(Effect.catch(() => failedResponse(response))),
    ),
  );

const decodeAccount = HttpApiClient.decodeResponse(ZotlitApi, {
  group: "account",
  endpoint: "retrieve",
});
const decodeFile = HttpApiClient.decodeResponse(ZotlitApi, {
  group: "files",
  endpoint: "locate",
});
const decodeZoteroConnection = HttpApiClient.decodeResponse(ZotlitApi, {
  group: "zoteroConnection",
  endpoint: "retrieve",
});
const decodeZoteroKeyCheck = HttpApiClient.decodeResponse(ZotlitApi, {
  group: "zoteroConnection",
  endpoint: "check",
});
const decodeLibrary = {
  state: HttpApiClient.decodeResponse(ZotlitApi, {
    group: "library",
    endpoint: "retrieve",
  }),
  sync: HttpApiClient.decodeResponse(ZotlitApi, {
    group: "library",
    endpoint: "sync",
  }),
};
const decodePdfText = {
  state: HttpApiClient.decodeResponse(ZotlitApi, {
    group: "pdfText",
    endpoint: "retrieve",
  }),
  start: HttpApiClient.decodeResponse(ZotlitApi, {
    group: "pdfText",
    endpoint: "start",
  }),
  remove: HttpApiClient.decodeResponse(ZotlitApi, {
    group: "pdfText",
    endpoint: "remove",
  }),
  check: HttpApiClient.decodeResponse(ZotlitApi, {
    group: "pdfText",
    endpoint: "check",
  }),
  upload: HttpApiClient.decodeResponse(ZotlitApi, {
    group: "pdfText",
    endpoint: "upload",
  }),
  search: HttpApiClient.decodeResponse(ZotlitApi, {
    group: "pdfText",
    endpoint: "search",
  }),
};

interface AccountApiOptions<R> {
  readonly http: HttpClient.HttpClient;
  readonly clientVersion: string;
  readonly access: Effect.Effect<
    { readonly token: Redacted.Redacted; readonly apiOrigin: string },
    AccountSignedOut | AccountRefreshUnsettled | AccountRefused,
    R
  >;
}

const responseMode = "response-only";

export const makeAccountApi = Effect.fnUntraced(function* <R>({
  http,
  clientVersion,
  access,
}: AccountApiOptions<R>) {
  const authorized = (transport: HttpClient.HttpClient) =>
    transport.pipe(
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
    );
  const [client, pdfText] = yield* Effect.all(
    [
      HttpApiClient.makeWith(ZotlitApi, { httpClient: authorized(http) }),
      HttpApiClient.group(ZotlitApi, {
        group: "pdfText",
        httpClient: authorized(
          // `transform` and not `transformResponse`: a refresh of the access
          // token that this request waits for keeps the usual deadline.
          HttpClient.transform(http, (response) =>
            Effect.provideService(response, RequestDeadline, PDF_TEXT_DEADLINE),
          ),
        ),
      }),
    ],
    { concurrency: 1 },
  ).pipe(
    Effect.provide([
      HttpApiMiddleware.layerClient(BearerAuth, ({ next, request }) =>
        next(request),
      ),
      layerClientVersionClient(clientVersion),
    ]),
  );
  return {
    me: read(client.account.retrieve({ responseMode }), decodeAccount),
    file: (id: AttachmentKey) =>
      read(
        client.files.locate({ payload: { file: id }, responseMode }),
        decodeFile,
      ),
    zoteroConnection: read(
      client.zoteroConnection.retrieve({ responseMode }),
      decodeZoteroConnection,
    ),
    zoteroKeyCheck: read(
      client.zoteroConnection.check({ responseMode }),
      decodeZoteroKeyCheck,
    ),
    library: {
      state: read(
        client.library.retrieve({ responseMode }),
        decodeLibrary.state,
      ),
      sync: read(
        client.library.sync({ payload: {}, responseMode }),
        decodeLibrary.sync,
      ),
    },
    pdfText: {
      state: read(pdfText.retrieve({ responseMode }), decodePdfText.state),
      start: read(
        pdfText.start({ payload: {}, responseMode }),
        decodePdfText.start,
      ),
      remove: read(pdfText.remove({ responseMode }), decodePdfText.remove),
      check: (payload) =>
        read(pdfText.check({ payload, responseMode }), decodePdfText.check),
      upload: (payload) =>
        read(pdfText.upload({ payload, responseMode }), decodePdfText.upload),
      search: (payload) =>
        read(pdfText.search({ payload, responseMode }), decodePdfText.search),
    } satisfies PdfTextRequests<R>,
  };
});
