import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";

import {
  AccountId,
  Timestamp,
  resource,
  singleton,
  withConventions,
} from "./conventions.ts";
import { PlanRequired } from "./errors.ts";
import { BearerAuth, RequiredScopes } from "./middleware.ts";

export const Account = resource("account", AccountId, {
  email: Schema.String,
  name: Schema.String,
  plan_ends_at: Schema.NullOr(Timestamp),
});
export type Account = typeof Account.Type;

export const Plan = singleton("plan", { ends_at: Timestamp });
export type Plan = typeof Plan.Type;

export class AccountGroup extends HttpApiGroup.make("account")
  .add(
    HttpApiEndpoint.get("retrieve", "/account", { success: Account }).annotate(
      RequiredScopes,
      ["profile", "email"],
    ),
  )
  .add(
    HttpApiEndpoint.get("plan", "/plan", {
      success: Plan,
      error: PlanRequired,
    }).annotate(RequiredScopes, ["profile"]),
  )
  .middleware(BearerAuth) {}

export class ZotlitApi extends withConventions(
  HttpApi.make("zotlit-api").add(AccountGroup),
) {}
