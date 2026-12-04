import type { MemoryDB } from "@better-auth/memory-adapter";
import { memoryAdapter } from "@better-auth/memory-adapter";
import {
  oauthDeviceAuthorization,
  oauthProvider,
  oauthProviderAuthServerMetadata,
} from "@better-auth/oauth-provider";
import { betterAuth } from "better-auth";
import type { VerifyAccessTokenRequestOptions } from "better-auth/oauth2";
import { jwt } from "better-auth/plugins";
import { randomBytes } from "node:crypto";

import {
  OAUTH_CLIENT_ID,
  OAUTH_CLIENT_NAME,
  OAUTH_REDIRECT_URI,
  OAUTH_SCOPES,
} from "@zotlit/cloud-contract";
import type { Account } from "@zotlit/cloud-contract";

import type { CorsRule } from "./cors.ts";

export const AUTH_PATH = "/api/auth";
export const SIGN_IN_PATH = "/sign-in";
export const CONSENT_PATH = "/consent";
const METADATA_PATH = `/.well-known/oauth-authorization-server${AUTH_PATH}`;
export const ACCOUNT_CORS: CorsRule = {
  routes: [
    { method: "POST", path: `${AUTH_PATH}/oauth2/token` },
    { method: "POST", path: `${AUTH_PATH}/oauth2/revoke` },
    { method: "GET", path: METADATA_PATH },
    { method: "GET", path: `${AUTH_PATH}/.well-known/openid-configuration` },
    { method: "GET", path: `${AUTH_PATH}/jwks` },
  ],
  allowedHeaders: ["content-type"],
  rejectCookies: true,
};
const ACCESS_TOKEN_SECONDS = 15 * 60;
const API_RESOURCE_ID = "zotlit-api";
const DEVICE_CODE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

export type KeySetFetch = NonNullable<
  VerifyAccessTokenRequestOptions["jwksFetch"]
>;

export interface NewAccount {
  readonly email: string;
  readonly password: string;
  readonly name?: string;
}

export async function startAuth(accountOrigin: string, apiAudience: string) {
  const db: MemoryDB = {};
  const auth = betterAuth({
    appName: "ZotLit",
    baseURL: accountOrigin,
    secret: randomBytes(32).toString("base64url"),
    database: memoryAdapter(db),
    emailAndPassword: { enabled: true, disableSignUp: true },
    telemetry: { enabled: false },
    disabledPaths: ["/token"],
    rateLimit: { enabled: false },
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      oauthProvider({
        clientPrivileges: () => false,
        advertisedMetadata: { token_endpoint_auth_methods_supported: ["none"] },
        allowPublicClientPrelogin: true,
        loginPage: SIGN_IN_PATH,
        consentPage: CONSENT_PATH,
        cachedTrustedClients: new Set([OAUTH_CLIENT_ID]),
        accessTokenExpiresIn: ACCESS_TOKEN_SECONDS,
      }),
      oauthDeviceAuthorization(),
    ],
  });
  const context = await auth.$context;
  for (const table of Object.values(context.tables)) db[table.modelName] ??= [];

  await context.adapter.create({
    model: "oauthClient",
    forceAllowId: true,
    data: {
      id: OAUTH_CLIENT_ID,
      clientId: OAUTH_CLIENT_ID,
      name: OAUTH_CLIENT_NAME,
      redirectUris: [OAUTH_REDIRECT_URI],
      scopes: [...OAUTH_SCOPES],
      tokenEndpointAuthMethod: "none",
      applicationType: "native",
      grantTypes: ["authorization_code", "refresh_token", DEVICE_CODE_GRANT],
      responseTypes: ["code"],
      requirePKCE: true,
      skipConsent: false,
      disabled: false,
      clientCredentialsScopes: [],
      dpopBoundAccessTokens: false,
    },
  });
  await context.adapter.create({
    model: "oauthResource",
    forceAllowId: true,
    data: {
      id: API_RESOURCE_ID,
      identifier: apiAudience,
      name: "ZotLit Cloud API",
      dpopBoundAccessTokensRequired: false,
      disabled: false,
      policyVersion: 1,
    },
  });
  await context.adapter.create({
    model: "oauthClientResource",
    forceAllowId: true,
    data: {
      id: `${OAUTH_CLIENT_ID}:${API_RESOURCE_ID}`,
      clientId: OAUTH_CLIENT_ID,
      resourceId: apiAudience,
    },
  });

  const metadata = oauthProviderAuthServerMetadata(auth);

  return {
    issuer: `${accountOrigin}${AUTH_PATH}`,
    handler: (request: Request): Promise<Response> =>
      new URL(request.url).pathname === METADATA_PATH
        ? metadata(request)
        : auth.handler(request),
    keySet: (() => auth.api.getJwks()) satisfies KeySetFetch,
    createAccount: async ({
      email,
      password,
      name = email,
    }: NewAccount): Promise<Account> => {
      const user = await context.internalAdapter.createUser(
        {
          email,
          name,
          emailVerified: true,
        },
        { method: "admin" },
      );
      await context.internalAdapter.linkAccount({
        userId: user.id,
        accountId: user.id,
        providerId: "credential",
        password: await context.password.hash(password),
      });
      return { id: user.id, email: user.email, name: user.name };
    },
  };
}
