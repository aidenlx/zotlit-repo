import { Equal, Clock, Effect, Layer, Redacted } from "effect";
import { HttpRouter } from "effect/http";

import type { Account, Me } from "./api.ts";
import { Unauthorized } from "./errors.ts";
import {
  AccountDirectory,
  accountHandlers,
  TokenVerifier,
  layerBearerAuth,
  layerClientVersion,
} from "./server.ts";

export interface FakeAccount extends Partial<Omit<Me, "account">> {
  readonly token: string;
  readonly account: Account;
  readonly scopes?: readonly string[];
}

export interface FakeOptions {
  readonly accounts:
    | readonly FakeAccount[]
    | Effect.Effect<readonly FakeAccount[]>;
  readonly minimumClientVersion: string;
}

export const layerFake = (options: FakeOptions) => {
  const accounts = Effect.map(
    Effect.isEffect(options.accounts)
      ? options.accounts
      : Effect.succeed(options.accounts),
    (entries) =>
      entries.map(({ account, token, scopes, planUntil }) => ({
        account: {
          id: account.id,
          email: Redacted.make(account.email),
          name: Redacted.make(account.name),
        },
        token: Redacted.make(token),
        scopes,
        planUntil,
      })),
  );
  const auth = Layer.succeed(TokenVerifier)({
    verify: Effect.fnUntraced(function* (credential) {
      const entry = (yield* accounts).findLast((entry) =>
        Equal.equals(entry.token, credential),
      );
      if (!entry) return yield* Unauthorized.make({});
      return {
        accountId: entry.account.id,
        scopes: entry.scopes ?? ["profile", "email"],
      };
    }),
  });

  const directory = Layer.succeed(AccountDirectory)({
    find: Effect.fnUntraced(function* (id) {
      const entry = (yield* accounts).findLast(
        (entry) => entry.account.id === id,
      );
      if (!entry) return undefined;
      const { account, planUntil } = entry;
      const now = yield* Clock.currentTimeMillis;
      return {
        account,
        planUntil: planUntil && planUntil.getTime() > now ? planUntil : null,
      };
    }),
  });
  return accountHandlers.pipe(
    HttpRouter.provideRequest(directory),
    Layer.provideMerge(directory),
    Layer.provideMerge(
      Layer.mergeAll(
        layerBearerAuth.pipe(Layer.provide(auth)),
        layerClientVersion(Effect.succeed(options.minimumClientVersion)),
      ),
    ),
  );
};
