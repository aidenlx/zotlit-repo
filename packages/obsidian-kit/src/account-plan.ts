import type { Effect, Option } from "effect";
import { Context } from "effect";

export type AccountPlanState = "signed-out" | "unknown" | "none" | "active";

export class AccountPlan extends Context.Service<
  AccountPlan,
  Option.Option<{ readonly current: Effect.Effect<AccountPlanState> }>
>()("zotlit/account/AccountPlan") {}
