import { isAPIError } from "better-auth/api";
import { verifyAccessTokenRequest } from "better-auth/oauth2";
import { Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServer, HttpServerRequest } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import {
  CLIENT_VERSION_HEADER,
  OAUTH_CLIENT_ID,
  ZotlitApi,
} from "@zotlit/cloud-contract";
import type { Account, Me } from "@zotlit/cloud-contract";
import { layerFake } from "@zotlit/cloud-contract/fake";
import type { FakeAccount } from "@zotlit/cloud-contract/fake";

import type { KeySetFetch } from "./auth.ts";
import type { CorsRule } from "./cors.ts";

export const API_CORS: CorsRule = {
  routes: Object.values(ZotlitApi.groups).flatMap((group) =>
    Object.values(group.endpoints).map(({ method, path }) => ({
      method,
      path,
    })),
  ),
  allowedHeaders: ["authorization", "content-type", CLIENT_VERSION_HEADER],
  exposedHeaders: ["Retry-After", "WWW-Authenticate"],
};

const BEARER = "Bearer ";
const ACCESS_TOKEN_TYPE = "at+jwt";
const CLOCK_TOLERANCE_SECONDS = 30;

export type PlanState = Partial<Omit<Me, "account">>;

export interface ApiSettings {
  readonly issuer: string;
  readonly apiAudience: string;
  readonly minimumClientVersion: string;
  readonly keySet: KeySetFetch;
  readonly find: (
    accountId: string,
  ) => { readonly account: Account; readonly plan: PlanState } | undefined;
  readonly endedAt: (accountId: string) => number | undefined;
}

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
    if (payload?.azp !== OAUTH_CLIENT_ID || typeof payload.sub !== "string")
      return [];
    const endedAt = settings.endedAt(payload.sub);
    if (
      endedAt !== undefined &&
      (typeof payload.iat !== "number" || payload.iat <= endedAt)
    )
      return [];
    const entry = settings.find(payload.sub);
    if (!entry) return [];
    return [
      {
        token: authorizationHeader.slice(BEARER.length),
        account: entry.account,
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
      onSome: (request) => Effect.promise(() => verify(request)),
    }),
  );

  return HttpRouter.toWebHandler(
    HttpApiBuilder.layer(ZotlitApi).pipe(
      Layer.provide(
        layerFake({
          accounts,
          minimumClientVersion: settings.minimumClientVersion,
        }),
      ),
      Layer.provide(HttpServer.layerServices),
    ),
    { disableLogger: true },
  );
}
