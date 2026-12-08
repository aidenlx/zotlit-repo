import { Redacted, Context, Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { Account, Plan, ZotlitApi } from "./api.ts";
import { AccountId } from "./conventions.ts";
import type { ServiceUnavailable } from "./errors.ts";
import { PlanRequired, Unauthorized } from "./errors.ts";
import { CurrentAccount } from "./middleware.ts";
import { PRICING_URL } from "./oauth.ts";

interface DirectoryEntry {
  readonly account: {
    readonly id: string;
    readonly name: Redacted.Redacted<string>;
    readonly email: Redacted.Redacted<string>;
  };
  readonly planUntil: Date | null;
}

export class AccountDirectory extends Context.Service<
  AccountDirectory,
  {
    readonly find: (
      id: string,
    ) => Effect.Effect<DirectoryEntry | undefined, ServiceUnavailable>;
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
      .handle("retrieve", () =>
        Effect.map(currentAccount, ({ account, planUntil }) =>
          Account.make({
            id: AccountId.make(account.id),
            email: Redacted.value(account.email),
            name: Redacted.value(account.name),
            plan_ends_at: planUntil,
          }),
        ),
      )
      .handle("plan", () =>
        Effect.gen(function* () {
          const { planUntil } = yield* currentAccount;
          if (planUntil === null)
            return yield* PlanRequired.make({
              pricing_url: PRICING_URL,
            });
          return Plan.make({ ends_at: planUntil });
        }),
      );
  },
);
