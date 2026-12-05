import { Clock, DateTime, Effect, Option, Redacted, Schema } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { Base64Url } from "effect/encoding";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import {
  OAUTH_CLIENT_ID,
  OAUTH_REDIRECT_URI,
  OAUTH_SCOPES,
} from "@zotlit/cloud-contract";

import type { CloudConfig } from "./cloud.ts";
import type { CallbackParams } from "./state.ts";
import { TokenFailure } from "./state.ts";

const DEVICE_CODE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";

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
  retryAfterMs: Schema.optionalKey(Schema.Finite),
}) {}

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
>()("AuthorizationRefused", { accessDenied: Schema.Boolean }) {}

export const Transaction = Schema.Struct({
  issuer: Schema.String,
  clientId: Schema.String,
  state: Schema.String,
  codeVerifier: Schema.String,
  redirectUri: Schema.String,
  requestedAt: Schema.Finite,
});
export type Transaction = typeof Transaction.Type;

const TokenAnswer = Schema.Struct({
  access_token: Schema.NonEmptyString,
  refresh_token: Schema.NonEmptyString,
  token_type: Schema.String.check(
    Schema.makeFilter((type) => type.toLowerCase() === "bearer"),
  ),
  expires_in: Schema.Finite.check(Schema.isGreaterThan(0)),
});

const DeviceCodeAnswer = Schema.Struct({
  device_code: Schema.NonEmptyString,
  user_code: Schema.NonEmptyString,
  verification_uri: Schema.NonEmptyString,
  expires_in: Schema.Finite.check(Schema.isGreaterThan(0)),
  interval: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThan(0))),
});

const DEFAULT_POLL_SECONDS = 5;

export interface DeviceCode {
  readonly deviceCode: Redacted.Redacted;
  readonly userCode: string;
  readonly verificationUri: string;
  readonly expiresInSeconds: number;
  readonly intervalSeconds: number;
}

const TokenRefusal = Schema.Struct({ error: Schema.String });
const decodeRefusal = Schema.decodeUnknownOption(TokenRefusal);

export interface Tokens {
  readonly accessToken: Redacted.Redacted;
  readonly refreshToken: Redacted.Redacted;
  readonly expiresInSeconds: number;
}

export interface OAuthClient {
  readonly authorize: Effect.Effect<
    { readonly url: URL; readonly transaction: Transaction },
    InsecureIssuer
  >;
  checkCallback(
    transaction: Transaction,
    params: CallbackParams,
  ): Effect.Effect<string, CallbackRejected | AuthorizationRefused>;
  exchangeCode(options: {
    readonly code: string;
    readonly codeVerifier: string;
    readonly redirectUri: string;
  }): Effect.Effect<Tokens, TokenRequestFailed>;
  refresh(
    refreshToken: Redacted.Redacted,
  ): Effect.Effect<Tokens, TokenRequestFailed>;
  readonly requestDeviceCode: Effect.Effect<DeviceCode, TokenRequestFailed>;
  deviceToken(
    deviceCode: Redacted.Redacted,
  ): Effect.Effect<Tokens, TokenRequestFailed>;
  revoke(
    token: Redacted.Redacted,
    options: { readonly tokenTypeHint: "refresh_token" },
  ): Effect.Effect<void, TokenRequestFailed>;
}

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

function retryAfterOf(
  value: string | undefined,
  now: number,
): number | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  if (/^\d+$/u.test(text)) return Number(text) * 1000;
  return Option.match(DateTime.make(text), {
    onNone: () => undefined,
    onSome: (at) => Math.max(0, DateTime.toEpochMillis(at) - now),
  });
}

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

    const accepted = Effect.fnUntraced(function* (
      url: string,
      params: Readonly<Record<string, string>>,
    ) {
      if (!secure)
        return yield* TokenRequestFailed.make({ reason: "insecure" });
      const response = yield* http
        .execute(
          HttpClientRequest.post(url).pipe(
            HttpClientRequest.bodyUrlParams({
              client_id: OAUTH_CLIENT_ID,
              ...params,
            }),
          ),
        )
        .pipe(
          Effect.mapError(() =>
            TokenRequestFailed.make({ reason: "transport" }),
          ),
        );
      const { status } = response;
      if (status < 200 || status >= 300) {
        const body = yield* Effect.option(response.json);
        const refusal = Option.flatMap(body, (json) => decodeRefusal(json));
        const now = yield* Clock.currentTimeMillis;
        const retryAfterMs =
          status === 429
            ? retryAfterOf(response.headers["retry-after"], now)
            : undefined;
        return yield* TokenRequestFailed.make({
          ...Option.match(refusal, {
            onNone: () => ({ reason: "status" as const, status }),
            onSome: ({ error }) => {
              const deviceAnswer = deviceAnswers.get(error);
              return {
                reason: "refused" as const,
                status,
                ...(error === "invalid_grant"
                  ? { invalidGrant: true as const }
                  : {}),
                ...(deviceAnswer === undefined ? {} : { deviceAnswer }),
              };
            },
          }),
          ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
        });
      }
      return response;
    });

    const tokenRequest = Effect.fnUntraced(function* (
      grant: Readonly<Record<string, string>>,
    ) {
      const response = yield* accepted(`${config.issuer}/oauth2/token`, {
        resource: config.apiAudience,
        ...grant,
      });
      const answer = yield* HttpClientResponse.schemaBodyJson(TokenAnswer)(
        response,
      ).pipe(
        Effect.mapError(() =>
          TokenRequestFailed.make({
            reason: "malformed",
            status: response.status,
          }),
        ),
      );
      return {
        accessToken: Redacted.make(answer.access_token),
        refreshToken: Redacted.make(answer.refresh_token),
        expiresInSeconds: answer.expires_in,
      } satisfies Tokens;
    });

    return {
      authorize: Effect.gen(function* () {
        if (!secure) return yield* InsecureIssuer.make({});
        const state = yield* randomText;
        const codeVerifier = yield* randomText;
        const challenge = yield* digest.digest(
          Digest.sha256,
          new TextEncoder().encode(codeVerifier),
        );
        const url = new URL(`${config.issuer}/oauth2/authorize`);
        for (const [key, value] of [
          ["response_type", "code"],
          ["client_id", OAUTH_CLIENT_ID],
          ["redirect_uri", OAUTH_REDIRECT_URI],
          ["scope", OAUTH_SCOPES.join(" ")],
          ["state", state],
          ["code_challenge", Base64Url.encode(challenge)],
          ["code_challenge_method", "S256"],
          ["resource", config.apiAudience],
        ] as const)
          url.searchParams.append(key, value);
        return {
          url,
          transaction: {
            issuer: config.issuer,
            clientId: OAUTH_CLIENT_ID,
            state,
            codeVerifier,
            redirectUri: OAUTH_REDIRECT_URI,
            requestedAt: yield* Clock.currentTimeMillis,
          },
        };
      }),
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
          return yield* AuthorizationRefused.make({
            accessDenied: params.error === "access_denied",
          });
        if (!params.code)
          return yield* CallbackRejected.make({ reason: "missingCode" });
        return params.code;
      }),
      exchangeCode: ({ code, codeVerifier, redirectUri }) =>
        tokenRequest({
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          code_verifier: codeVerifier,
        }),
      refresh: (refreshToken) =>
        tokenRequest({
          grant_type: "refresh_token",
          refresh_token: Redacted.value(refreshToken),
        }),
      requestDeviceCode: Effect.gen(function* () {
        const response = yield* accepted(`${config.issuer}/device/code`, {
          scope: OAUTH_SCOPES.join(" "),
          resource: config.apiAudience,
        });
        const answer = yield* HttpClientResponse.schemaBodyJson(
          DeviceCodeAnswer,
        )(response).pipe(
          Effect.mapError(() =>
            TokenRequestFailed.make({
              reason: "malformed",
              status: response.status,
            }),
          ),
        );
        return {
          deviceCode: Redacted.make(answer.device_code),
          userCode: answer.user_code,
          verificationUri: answer.verification_uri,
          expiresInSeconds: answer.expires_in,
          intervalSeconds: answer.interval ?? DEFAULT_POLL_SECONDS,
        } satisfies DeviceCode;
      }),
      deviceToken: (deviceCode) =>
        tokenRequest({
          grant_type: DEVICE_CODE_GRANT_TYPE,
          device_code: Redacted.value(deviceCode),
        }),
      revoke: (token, { tokenTypeHint }) =>
        Effect.asVoid(
          accepted(`${config.issuer}/oauth2/revoke`, {
            token: Redacted.value(token),
            token_type_hint: tokenTypeHint,
          }),
        ),
    };
  };
});
