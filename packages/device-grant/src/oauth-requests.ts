import { Effect, Option, Redacted, Result, Schema } from "effect";
import type { HttpClientError, HttpClientResponse } from "effect/http";
import { HttpClient } from "effect/http";
import { HttpApiClient } from "effect/http-api";

import type {
  DeviceCodeAnswer,
  OAuthRateLimited,
  TokenAnswer,
} from "@zotlit/cloud-contract";
import {
  DEVICE_CODE_GRANT_TYPE,
  OAuthApi,
  OAuthError,
  SignInEnd,
} from "@zotlit/cloud-contract";

import type { AccountPage, CloudConfig } from "./cloud.ts";
import { accountPage } from "./cloud.ts";
import { Refusal, refusalOf } from "./refusal.ts";

export const TokenFailure = Schema.Literals([
  "transport",
  "refused",
  "status",
  "malformed",
  "insecure",
]);
export type TokenFailure = typeof TokenFailure.Type;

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
  signInEnd: Schema.optionalKey(SignInEnd),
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

const DEFAULT_POLL_SECONDS = 5;

export interface DeviceCode {
  readonly deviceCode: Redacted.Redacted;
  readonly userCode: string;
  readonly verificationUri: AccountPage;
  readonly verificationUriComplete: AccountPage;
  readonly expiresInSeconds: number;
  readonly intervalSeconds: number;
}

export interface GrantClient<T> {
  readonly clientId: string;
  readonly scopes: ReadonlyArray<string>;
  readonly tokens: (answer: TokenAnswer) => Option.Option<T>;
}

export type TokenGrant =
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
    };

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

export type OAuthApiClient = HttpApiClient.ForApi<typeof OAuthApi>;

type AnswerDecodeError =
  | OAuthError
  | OAuthRateLimited
  | HttpClientError.HttpClientError
  | Schema.SchemaError;

const isOAuthError = Schema.is(OAuthError);
const isSignInEnd = Schema.is(SignInEnd);

const decodeToken = HttpApiClient.decodeResponse(OAuthApi, {
  group: "oauth",
  endpoint: "token",
});
const decodeDeviceCode = HttpApiClient.decodeResponse(OAuthApi, {
  group: "oauth",
  endpoint: "deviceCode",
});

export const isFilled = (
  value: Redacted.Redacted<string> | string | undefined,
) =>
  value !== undefined &&
  (typeof value === "string" ? value : Redacted.value(value)) !== "";

const isPositive = (value: number | undefined) =>
  value === undefined || value > 0;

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

export const oauthRequests = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;

  return <T>(config: CloudConfig, client: GrantClient<T>) => {
    const secure = isSecureIssuer(config.issuer);

    const answered = <A>(
      send: (
        api: OAuthApiClient,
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
        const api = yield* HttpApiClient.makeWith(OAuthApi, {
          httpClient: http,
          baseUrl: config.issuer,
        });
        const response = yield* send(api).pipe(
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
                  ...(isSignInEnd(oauthError.sign_in_end)
                    ? { signInEnd: oauthError.sign_in_end }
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

    const token = (grant: TokenGrant) =>
      Effect.gen(function* () {
        const { status, answer } = yield* answered(
          (api) =>
            api.oauth.token({
              payload: {
                ...grant,
                client_id: client.clientId,
                resource: config.apiAudience,
              },
              responseMode: "response-only",
            }),
          decodeToken,
        );
        const tokens = client.tokens(answer);
        if (Option.isNone(tokens))
          return yield* TokenRequestFailed.make({
            reason: "malformed",
            status,
          });
        return tokens.value;
      });

    return {
      answered,
      token,
      requestDeviceCode: Effect.gen(function* () {
        const { status, answer } = yield* answered(
          (api) =>
            api.oauth.deviceCode({
              payload: {
                client_id: client.clientId,
                scope: client.scopes.join(" "),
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
      deviceToken: (deviceCode: Redacted.Redacted<string>) =>
        token({ grant_type: DEVICE_CODE_GRANT_TYPE, device_code: deviceCode }),
    };
  };
});
