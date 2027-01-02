import type { MemoryDB } from "@better-auth/memory-adapter";
import { memoryAdapter } from "@better-auth/memory-adapter";
import {
  getOAuthProviderApi,
  oauthDeviceAuthorization,
  oauthProvider,
  oauthProviderAuthServerMetadata,
} from "@better-auth/oauth-provider";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import type { VerifyAccessTokenRequestOptions } from "better-auth/oauth2";
import { jwt } from "better-auth/plugins";
import { DateTime, Option, Schema } from "effect";
import { randomBytes, randomUUID } from "node:crypto";

import type { SignInEnd } from "@zotlit/cloud-contract";
import {
  ACCESS_TOKEN_SECONDS,
  OAUTH_CLIENT_ID,
  OAUTH_CLIENT_NAME,
  OAUTH_POST_LOGOUT_REDIRECT_URI,
  OAUTH_REDIRECT_URI,
  OAUTH_SCOPES,
  REFRESH_REUSE_SECONDS,
  ZOTERO_CLIENT_ID,
  ZOTERO_CLIENT_NAME,
  ZOTERO_SCOPES,
} from "@zotlit/cloud-contract";

import type { StandInAccount as Account } from "./api.ts";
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
  exposedHeaders: ["Retry-After"],
  rejectCookies: true,
};
const ZOTLIT_API_AUDIENCE = "zotlit-api";
const DEVICE_CODE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const DEVICE_CODE_LIMIT = { window: 600, max: 5 };

const FAMILY_CLAIM = "family";

const issueGrant = Schema.decodeUnknownOption(
  Schema.Struct({
    grant_type: Schema.Literals(["authorization_code", DEVICE_CODE_GRANT]),
  }),
);

const issuedRefresh = Schema.decodeUnknownOption(
  Schema.Struct({ refresh_token: Schema.String }),
);

const refreshGrant = Schema.decodeUnknownOption(
  Schema.Struct({
    grant_type: Schema.Literal("refresh_token"),
    refresh_token: Schema.String,
  }),
);

const revokeRequest = Schema.decodeUnknownOption(
  Schema.Struct({
    client_id: Schema.String,
    token: Schema.String,
  }),
);

interface PresentedRefresh {
  readonly id: string;
  readonly token: string;
  readonly userId: string;
  readonly clientId?: string | null;
  readonly revoked?: DateTime.DateTime.Input | null;
  readonly rotatedAt?: DateTime.DateTime.Input | null;
  readonly rotationReplayExpiresAt?: DateTime.DateTime.Input | null;
}

const isReuse = (row: PresentedRefresh, now: number) =>
  Option.isSome(Option.fromNullishOr(row.revoked)) &&
  !Option.exists(
    Option.flatMap(
      Option.fromNullishOr(row.rotationReplayExpiresAt),
      DateTime.make,
    ),
    (end) => DateTime.toEpochMillis(end) >= now,
  );

interface FamilyIssue {
  family: string | undefined;
  presented: string | undefined;
}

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
  const ended = new Map<string, number>();
  const familiesEnded = new Map<string, number>();
  const signInEnds = new Map<string, SignInEnd>();
  const familyOfRow = new Map<string, string>();
  const successorOfRow = new Map<string, string>();
  const issues = new WeakMap<Request, FamilyIssue>();
  const issueOf = (request: Request | undefined): FamilyIssue => {
    const issue = (request && issues.get(request)) ?? {
      family: undefined,
      presented: undefined,
    };
    if (request) issues.set(request, issue);
    return issue;
  };
  const nowSecond = () =>
    Math.floor(Temporal.Now.instant().epochMilliseconds / 1000);
  const refusedRefresh = (end?: SignInEnd) =>
    new APIError("BAD_REQUEST", {
      error_description: "invalid refresh token",
      error: "invalid_grant",
      ...(end !== undefined && { sign_in_end: end }),
    });
  const keepSignInEnds = async (
    end: SignInEnd,
    ended: (row: PresentedRefresh) => boolean,
  ) => {
    const { adapter } = await auth.$context;
    for (const row of await adapter.findMany<PresentedRefresh>({
      model: "oauthRefreshToken",
    }))
      if (ended(row)) signInEnds.set(row.token, end);
  };
  const endFamily = async (familyId: string) => {
    const { adapter } = await auth.$context;
    await keepSignInEnds("reuse", ({ id }) => familyOfRow.get(id) === familyId);
    for (const [rowId, family] of familyOfRow)
      if (family === familyId)
        await adapter.delete({
          model: "oauthRefreshToken",
          where: [{ field: "id", value: rowId }],
        });
    familiesEnded.set(familyId, nowSecond());
  };
  const endReused = (row: PresentedRefresh) => {
    const family = familyOfRow.get(row.id);
    return family === undefined ? endSignIns(row.userId) : endFamily(family);
  };
  const endSignIns = async (
    userId: string,
    end: SignInEnd = "signed-out",
  ): Promise<number> => {
    const { adapter } = await auth.$context;
    const endedAt = nowSecond();
    await keepSignInEnds(end, (row) => row.userId === userId);
    for (const model of ["oauthAccessToken", "oauthRefreshToken"])
      await adapter.deleteMany({
        model,
        where: [{ field: "userId", value: userId }],
      });
    await adapter.deleteMany({
      model: "deviceCode",
      where: [
        { field: "userId", value: userId },
        { field: "status", value: "approved" },
      ],
    });
    ended.set(userId, endedAt);
    return endedAt;
  };
  const provider = {
    clientPrivileges: () => false,
    advertisedMetadata: { token_endpoint_auth_methods_supported: ["none"] },
    allowPublicClientPrelogin: true,
    loginPage: SIGN_IN_PATH,
    consentPage: CONSENT_PATH,
    cachedTrustedClients: new Set([OAUTH_CLIENT_ID]),
    refreshTokenReuseInterval: REFRESH_REUSE_SECONDS,
    accessTokenExpiresIn: ACCESS_TOKEN_SECONDS,
    extensions: [
      {
        claims: {
          accessToken: ({ ctx }) => {
            const { family } = issueOf(ctx.request);
            return family === undefined ? {} : { [FAMILY_CLAIM]: family };
          },
        },
      },
    ],
  } satisfies Parameters<typeof oauthProvider>[0];
  const storedRefreshOf = async (
    ctx: Parameters<Parameters<typeof createAuthMiddleware>[0]>[0],
    token: string,
  ) =>
    ctx.context.adapter.findOne<PresentedRefresh>({
      model: "oauthRefreshToken",
      where: [
        {
          field: "token",
          value: await getOAuthProviderApi(ctx, provider).hashToken(
            token,
            "refresh_token",
          ),
        },
      ],
    });
  const reopenUnused = async (
    ctx: Parameters<Parameters<typeof createAuthMiddleware>[0]>[0],
    { id }: PresentedRefresh,
  ) => {
    const successorId = successorOfRow.get(id);
    if (successorId === undefined) return false;
    const { adapter } = ctx.context;
    const successor = await adapter.findOne<PresentedRefresh>({
      model: "oauthRefreshToken",
      where: [{ field: "id", value: successorId }],
    });
    if (
      successor === null ||
      Option.isSome(Option.fromNullishOr(successor.revoked))
    )
      return false;
    await adapter.update({
      model: "oauthRefreshToken",
      where: [{ field: "id", value: id }],
      update: {
        rotationReplayExpiresAt: DateTime.toDateUtc(
          DateTime.add(DateTime.nowUnsafe(), {
            seconds: REFRESH_REUSE_SECONDS,
          }),
        ),
      },
    });
    return true;
  };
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
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === "/oauth2/token") {
          const issue = issueOf(ctx.request);
          if (Option.isSome(issueGrant(ctx.body))) {
            issue.family = randomUUID();
            return;
          }
          const grant = refreshGrant(ctx.body);
          if (Option.isNone(grant)) return;
          const stored = await getOAuthProviderApi(ctx, provider).hashToken(
            grant.value.refresh_token,
            "refresh_token",
          );
          if (signInEnds.has(stored))
            throw refusedRefresh(signInEnds.get(stored));
          const row = await storedRefreshOf(ctx, grant.value.refresh_token);
          if (row === null) return;
          issue.family = familyOfRow.get(row.id) ?? row.id;
          issue.presented = row.id;
          if (await reopenUnused(ctx, row)) return;
          if (!isReuse(row, Temporal.Now.instant().epochMilliseconds)) return;
          await endReused(row);
          throw refusedRefresh("reuse");
        }
        if (ctx.path !== "/oauth2/revoke") return;
        const presented = revokeRequest(ctx.body);
        if (Option.isNone(presented)) return;
        const row = await storedRefreshOf(ctx, presented.value.token);
        if (
          row !== null &&
          Option.isSome(Option.fromNullishOr(row.revoked)) &&
          Option.isSome(Option.fromNullishOr(row.rotatedAt)) &&
          row.clientId === presented.value.client_id
        )
          await endReused(row);
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/oauth2/token") return;
        const { family, presented } = issueOf(ctx.request);
        const issued = issuedRefresh(ctx.context.returned);
        if (family === undefined || Option.isNone(issued)) return;
        const { adapter } = ctx.context;
        const row = await storedRefreshOf(ctx, issued.value.refresh_token);
        if (row === null) return;
        const kept =
          presented === undefined ||
          (await adapter.findOne({
            model: "oauthRefreshToken",
            where: [{ field: "id", value: presented }],
          })) !== null;
        if (!kept) {
          await adapter.delete({
            model: "oauthRefreshToken",
            where: [{ field: "id", value: row.id }],
          });
          throw refusedRefresh();
        }
        familyOfRow.set(row.id, family);
        if (presented !== undefined) successorOfRow.set(presented, row.id);
      }),
    },
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      oauthProvider(provider),
      oauthDeviceAuthorization({
        verificationUri: DEVICE_PATH,
        expiresIn: `${code.lifetimeSeconds}s`,
        interval: `${code.intervalSeconds}s`,
      }),
    ],
  });
  const context = await auth.$context;
  for (const table of Object.values(context.tables)) db[table.modelName] ??= [];

  const publicClient = {
    tokenEndpointAuthMethod: "none",
    applicationType: "native",
    requirePKCE: true,
    skipConsent: false,
    disabled: false,
    clientCredentialsScopes: [],
    dpopBoundAccessTokens: false,
  };
  const clients = [
    {
      ...publicClient,
      id: OAUTH_CLIENT_ID,
      clientId: OAUTH_CLIENT_ID,
      name: OAUTH_CLIENT_NAME,
      redirectUris: [OAUTH_REDIRECT_URI],
      postLogoutRedirectUris: [OAUTH_POST_LOGOUT_REDIRECT_URI],
      enableEndSession: true,
      scopes: [...OAUTH_SCOPES],
      grantTypes: ["authorization_code", "refresh_token", DEVICE_CODE_GRANT],
      responseTypes: ["code"],
    },
    {
      ...publicClient,
      id: ZOTERO_CLIENT_ID,
      clientId: ZOTERO_CLIENT_ID,
      name: ZOTERO_CLIENT_NAME,
      redirectUris: [],
      scopes: [...ZOTERO_SCOPES],
      grantTypes: [DEVICE_CODE_GRANT],
    },
  ];
  for (const data of clients)
    await context.adapter.create({
      model: "oauthClient",
      forceAllowId: true,
      data,
    });
  await context.adapter.create({
    model: "oauthResource",
    forceAllowId: true,
    data: {
      id: ZOTLIT_API_AUDIENCE,
      identifier: apiAudience,
      name: "ZotLit Cloud API",
      dpopBoundAccessTokensRequired: false,
      disabled: false,
      policyVersion: 1,
    },
  });
  for (const { clientId } of clients)
    await context.adapter.create({
      model: "oauthClientResource",
      forceAllowId: true,
      data: {
        id: `${clientId}:${ZOTLIT_API_AUDIENCE}`,
        clientId,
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
    endedAt: (userId: string): number | undefined => ended.get(userId),
    familyEndedAt: (familyId: string): number | undefined =>
      familiesEnded.get(familyId),
    endSignIns,
    expireRotatedRefresh: async (): Promise<void> => {
      const past = DateTime.toDateUtc(
        DateTime.subtract(DateTime.nowUnsafe(), { seconds: 1 }),
      );
      for (const row of await context.adapter.findMany<PresentedRefresh>({
        model: "oauthRefreshToken",
      }))
        if (Option.isSome(Option.fromNullishOr(row.rotatedAt)))
          await context.adapter.update({
            model: "oauthRefreshToken",
            where: [{ field: "id", value: row.id }],
            update: { expiresAt: past, rotationReplayExpiresAt: past },
          });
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
