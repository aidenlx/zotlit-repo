import { isAPIError } from "better-auth/api";
import { verifyAccessTokenRequest } from "better-auth/oauth2";
import { Effect, Layer, Option, Redacted } from "effect";
import { HttpRouter, HttpServer, HttpServerRequest } from "effect/http";
import { HttpApi } from "effect/http-api";

import {
  CLIENT_VERSION_HEADER,
  CLOCK_TOLERANCE_SECONDS,
  isOAuthClientId,
  ServiceUnavailable,
  ZotlitApi,
} from "@zotlit/cloud-contract";
import { layerFake } from "@zotlit/cloud-testing/fake";
import type {
  FakeAccount,
  FakeFile,
  FakeLibrary,
  FakeOptions,
  FakeZoteroConnection,
} from "@zotlit/cloud-testing/fake";

import type { KeySetFetch } from "./auth.ts";
import type { CorsRule } from "./cors.ts";

const apiRoutes: { method: string; path: string }[] = [];
HttpApi.reflect(ZotlitApi, {
  onGroup: () => undefined,
  onEndpoint: ({ endpoint: { method, path } }) => {
    apiRoutes.push({ method, path });
  },
});

export const API_CORS: CorsRule = {
  routes: apiRoutes,
  allowedHeaders: ["authorization", "content-type", CLIENT_VERSION_HEADER],
  exposedHeaders: ["Request-Id", "Retry-After", "WWW-Authenticate"],
};

const BEARER = "Bearer ";
const ACCESS_TOKEN_TYPE = "at+jwt";

const RETRY_AFTER_SECONDS = 30;

export type StandInAccount = FakeAccount["account"];

export type PlanState = Pick<FakeAccount, "planUntil">;

export interface AccountRefusal {
  readonly status: 401 | 503;
}

export interface ApiSettings {
  readonly issuer: string;
  readonly apiAudience: string;
  readonly minimumClientVersion: string;
  readonly filesUrl: string;
  readonly keySet: KeySetFetch;
  readonly find: (accountId: string) =>
    | {
        readonly account: StandInAccount;
        readonly plan: PlanState;
        readonly files: readonly FakeFile[];
        readonly library?: FakeLibrary | undefined;
        readonly zotero?: FakeZoteroConnection | undefined;
      }
    | undefined;
  readonly endedAt: (accountId: string) => number | undefined;
  readonly familyEndedAt: (familyId: string) => number | undefined;
  readonly takeRefusal?: () => AccountRefusal | undefined;
  readonly accountReadGate?: () => Promise<void>;
  readonly addressNowMillis?: () => number;
  readonly webdav?: Pick<FakeOptions, "webdavUrl" | "onWebdavCredential">;
}

const isAccountRead = (request: HttpServerRequest.HttpServerRequest) =>
  request.method === "GET" &&
  new URL(request.url, "http://stand-in").pathname === "/v1/account";

export function startApi(settings: ApiSettings) {
  const jwksCacheKey = {};
  const verify = async (
    request: HttpServerRequest.HttpServerRequest,
  ): Promise<readonly FakeAccount[]> => {
    const authorizationHeader = request.headers.authorization;
    if (!authorizationHeader?.startsWith(BEARER)) return [];
    const payload = await verifyAccessTokenRequest(
      {
        authorizationHeader,
        method: request.method,
        url: new URL(request.url, settings.apiAudience).href,
      },
      {
        jwksFetch: settings.keySet,
        jwksCacheKey,
        verifyOptions: {
          algorithms: ["EdDSA"],
          issuer: settings.issuer,
          audience: settings.apiAudience,
          typ: ACCESS_TOKEN_TYPE,
          clockTolerance: CLOCK_TOLERANCE_SECONDS,
        },
      },
    ).catch((cause: unknown) => {
      if (isAPIError(cause)) return undefined;
      throw cause;
    });
    if (!isOAuthClientId(payload?.azp) || typeof payload?.sub !== "string")
      return [];
    const ends = [
      settings.endedAt(payload.sub),
      typeof payload.family === "string"
        ? settings.familyEndedAt(payload.family)
        : undefined,
    ];
    if (
      ends.some(
        (endedAt) =>
          endedAt !== undefined &&
          (typeof payload.iat !== "number" || payload.iat <= endedAt),
      )
    )
      return [];
    const entry = settings.find(payload.sub);
    if (!entry) return [];
    return [
      {
        token: Redacted.make(authorizationHeader.slice(BEARER.length)),
        account: entry.account,
        clientId: payload.azp,
        files: entry.files,
        ...(entry.library === undefined ? {} : { library: entry.library }),
        ...(entry.zotero === undefined ? {} : { zotero: entry.zotero }),
        scopes:
          typeof payload.scope === "string" ? payload.scope.split(" ") : [],
        ...entry.plan,
      },
    ];
  };

  const accounts = Effect.flatMap(
    Effect.serviceOption(HttpServerRequest.HttpServerRequest),
    Option.match({
      onNone: () => Effect.succeed<readonly FakeAccount[]>([]),
      onSome: (
        request,
      ): Effect.Effect<readonly FakeAccount[], ServiceUnavailable> => {
        const refusal = isAccountRead(request)
          ? settings.takeRefusal?.()
          : undefined;
        if (refusal?.status === 503)
          return Effect.fail(ServiceUnavailable.make({}));
        if (refusal?.status === 401) return Effect.succeed([]);
        const gate = isAccountRead(request)
          ? settings.accountReadGate?.()
          : undefined;
        return Effect.promise(async () => {
          await gate;
          return verify(request);
        });
      },
    }),
  );

  return HttpRouter.toWebHandler(
    layerFake({
      accounts,
      minimumClientVersion: settings.minimumClientVersion,
      filesUrl: settings.filesUrl,
      ...settings.webdav,
      retryAfterSeconds: RETRY_AFTER_SECONDS,
      ...(settings.addressNowMillis && {
        addressNowMillis: settings.addressNowMillis,
      }),
    }).pipe(Layer.provide(HttpServer.layerServices)),
    { disableLogger: true },
  );
}
