import { Clock, Effect, Layer, Redacted } from "effect";
import { HttpRouter } from "effect/http";

import type { Account, Me } from "./api.ts";
import { PLAN_NONE } from "./api.ts";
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
  const accounts = Effect.isEffect(options.accounts)
    ? options.accounts
    : Effect.succeed(options.accounts);

  const auth = Layer.succeed(TokenVerifier)({
    verify: Effect.fnUntraced(function* (credential) {
      const token = Redacted.value(credential);
      const entry = (yield* accounts).findLast(
        (entry) => entry.token === token,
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
      const {
        account,
        plan = PLAN_NONE,
        interval = null,
        periodEnd = null,
        ending = false,
      } = entry;
      if (
        periodEnd &&
        periodEnd.getTime() <= (yield* Clock.currentTimeMillis)
      ) {
        return {
          account,
          plan: PLAN_NONE,
          interval: null,
          periodEnd: null,
          ending: false,
        };
      }
      return { account, plan, interval, periodEnd, ending };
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
