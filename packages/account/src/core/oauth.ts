import { Effect, Option, Redacted, Schema } from "effect";
import { Base64Url } from "effect/encoding";
import type { HttpClient } from "effect/http";
import { HttpClientRequest, HttpClientResponse } from "effect/http";

import {
  OAUTH_CLIENT_ID,
  OAUTH_REDIRECT_URI,
  OAUTH_SCOPES,
} from "@zotlit/cloud-contract";

import type { CloudConfig } from "./cloud.ts";
import { TokenFailure } from "./state.ts";

export class TokenRequestFailed extends Schema.TaggedError<
  TokenRequestFailed,
  { readonly brand: unique symbol }
>()("TokenRequestFailed", {
  reason: TokenFailure,
  status: Schema.optionalKey(Schema.Finite),
  oauthError: Schema.optionalKey(Schema.String),
}) {}

const TokenAnswer = Schema.Struct({
  access_token: Schema.NonEmptyString,
  refresh_token: Schema.NonEmptyString,
  token_type: Schema.String.check(
    Schema.makeFilter((type) => type.toLowerCase() === "bearer"),
  ),
  expires_in: Schema.Finite.check(Schema.isGreaterThan(0)),
});

const TokenRefusal = Schema.Struct({ error: Schema.String });
const decodeRefusal = Schema.decodeUnknownOption(TokenRefusal);

export interface Tokens {
  readonly accessToken: Redacted.Redacted;
  readonly refreshToken: Redacted.Redacted;
  readonly expiresInSeconds: number;
}

const randomText = (bytes: number) =>
  Base64Url.encode(crypto.getRandomValues(new Uint8Array(bytes)));

export const newSignIn = Effect.gen(function* () {
  const verifier = randomText(32);
  const digest = yield* Effect.promise(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
  );
  return {
    state: randomText(16),
    verifier,
    challenge: Base64Url.encode(new Uint8Array(digest)),
  };
});

export function authorizeUrl(
  config: CloudConfig,
  { state, challenge }: { readonly state: string; readonly challenge: string },
): string {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: OAUTH_CLIENT_ID,
    redirect_uri: OAUTH_REDIRECT_URI,
    scope: OAUTH_SCOPES.join(" "),
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: config.apiAudience,
  });
  return `${config.issuer}/oauth2/authorize?${query.toString()}`;
}

const tokenRequest = Effect.fnUntraced(function* (
  http: HttpClient.HttpClient,
  config: CloudConfig,
  grant: Readonly<Record<string, string>>,
) {
  const response = yield* http
    .execute(
      HttpClientRequest.post(`${config.issuer}/oauth2/token`).pipe(
        HttpClientRequest.bodyUrlParams({
          client_id: OAUTH_CLIENT_ID,
          resource: config.apiAudience,
          ...grant,
        }),
      ),
    )
    .pipe(
      Effect.mapError(() => TokenRequestFailed.make({ reason: "transport" })),
    );
  const { status } = response;
  if (status < 200 || status >= 300) {
    const body = yield* Effect.option(response.json);
    const refusal = Option.flatMap(body, (json) => decodeRefusal(json));
    return yield* TokenRequestFailed.make(
      Option.match(refusal, {
        onNone: () => ({ reason: "status", status }),
        onSome: ({ error }) => ({
          reason: "refused",
          status,
          oauthError: error,
        }),
      }),
    );
  }
  const answer = yield* HttpClientResponse.schemaBodyJson(TokenAnswer)(
    response,
  ).pipe(
    Effect.mapError(() =>
      TokenRequestFailed.make({ reason: "malformed", status }),
    ),
  );
  return {
    accessToken: Redacted.make(answer.access_token),
    refreshToken: Redacted.make(answer.refresh_token),
    expiresInSeconds: answer.expires_in,
  } satisfies Tokens;
});

export const exchangeCode = (
  http: HttpClient.HttpClient,
  config: CloudConfig,
  { code, verifier }: { readonly code: string; readonly verifier: string },
) =>
  tokenRequest(http, config, {
    grant_type: "authorization_code",
    code,
    redirect_uri: OAUTH_REDIRECT_URI,
    code_verifier: verifier,
  });

export const refreshTokens = (
  http: HttpClient.HttpClient,
  config: CloudConfig,
  refreshToken: Redacted.Redacted,
) =>
  tokenRequest(http, config, {
    grant_type: "refresh_token",
    refresh_token: Redacted.value(refreshToken),
  });
