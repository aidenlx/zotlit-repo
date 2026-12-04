import type { Redacted } from "effect";
import { Context, Effect, Layer, SemVer } from "effect";
import { HttpServerRequest } from "effect/http";

import type { ServiceUnavailable, Unauthorized } from "./errors.ts";
import { InsufficientScope, UpgradeRequired } from "./errors.ts";
import {
  BearerAuth,
  CurrentAccount,
  ClientVersion,
  CLIENT_VERSION_HEADER,
  RequiredScopes,
} from "./middleware.ts";
import { meetsMinimumVersion } from "./version.ts";
import { logEvent, withStep } from "./worker-log.ts";
export { AccountDirectory, accountHandlers } from "./handlers.ts";

export class TokenVerifier extends Context.Service<
  TokenVerifier,
  {
    readonly verify: (credential: Redacted.Redacted<string>) => Effect.Effect<
      {
        readonly accountId: string;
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
        if (
          required.length === 0 ||
          !required.every((scope) => grant.scopes.includes(scope))
        ) {
          yield* logEvent(
            "api.refused",
            {
              outcome: "refused",
              reason: "InsufficientScope",
              accountId: grant.accountId,
            },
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

export const layerClientVersion = <E, R>(
  minimum: Effect.Effect<string, E, R>,
) =>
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
            return yield* UpgradeRequired.make({ minimumVersion });
          return yield* httpEffect;
        }),
      );
    }),
  );
