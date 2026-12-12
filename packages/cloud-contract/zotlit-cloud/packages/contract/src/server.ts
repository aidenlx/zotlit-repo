import type { Redacted } from "effect";
import { Context, Effect, Layer, SemVer } from "effect";
import { HttpServerRequest } from "effect/http";
import type { HttpApi, HttpApiGroup } from "effect/http-api";
import { HttpApiBuilder } from "effect/http-api";

import { ZotlitApi } from "./api.ts";
import type { ServiceUnavailable, Unauthorized } from "./errors.ts";
import { ClientUpdateRequired, InsufficientScope } from "./errors.ts";
import {
  accountHandlers,
  fileHandlers,
  libraryHandlers,
  webdavCredentialHandlers,
  zoteroConnectionHandlers,
} from "./handlers.ts";
import { httpConventions, layerRequestProblems } from "./http-conventions.ts";
import {
  AllowedClients,
  BearerAuth,
  CurrentAccount,
  ClientVersion,
  CLIENT_VERSION_HEADER,
  RequiredScopes,
} from "./middleware.ts";
import { meetsMinimumVersion } from "./version.ts";
import { logEvent, withStep } from "./worker-log.ts";
export {
  AccountDirectory,
  AttachmentFiles,
  CloudLibrary,
  WebdavCredentials,
  ZoteroConnections,
} from "./handlers.ts";
export type {
  ConnectedZotero,
  FileRefusal,
  LibraryState,
  LibrarySyncRefusal,
  LocatedFile,
  MintedWebdavCredential,
  WebdavMintRefusal,
  ZoteroConnectionRefusal,
  ZoteroKeyCheckOutcome,
} from "./handlers.ts";
export { requestIdOf } from "./http-conventions.ts";

export class TokenVerifier extends Context.Service<
  TokenVerifier,
  {
    readonly verify: (credential: Redacted.Redacted<string>) => Effect.Effect<
      {
        readonly accountId: string;
        readonly clientId: string;
        readonly scopes: readonly string[];
      },
      Unauthorized | ServiceUnavailable,
      HttpServerRequest.HttpServerRequest
    >;
  }
>()("zotlit/contract/TokenVerifier") {}

export const layerBearerAuth = Layer.effect(
  BearerAuth,
  Effect.map(TokenVerifier, (verifier) =>
    BearerAuth.of({
      bearer: Effect.fnUntraced(function* (handler, { credential, endpoint }) {
        const grant = yield* verifier.verify(credential);
        const required = Context.get(endpoint.annotations, RequiredScopes);
        const clients: readonly string[] = Context.get(
          endpoint.annotations,
          AllowedClients,
        );
        const refusal =
          required.length === 0 ||
          !required.every((scope) => grant.scopes.includes(scope))
            ? "InsufficientScope"
            : !clients.includes(grant.clientId)
              ? "WrongClient"
              : undefined;
        if (refusal) {
          yield* logEvent(
            "api.refused",
            { outcome: "refused", reason: refusal, accountId: grant.accountId },
            "Warn",
          );
          return yield* InsufficientScope.make({});
        }
        return yield* Effect.andThen(
          logEvent("api.authorized", {
            outcome: "authorized",
          }),
          Effect.provideService(handler, CurrentAccount, grant),
        ).pipe(withStep({ accountId: grant.accountId }));
      }),
    }),
  ),
);

const layerClientVersion = <E, R>(minimum: Effect.Effect<string, E, R>) =>
  Layer.effect(
    ClientVersion,
    Effect.map(minimum, (minimumVersion) => {
      const floor = SemVer.parseUnsafe(minimumVersion);
      return ClientVersion.of(
        Effect.fnUntraced(function* (httpEffect) {
          const request = yield* HttpServerRequest.HttpServerRequest;
          if (
            !meetsMinimumVersion(request.headers[CLIENT_VERSION_HEADER], floor)
          )
            return yield* ClientUpdateRequired.make({
              minimum_version: minimumVersion,
            });
          return yield* httpEffect;
        }),
      );
    }),
  );

export interface ServeOptions<E, R> {
  readonly minimumClientVersion: Effect.Effect<string, E, R>;
  readonly retryAfterSeconds: number;
}

export const layerServedApi = <
  Id extends string,
  Groups extends HttpApiGroup.Constraint,
  HandlersError,
  HandlersRequirements,
  E,
  R,
>(
  api: HttpApi.HttpApi<Id, Groups>,
  handlers: Layer.Layer<
    HttpApiGroup.ToService<Id, Groups>,
    HandlersError,
    HandlersRequirements
  >,
  options: ServeOptions<E, R>,
) =>
  Layer.mergeAll(
    HttpApiBuilder.layer(api).pipe(
      Layer.provide(
        handlers.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              layerClientVersion(options.minimumClientVersion),
              layerRequestProblems,
            ),
          ),
        ),
      ),
    ),
    httpConventions(options),
  );

export interface ZotlitServeOptions<E, R> extends ServeOptions<E, R> {
  readonly pricingUrl: Effect.Effect<string, E, R>;
}

export const layerZotlitApi = <E, R>({
  pricingUrl,
  ...options
}: ZotlitServeOptions<E, R>) =>
  layerServedApi(
    ZotlitApi,
    Layer.unwrap(
      Effect.map(pricingUrl, (pricingUrl) =>
        Layer.mergeAll(
          accountHandlers(pricingUrl),
          webdavCredentialHandlers(pricingUrl),
          fileHandlers(pricingUrl),
          libraryHandlers(pricingUrl),
          zoteroConnectionHandlers,
        ),
      ),
    ).pipe(Layer.provideMerge(layerBearerAuth)),
    options,
  );
