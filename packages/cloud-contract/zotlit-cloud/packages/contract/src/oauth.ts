import { Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiSchema,
} from "effect/http-api";

export const OAUTH_CLIENT_ID = "zotlit-obsidian";

export const OAUTH_CLIENT_NAME = "ZotLit for Obsidian";

export const OAUTH_REDIRECT_URI = "obsidian://zotlit-auth/callback";

export const OAUTH_POST_LOGOUT_REDIRECT_URI =
  "obsidian://zotlit-auth/signed-out";

export const OAUTH_SCOPES = [
  "openid",
  "profile",
  "email",
  "offline_access",
] as const;

export const ZOTERO_CLIENT_ID = "zotlit-zotero";

export const ZOTERO_CLIENT_NAME = "ZotLit for Zotero";

export const WEBDAV_SCOPE = "webdav";

// The add-on signs in with the device grant only to make a WebDAV credential
// for Zotero. It asks for no offline_access: its sign-in ends with its access
// token, so it holds no refresh token that the vault sign-ins share.
export const ZOTERO_SCOPES = [WEBDAV_SCOPE] as const;

export const LIBRARY_READ_SCOPE = "library_read";

export const MCP_SCOPES = [LIBRARY_READ_SCOPE, "offline_access"] as const;

export const MCP_LOCAL_CLIENT_ID = "zotlit-mcp-local";

export const MCP_LOCAL_CLIENT_NAME = "Local MCP client";

// The provider takes any port for a loopback redirect address (RFC 8252,
// section 7.3).
export const MCP_LOCAL_REDIRECT_URIS = [
  "http://localhost/callback",
  "http://127.0.0.1/callback",
  "http://localhost/oauth/callback",
] as const;

export type OAuthScope =
  | (typeof OAUTH_SCOPES)[number]
  | (typeof ZOTERO_SCOPES)[number]
  | (typeof MCP_SCOPES)[number];

// Each OAuth client of ZotLit Cloud and the scopes that it may hold. The api
// refuses a token of any other client, and reads from a token only the scopes
// that its client may hold.
export const OAUTH_CLIENTS = {
  [OAUTH_CLIENT_ID]: { name: OAUTH_CLIENT_NAME, scopes: OAUTH_SCOPES },
  [ZOTERO_CLIENT_ID]: { name: ZOTERO_CLIENT_NAME, scopes: ZOTERO_SCOPES },
} as const satisfies Record<
  string,
  { readonly name: string; readonly scopes: readonly OAuthScope[] }
>;

export type OAuthClientId = keyof typeof OAUTH_CLIENTS;

export const isOAuthClientId = (id: unknown): id is OAuthClientId =>
  typeof id === "string" && Object.hasOwn(OAUTH_CLIENTS, id);

export const DEVICE_CODE_GRANT_TYPE =
  "urn:ietf:params:oauth:grant-type:device_code";

export class OAuthError extends Schema.Error<
  OAuthError,
  { readonly brand: unique symbol }
>("OAuthError")({
  error: Schema.String,
  error_description: Schema.optionalKey(Schema.String),
}) {}

export class OAuthRateLimited extends Schema.Error<
  OAuthRateLimited,
  { readonly brand: unique symbol }
>("OAuthRateLimited")({ message: Schema.String }) {}

const oauthErrors = [
  OAuthError.pipe(HttpApiSchema.status(400)),
  OAuthError.pipe(HttpApiSchema.status(401)),
  OAuthRateLimited.pipe(HttpApiSchema.status(429)),
];

export const AuthorizeQuery = Schema.Struct({
  response_type: Schema.Literal("code"),
  client_id: Schema.String,
  redirect_uri: Schema.String,
  scope: Schema.String,
  state: Schema.String,
  code_challenge: Schema.String,
  code_challenge_method: Schema.Literal("S256"),
  resource: Schema.optionalKey(Schema.String),
  prompt: Schema.optionalKey(Schema.String),
});
export type AuthorizeQuery = typeof AuthorizeQuery.Type;

export const AuthorizationCodeGrant = Schema.Struct({
  grant_type: Schema.Literal("authorization_code"),
  client_id: Schema.String,
  code: Schema.RedactedFromValue(Schema.String),
  code_verifier: Schema.RedactedFromValue(Schema.String),
  redirect_uri: Schema.String,
  resource: Schema.optionalKey(Schema.String),
});

export const RefreshTokenGrant = Schema.Struct({
  grant_type: Schema.Literal("refresh_token"),
  client_id: Schema.String,
  refresh_token: Schema.RedactedFromValue(Schema.String),
  resource: Schema.optionalKey(Schema.String),
});

export const DeviceCodeGrant = Schema.Struct({
  grant_type: Schema.Literal(DEVICE_CODE_GRANT_TYPE),
  client_id: Schema.String,
  device_code: Schema.RedactedFromValue(Schema.String),
  resource: Schema.optionalKey(Schema.String),
});

export const TokenGrant = Schema.Union([
  AuthorizationCodeGrant,
  RefreshTokenGrant,
  DeviceCodeGrant,
]);
export type TokenGrant = typeof TokenGrant.Type;

export const TokenAnswer = Schema.Struct({
  access_token: Schema.RedactedFromValue(Schema.String),
  token_type: Schema.String,
  expires_in: Schema.Finite,
  expires_at: Schema.optionalKey(Schema.Finite),
  refresh_token: Schema.optionalKey(Schema.RedactedFromValue(Schema.String)),
  id_token: Schema.optionalKey(Schema.RedactedFromValue(Schema.String)),
  scope: Schema.optionalKey(Schema.String),
});
export type TokenAnswer = typeof TokenAnswer.Type;

export const Revocation = Schema.Struct({
  client_id: Schema.optionalKey(Schema.String),
  token: Schema.RedactedFromValue(Schema.String),
  token_type_hint: Schema.optionalKey(
    Schema.Literals(["access_token", "refresh_token"]),
  ),
});
export type Revocation = typeof Revocation.Type;

export const DeviceCodeRequest = Schema.Struct({
  client_id: Schema.String,
  scope: Schema.optionalKey(Schema.String),
  resource: Schema.optionalKey(Schema.String),
});
export type DeviceCodeRequest = typeof DeviceCodeRequest.Type;

export const DeviceCodeAnswer = Schema.Struct({
  device_code: Schema.RedactedFromValue(Schema.String),
  user_code: Schema.String,
  verification_uri: Schema.String,
  verification_uri_complete: Schema.optionalKey(Schema.String),
  expires_in: Schema.Finite,
  interval: Schema.optionalKey(Schema.Finite),
});
export type DeviceCodeAnswer = typeof DeviceCodeAnswer.Type;

export class OAuthGroup extends HttpApiGroup.make("oauth")
  .add(
    HttpApiEndpoint.get("authorize", "/oauth2/authorize", {
      query: AuthorizeQuery,
      success: HttpApiSchema.Empty(302),
    }),
  )
  .add(
    HttpApiEndpoint.post("token", "/oauth2/token", {
      payload: TokenGrant.pipe(HttpApiSchema.asFormUrlEncoded()),
      success: TokenAnswer,
      error: oauthErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("revoke", "/oauth2/revoke", {
      payload: Revocation.pipe(HttpApiSchema.asFormUrlEncoded()),
      success: HttpApiSchema.Empty(200),
      error: oauthErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("deviceCode", "/device/code", {
      payload: DeviceCodeRequest.pipe(HttpApiSchema.asFormUrlEncoded()),
      success: DeviceCodeAnswer,
      error: oauthErrors,
    }),
  ) {}

export class OAuthApi extends HttpApi.make("zotlit-oauth").add(OAuthGroup) {}
