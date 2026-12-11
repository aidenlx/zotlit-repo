import type { AccountState } from "#core/state.ts";
import { Clock, Effect, Layer, Option } from "effect";

import { AccountPlan } from "@zotlit/obsidian-kit/account-plan.ts";
import type { AccountPlanState } from "@zotlit/obsidian-kit/account-plan.ts";

import { Account } from "#core/account.ts";
import { lastReadOf } from "#core/state.ts";

export function planState(state: AccountState, now: number): AccountPlanState {
  if (state._tag !== "SignedIn") return "signed-out";
  return Option.match(lastReadOf(state.account), {
    onNone: () => "unknown",
    onSome: ({ plan_ends_at }) =>
      plan_ends_at !== null && plan_ends_at.getTime() > now ? "active" : "none",
  });
}

export const layerAccountPlan: Layer.Layer<AccountPlan, never, Account> =
  Layer.effect(
    AccountPlan,
    Effect.map(Account, (account) =>
      AccountPlan.of(
        Option.some({
          current: Effect.zipWith(
            account.state,
            Clock.currentTimeMillis,
            (state, now) => planState(state, now),
          ).pipe(Effect.withSpan("AccountPlan.current")),
        }),
      ),
    ),
  );

export const layerNoAccountPlan: Layer.Layer<AccountPlan> = Layer.succeed(
  AccountPlan,
  AccountPlan.of(Option.none()),
);
