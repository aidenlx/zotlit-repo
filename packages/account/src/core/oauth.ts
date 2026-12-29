import { Clock, Effect, Option, Redacted, Result, Schema } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { Base64Url } from "effect/encoding";
import { HttpClient, HttpClientResponse } from "effect/http";
import { HttpApiClient } from "effect/http-api";

import type { TokenAnswer } from "@zotlit/cloud-contract";
import {
  OAUTH_CLIENT_ID,
  OAUTH_POST_LOGOUT_REDIRECT_URI,
  OAUTH_REDIRECT_URI,
  OAUTH_SCOPES,
  OAuthApi,
} from "@zotlit/cloud-contract";
import type { CloudConfig } from "@zotlit/device-grant/cloud.ts";
import type {
  DeviceCode,
  TokenRequestFailed,
} from "@zotlit/device-grant/oauth-requests.ts";
import {
  isFilled,
  isSecureIssuer,
  oauthRequests,
} from "@zotlit/device-grant/oauth-requests.ts";

import type { CallbackParams } from "./state.ts";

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

const decodeDiscovery = HttpClientResponse.schemaBodyJson(
  Schema.Struct({ issuer: Schema.String }),
);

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

const decodeRevokeAnswer = HttpApiClient.decodeResponse(OAuthApi, {
  group: "oauth",
  endpoint: "revoke",
});

const decodeRevoke = (response: HttpClientResponse.HttpClientResponse) =>
  response.status >= 200 && response.status < 300
    ? Effect.void
    : decodeRevokeAnswer(response);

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

const sessionTokens = (answer: TokenAnswer): Option.Option<Tokens> =>
  isFilled(answer.access_token) &&
  answer.refresh_token !== undefined &&
  isFilled(answer.refresh_token) &&
  answer.token_type.toLowerCase() === "bearer" &&
  answer.expires_in > 0
    ? Option.some({
        accessToken: answer.access_token,
        refreshToken: answer.refresh_token,
        idToken: Option.filter(
          Option.fromUndefinedOr(answer.id_token),
          (token) => namesBrowserSession(token),
        ),
        expiresInSeconds: answer.expires_in,
      })
    : Option.none();

export const oauthClient = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const requestsFor = yield* oauthRequests;
  const randomText = Effect.map(random.randomBytes(32), (bytes) =>
    Base64Url.encode(bytes),
  );

  return (config: CloudConfig): OAuthClient => {
    const secure = isSecureIssuer(config.issuer);
    const requests = requestsFor(config, {
      clientId: OAUTH_CLIENT_ID,
      scopes: OAUTH_SCOPES,
      tokens: sessionTokens,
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
        requests.token({
          grant_type: "authorization_code",
          code: grant.code,
          redirect_uri: grant.redirectUri,
          code_verifier: grant.codeVerifier,
        }),
      refresh: (refreshToken) =>
        requests.token({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
        }),
      requestDeviceCode: requests.requestDeviceCode,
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
      deviceToken: requests.deviceToken,
      revoke: (token, { tokenTypeHint }) =>
        Effect.asVoid(
          requests.answered(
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
