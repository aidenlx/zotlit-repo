import { Clock, Effect, Option, Redacted, Result, Schema } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { Base64Url } from "effect/encoding";
import type { HttpClientError } from "effect/http";
import { HttpClient, HttpClientResponse } from "effect/http";
import { HttpApiClient } from "effect/http-api";

import type {
  DeviceCodeAnswer,
  OAuthRateLimited,
  TokenAnswer,
} from "@zotlit/cloud-contract";
import {
  DEVICE_CODE_GRANT_TYPE,
  OAUTH_CLIENT_ID,
  OAUTH_POST_LOGOUT_REDIRECT_URI,
  OAUTH_REDIRECT_URI,
  OAUTH_SCOPES,
  OAuthApi,
  OAuthError,
} from "@zotlit/cloud-contract";

import type { AccountPage, CloudConfig } from "./cloud.ts";
import { accountPage } from "./cloud.ts";
import { Refusal, refusalOf } from "./refusal.ts";
import type { CallbackParams } from "./state.ts";
import { TokenFailure } from "./state.ts";

export const DeviceAnswer = Schema.Literals([
  "pending",
  "slow-down",
  "expired",
  "denied",
]);
export type DeviceAnswer = typeof DeviceAnswer.Type;

const deviceAnswers = new Map<string, DeviceAnswer>([
  ["authorization_pending", "pending"],
  ["slow_down", "slow-down"],
  ["expired_token", "expired"],
  ["access_denied", "denied"],
]);

export class TokenRequestFailed extends Schema.TaggedError<
  TokenRequestFailed,
  { readonly brand: unique symbol }
>()("TokenRequestFailed", {
  reason: TokenFailure,
  status: Schema.optionalKey(Schema.Finite),
  invalidGrant: Schema.optionalKey(Schema.Literal(true)),
  deviceAnswer: Schema.optionalKey(DeviceAnswer),
  refusal: Schema.optionalKey(Refusal),
}) {}

export const tokenFailureLog = (
  operation: "exchange" | "refresh" | "revoke" | "code" | "code-token",
  { reason, status, refusal }: TokenRequestFailed,
) =>
  Effect.logWarning("An account token request failed").pipe(
    Effect.annotateLogs({
      operation,
      category: reason,
      ...(status === undefined ? {} : { status }),
      ...(refusal === undefined ? {} : { code: refusal.code }),
    }),
  );

export class InsecureIssuer extends Schema.TaggedError<
  InsecureIssuer,
  { readonly brand: unique symbol }
>()("InsecureIssuer", {}) {}

export class CallbackRejected extends Schema.TaggedError<
  CallbackRejected,
  { readonly brand: unique symbol }
>()("CallbackRejected", {
  reason: Schema.Literals([
    "stateMismatch",
    "transactionMismatch",
    "missingIssuer",
    "issuerMismatch",
    "missingCode",
  ]),
}) {}

export class AuthorizationRefused extends Schema.TaggedError<
  AuthorizationRefused,
  { readonly brand: unique symbol }
>()("AuthorizationRefused", {}) {}

export const Transaction = Schema.Struct({
  issuer: Schema.String,
  clientId: Schema.String,
  state: Schema.String,
  codeVerifier: Schema.RedactedFromValue(Schema.String),
  redirectUri: Schema.String,
  requestedAt: Schema.Finite,
});
export type Transaction = typeof Transaction.Type;

const DEFAULT_POLL_SECONDS = 5;

const decodeDiscovery = HttpClientResponse.schemaBodyJson(
  Schema.Struct({ issuer: Schema.String }),
);

export interface DeviceCode {
  readonly deviceCode: Redacted.Redacted;
  readonly userCode: string;
  readonly verificationUri: AccountPage;
  readonly verificationUriComplete: AccountPage;
  readonly expiresInSeconds: number;
  readonly intervalSeconds: number;
}

export interface Tokens {
  readonly accessToken: Redacted.Redacted;
  readonly refreshToken: Redacted.Redacted;
  readonly idToken: Option.Option<Redacted.Redacted>;
  readonly expiresInSeconds: number;
}

export interface OAuthClient {
  readonly authorize: Effect.Effect<
    { readonly url: URL; readonly transaction: Transaction },
    InsecureIssuer
  >;
  authorizeUrl(transaction: Transaction): Effect.Effect<URL>;
  checkCallback(
    transaction: Transaction,
    params: CallbackParams,
  ): Effect.Effect<
    Redacted.Redacted<string>,
    CallbackRejected | AuthorizationRefused
  >;
  exchangeCode(options: {
    readonly code: Redacted.Redacted<string>;
    readonly codeVerifier: Redacted.Redacted<string>;
    readonly redirectUri: string;
  }): Effect.Effect<Tokens, TokenRequestFailed>;
  refresh(
    refreshToken: Redacted.Redacted,
  ): Effect.Effect<Tokens, TokenRequestFailed>;
  readonly requestDeviceCode: Effect.Effect<DeviceCode, TokenRequestFailed>;
  readonly reachable: Effect.Effect<boolean>;
  deviceToken(
    deviceCode: Redacted.Redacted,
  ): Effect.Effect<Tokens, TokenRequestFailed>;
  revoke(
    token: Redacted.Redacted,
    options: { readonly tokenTypeHint: "refresh_token" },
  ): Effect.Effect<void, TokenRequestFailed>;
}

export const endSessionUrl = (
  { issuer }: CloudConfig,
  idToken: Option.Option<Redacted.Redacted>,
  state: string,
) =>
  `${issuer}/oauth2/end-session?${new URLSearchParams({
    ...Option.match(idToken, {
      onNone: () => ({}),
      onSome: (token) => ({ id_token_hint: Redacted.value(token) }),
    }),
    client_id: OAUTH_CLIENT_ID,
    post_logout_redirect_uri: OAUTH_POST_LOGOUT_REDIRECT_URI,
    state,
  })}`;

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

type OAuthApiClient = HttpApiClient.ForApi<typeof OAuthApi>;

type AnswerDecodeError =
  | OAuthError
  | OAuthRateLimited
  | HttpClientError.HttpClientError
  | Schema.SchemaError;

const isOAuthError = Schema.is(OAuthError);

const decodeToken = HttpApiClient.decodeResponse(OAuthApi, {
  group: "oauth",
  endpoint: "token",
});
const decodeRevokeAnswer = HttpApiClient.decodeResponse(OAuthApi, {
  group: "oauth",
  endpoint: "revoke",
});
const decodeDeviceCode = HttpApiClient.decodeResponse(OAuthApi, {
  group: "oauth",
  endpoint: "deviceCode",
});

const decodeRevoke = (response: HttpClientResponse.HttpClientResponse) =>
  response.status >= 200 && response.status < 300
    ? Effect.void
    : decodeRevokeAnswer(response);

const isFilled = (value: Redacted.Redacted<string> | string | undefined) =>
  value !== undefined &&
  (typeof value === "string" ? value : Redacted.value(value)) !== "";

const SessionClaim = Schema.fromJsonString(
  Schema.Struct({ sid: Schema.NonEmptyString }),
);
const decodeSessionClaim = Schema.decodeUnknownOption(SessionClaim);

const namesBrowserSession = (idToken: Redacted.Redacted<string>) =>
  Option.isSome(
    Option.flatMap(
      Option.fromUndefinedOr(Redacted.value(idToken).split(".")[1]),
      (payload) =>
        Option.flatMap(
          Result.getSuccess(Base64Url.decodeString(payload)),
          (json) => decodeSessionClaim(json),
        ),
    ),
  );

const isPositive = (value: number | undefined) =>
  value === undefined || value > 0;

const usableTokens = (
  answer: TokenAnswer,
): answer is TokenAnswer & {
  readonly refresh_token: Redacted.Redacted<string>;
} =>
  isFilled(answer.access_token) &&
  isFilled(answer.refresh_token) &&
  answer.token_type.toLowerCase() === "bearer" &&
  answer.expires_in > 0;

const usableDeviceCode = (answer: DeviceCodeAnswer) =>
  isFilled(answer.device_code) &&
  isFilled(answer.user_code) &&
  isFilled(answer.verification_uri) &&
  answer.expires_in > 0 &&
  isPositive(answer.interval);

const completeUriOf = (answer: DeviceCodeAnswer) =>
  answer.verification_uri_complete !== undefined &&
  isFilled(answer.verification_uri_complete)
    ? answer.verification_uri_complete
    : `${answer.verification_uri}${answer.verification_uri.includes("?") ? "&" : "?"}${new URLSearchParams({ user_code: answer.user_code })}`;

const signInPage = (config: CloudConfig, text: string, status: number) =>
  Option.match(accountPage(config, text), {
    onSome: (page) => Effect.succeed(page),
    onNone: () => {
      const url = URL.parse(text);
      return Effect.logWarning(
        "The sign-in page is not on the account site; opened nothing",
      ).pipe(
        Effect.annotateLogs({
          scheme: url?.protocol ?? "unparsable",
          host: url?.host ?? "",
        }),
        Effect.andThen(
          Effect.fail(TokenRequestFailed.make({ reason: "malformed", status })),
        ),
      );
    },
  });

export function isSecureIssuer(issuer: string): boolean {
  if (!URL.canParse(issuer)) return false;
  const url = new URL(issuer);
  return (
    url.username === "" &&
    url.password === "" &&
    (url.protocol === "https:" ||
      (url.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname)))
  );
}

export const oauthClient = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const randomText = Effect.map(random.randomBytes(32), (bytes) =>
    Base64Url.encode(bytes),
  );

  return (config: CloudConfig): OAuthClient => {
    const secure = isSecureIssuer(config.issuer);

    const answered = <A>(
      send: (
        client: OAuthApiClient,
      ) => Effect.Effect<
        HttpClientResponse.HttpClientResponse,
        HttpClientError.HttpClientError | Schema.SchemaError
      >,
      decode: (
        response: HttpClientResponse.HttpClientResponse,
      ) => Effect.Effect<A, AnswerDecodeError>,
    ) =>
      Effect.gen(function* () {
        if (!secure)
          return yield* TokenRequestFailed.make({ reason: "insecure" });
        const client = yield* HttpApiClient.makeWith(OAuthApi, {
          httpClient: http,
          baseUrl: config.issuer,
        });
        const response = yield* send(client).pipe(
          Effect.mapError(() =>
            TokenRequestFailed.make({ reason: "transport" }),
          ),
        );
        const { status } = response;
        const decoded = yield* Effect.result(decode(response));
        if (status < 200 || status >= 300) {
          const oauthError =
            Result.isFailure(decoded) && isOAuthError(decoded.failure)
              ? decoded.failure
              : undefined;
          const refusal = yield* refusalOf(response);
          const deviceAnswer =
            oauthError === undefined
              ? undefined
              : deviceAnswers.get(oauthError.error);
          return yield* TokenRequestFailed.make({
            ...(oauthError === undefined
              ? { reason: "status" as const, status }
              : {
                  reason: "refused" as const,
                  status,
                  ...(oauthError.error === "invalid_grant"
                    ? { invalidGrant: true as const }
                    : {}),
                  ...(deviceAnswer === undefined ? {} : { deviceAnswer }),
                }),
            ...Option.match(refusal, {
              onNone: () => ({}),
              onSome: (value) => ({ refusal: value }),
            }),
          });
        }
        if (Result.isFailure(decoded))
          return yield* TokenRequestFailed.make({
            reason: "malformed",
            status,
          });
        return { status, answer: decoded.success };
      });

    const tokenRequest = (
      grant:
        | {
            readonly grant_type: "authorization_code";
            readonly code: Redacted.Redacted<string>;
            readonly code_verifier: Redacted.Redacted<string>;
            readonly redirect_uri: string;
          }
        | {
            readonly grant_type: "refresh_token";
            readonly refresh_token: Redacted.Redacted<string>;
          }
        | {
            readonly grant_type: typeof DEVICE_CODE_GRANT_TYPE;
            readonly device_code: Redacted.Redacted<string>;
          },
    ) =>
      Effect.gen(function* () {
        const { status, answer } = yield* answered(
          (client) =>
            client.oauth.token({
              payload: {
                ...grant,
                client_id: OAUTH_CLIENT_ID,
                resource: config.apiAudience,
              },
              responseMode: "response-only",
            }),
          decodeToken,
        );
        if (!usableTokens(answer))
          return yield* TokenRequestFailed.make({
            reason: "malformed",
            status,
          });
        return {
          accessToken: answer.access_token,
          refreshToken: answer.refresh_token,
          idToken: Option.filter(
            Option.fromUndefinedOr(answer.id_token),
            (token) => namesBrowserSession(token),
          ),
          expiresInSeconds: answer.expires_in,
        } satisfies Tokens;
      });

    const authorizeUrl = Effect.fnUntraced(function* ({
      state,
      codeVerifier,
    }: Transaction) {
      const challenge = yield* digest.digest(
        Digest.sha256,
        new TextEncoder().encode(Redacted.value(codeVerifier)),
      );
      return new URL(
        HttpApiClient.urlBuilder(OAuthApi, {
          baseUrl: config.issuer,
        }).oauth.authorize({
          query: {
            response_type: "code",
            client_id: OAUTH_CLIENT_ID,
            redirect_uri: OAUTH_REDIRECT_URI,
            scope: OAUTH_SCOPES.join(" "),
            state,
            code_challenge: Base64Url.encode(challenge),
            code_challenge_method: "S256",
            resource: config.apiAudience,
          },
        }),
      );
    });

    return {
      authorize: Effect.gen(function* () {
        if (!secure) return yield* InsecureIssuer.make({});
        const transaction = {
          issuer: config.issuer,
          clientId: OAUTH_CLIENT_ID,
          state: yield* randomText,
          codeVerifier: yield* Effect.map(randomText, (text) =>
            Redacted.make(text),
          ),
          redirectUri: OAUTH_REDIRECT_URI,
          requestedAt: yield* Clock.currentTimeMillis,
        };
        const url = yield* authorizeUrl(transaction);
        return { url, transaction };
      }),
      authorizeUrl,
      checkCallback: Effect.fnUntraced(function* (transaction, params) {
        if (params.state !== transaction.state)
          return yield* CallbackRejected.make({ reason: "stateMismatch" });
        if (
          transaction.issuer !== config.issuer ||
          transaction.clientId !== OAUTH_CLIENT_ID
        )
          return yield* CallbackRejected.make({
            reason: "transactionMismatch",
          });
        if (params.iss === undefined)
          return yield* CallbackRejected.make({ reason: "missingIssuer" });
        if (params.iss !== config.issuer)
          return yield* CallbackRejected.make({ reason: "issuerMismatch" });
        if (params.error !== undefined)
          return yield* AuthorizationRefused.make({});
        if (params.code === undefined || !isFilled(params.code))
          return yield* CallbackRejected.make({ reason: "missingCode" });
        return params.code;
      }),
      exchangeCode: (grant) =>
        tokenRequest({
          grant_type: "authorization_code",
          code: grant.code,
          redirect_uri: grant.redirectUri,
          code_verifier: grant.codeVerifier,
        }),
      refresh: (refreshToken) =>
        tokenRequest({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
        }),
      requestDeviceCode: Effect.gen(function* () {
        const { status, answer } = yield* answered(
          (client) =>
            client.oauth.deviceCode({
              payload: {
                client_id: OAUTH_CLIENT_ID,
                scope: OAUTH_SCOPES.join(" "),
                resource: config.apiAudience,
              },
              responseMode: "response-only",
            }),
          decodeDeviceCode,
        );
        if (!usableDeviceCode(answer))
          return yield* TokenRequestFailed.make({
            reason: "malformed",
            status,
          });
        return {
          deviceCode: answer.device_code,
          userCode: answer.user_code,
          verificationUri: yield* signInPage(
            config,
            answer.verification_uri,
            status,
          ),
          verificationUriComplete: yield* signInPage(
            config,
            completeUriOf(answer),
            status,
          ),
          expiresInSeconds: answer.expires_in,
          intervalSeconds: answer.interval ?? DEFAULT_POLL_SECONDS,
        } satisfies DeviceCode;
      }),
      reachable: http
        .get(`${config.issuer}/.well-known/openid-configuration`)
        .pipe(
          Effect.flatMap(
            HttpClientResponse.filterStatus((status) => status === 200),
          ),
          Effect.flatMap((response) => decodeDiscovery(response)),
          Effect.map(({ issuer }) => issuer === config.issuer),
          Effect.orElseSucceed(() => false),
        ),
      deviceToken: (deviceCode) =>
        tokenRequest({
          grant_type: DEVICE_CODE_GRANT_TYPE,
          device_code: deviceCode,
        }),
      revoke: (token, { tokenTypeHint }) =>
        Effect.asVoid(
          answered(
            (client) =>
              client.oauth.revoke({
                payload: {
                  client_id: OAUTH_CLIENT_ID,
                  token,
                  token_type_hint: tokenTypeHint,
                },
                responseMode: "response-only",
              }),
            decodeRevoke,
          ),
        ),
    };
  };
});
