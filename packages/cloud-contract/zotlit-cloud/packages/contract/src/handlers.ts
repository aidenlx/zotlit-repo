import { Context, Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import type { Me } from "./api.ts";
import { PLAN_NONE, ZotlitApi } from "./api.ts";
import type { ServiceUnavailable } from "./errors.ts";
import { SubscriptionRequired, Unauthorized } from "./errors.ts";
import { CurrentAccount } from "./middleware.ts";
import { PRICING_URL } from "./oauth.ts";

export class AccountDirectory extends Context.Service<
  AccountDirectory,
  {
    readonly find: (
      id: string,
    ) => Effect.Effect<Me | undefined, ServiceUnavailable>;
  }
>()("zotlit/contract/AccountDirectory") {}

export const accountHandlers = HttpApiBuilder.group(
  ZotlitApi,
  "account",
  (handlers) => {
    const currentAccount = Effect.gen(function* () {
      const { accountId } = yield* CurrentAccount;
      const directory = yield* AccountDirectory;
      const entry = yield* directory.find(accountId);
      if (!entry) return yield* Unauthorized.make({});
      return entry;
    });
    return handlers
      .handle("me", () => currentAccount)
      .handle("probe", () =>
        Effect.gen(function* () {
          const { plan } = yield* currentAccount;
          if (plan === PLAN_NONE)
            return yield* SubscriptionRequired.make({
              pricingUrl: PRICING_URL,
            });
          return { plan };
        }),
      );
  },
);
