import { Context } from "effect";
import { HttpClientRequest } from "effect/http";
import { HttpApiMiddleware, HttpApiSecurity } from "effect/http-api";

import {
  ClientUpdateRequired,
  InsufficientScope,
  ServiceUnavailable,
  Unauthorized,
} from "./errors.ts";
import type { OAuthClientId, OAuthScope } from "./oauth.ts";
import { OAUTH_CLIENTS, isOAuthClientId } from "./oauth.ts";

export const RequiredScopes = Context.Reference<readonly OAuthScope[]>(
  "zotlit/contract/RequiredScopes",
  { defaultValue: () => [] },
);

export const AllowedClients = Context.Reference<readonly OAuthClientId[]>(
  "zotlit/contract/AllowedClients",
  { defaultValue: () => Object.keys(OAUTH_CLIENTS).filter(isOAuthClientId) },
);

export const CLIENT_VERSION_HEADER = "x-zotlit-client-version";

export class CurrentAccount extends Context.Service<
  CurrentAccount,
  { readonly accountId: string }
>()("zotlit/contract/CurrentAccount") {}

export class BearerAuth extends HttpApiMiddleware.Service<
  BearerAuth,
  { provides: CurrentAccount; requires: never }
>()("zotlit/contract/BearerAuth", {
  requiredForClient: true,
  security: { bearer: HttpApiSecurity.bearer },
  error: [Unauthorized, InsufficientScope, ServiceUnavailable],
}) {}

export class ClientVersion extends HttpApiMiddleware.Service<ClientVersion>()(
  "zotlit/contract/ClientVersion",
  {
    requiredForClient: true,
    error: ClientUpdateRequired,
  },
) {}

export const layerClientVersionClient = (version: string) =>
  HttpApiMiddleware.layerClient(ClientVersion, ({ next, request }) =>
    next(HttpClientRequest.setHeader(request, CLIENT_VERSION_HEADER, version)),
  );
