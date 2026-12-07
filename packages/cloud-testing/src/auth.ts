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
import { DateTime } from "effect";
import { randomBytes } from "node:crypto";

import {
  OAUTH_CLIENT_ID,
  OAUTH_CLIENT_NAME,
  OAUTH_POST_LOGOUT_REDIRECT_URI,
  OAUTH_REDIRECT_URI,
  OAUTH_SCOPES,
} from "@zotlit/cloud-contract";
import type { Account } from "@zotlit/cloud-contract";

import type { CorsRule } from "./cors.ts";

export const AUTH_PATH = "/api/auth";
export const SIGN_IN_PATH = "/sign-in";
export const CONSENT_PATH = "/consent";
const DEVICE_PATH = "/device";
const METADATA_PATH = `/.well-known/oauth-authorization-server${AUTH_PATH}`;
export const ACCOUNT_CORS: CorsRule = {
  routes: [
    { method: "POST", path: `${AUTH_PATH}/oauth2/token` },
    { method: "POST", path: `${AUTH_PATH}/oauth2/revoke` },
    { method: "GET", path: METADATA_PATH },
    { method: "GET", path: `${AUTH_PATH}/.well-known/openid-configuration` },
    { method: "GET", path: `${AUTH_PATH}/jwks` },
    { method: "POST", path: `${AUTH_PATH}/device/code` },
  ],
  allowedHeaders: ["content-type"],
  rejectCookies: true,
};
const ACCESS_TOKEN_SECONDS = 15 * 60;
const REFRESH_REUSE_SECONDS = 60;
const API_RESOURCE_ID = "zotlit-api";
const DEVICE_CODE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const DEVICE_CODE_LIMIT = { window: 600, max: 5 };

export type KeySetFetch = NonNullable<
  VerifyAccessTokenRequestOptions["jwksFetch"]
>;

export interface NewAccount {
  readonly email: string;
  readonly password: string;
  readonly name?: string;
}

function fixedWindows() {
  const windows = new Map<string, { count: number; endsAt: number }>();
  return async (
    key: string,
    { window, max }: { window: number; max: number },
  ) => {
    const now = Temporal.Now.instant().epochMilliseconds;
    const held = windows.get(key);
    const current =
      held !== undefined && now < held.endsAt
        ? held
        : { count: 0, endsAt: now + window * 1000 };
    current.count += 1;
    windows.set(key, current);
    return current.count <= max
      ? { allowed: true, retryAfter: null }
      : {
          allowed: false,
          retryAfter: Math.max(1, Math.ceil((current.endsAt - now) / 1000)),
        };
  };
}

function withRetryAfter(response: Response): Response {
  const wait = response.headers.get("x-retry-after");
  if (response.status !== 429 || wait === null) return response;
  const headers = new Headers(response.headers);
  headers.set("retry-after", wait);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export async function startAuth(
  accountOrigin: string,
  apiAudience: string,
  code: { readonly intervalSeconds: number; readonly lifetimeSeconds: number },
) {
  const db: MemoryDB = {};
  const auth = betterAuth({
    appName: "ZotLit",
    baseURL: accountOrigin,
    secret: randomBytes(32).toString("base64url"),
    database: memoryAdapter(db),
    emailAndPassword: { enabled: true, disableSignUp: true },
    telemetry: { enabled: false },
    disabledPaths: ["/token", "/device/token"],
    rateLimit: {
      enabled: true,
      customRules: {
        "/device": DEVICE_CODE_LIMIT,
        "/device/approve": DEVICE_CODE_LIMIT,
        "/device/deny": DEVICE_CODE_LIMIT,
        "/**": false,
      },
      customStorage: { consume: fixedWindows() },
    },
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      oauthProvider({
        clientPrivileges: () => false,
        advertisedMetadata: { token_endpoint_auth_methods_supported: ["none"] },
        allowPublicClientPrelogin: true,
        loginPage: SIGN_IN_PATH,
        consentPage: CONSENT_PATH,
        cachedTrustedClients: new Set([OAUTH_CLIENT_ID]),
        refreshTokenReuseInterval: REFRESH_REUSE_SECONDS,
        accessTokenExpiresIn: ACCESS_TOKEN_SECONDS,
      }),
      oauthDeviceAuthorization({
        verificationUri: DEVICE_PATH,
        expiresIn: `${code.lifetimeSeconds}s`,
        interval: `${code.intervalSeconds}s`,
      }),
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
      postLogoutRedirectUris: [OAUTH_POST_LOGOUT_REDIRECT_URI],
      enableEndSession: true,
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
        : auth.handler(request).then(withRetryAfter),
    keySet: (() => auth.api.getJwks()) satisfies KeySetFetch,
    endSignIns: async (userId: string): Promise<number> => {
      const endedAt = Math.floor(
        Temporal.Now.instant().epochMilliseconds / 1000,
      );
      for (const model of ["oauthAccessToken", "oauthRefreshToken"])
        await context.adapter.deleteMany({
          model,
          where: [{ field: "userId", value: userId }],
        });
      return endedAt;
    },
    endRefreshReuse: async (): Promise<void> => {
      await context.adapter.updateMany({
        model: "oauthRefreshToken",
        where: [],
        update: {
          rotationReplayExpiresAt: DateTime.toDateUtc(
            DateTime.subtract(DateTime.nowUnsafe(), { seconds: 1 }),
          ),
        },
      });
    },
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
