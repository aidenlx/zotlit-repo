import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";

import { SubscriptionRequired } from "./errors.ts";
import { BearerAuth, ClientVersion, RequiredScopes } from "./middleware.ts";

export const PLAN_NONE = "none";

export const Plan = Schema.Literals([PLAN_NONE, "sync", "pro"]);

export const Account = Schema.Struct({
  id: Schema.String,
  email: Schema.String,
  name: Schema.String,
});
export type Account = typeof Account.Type;

export const Me = Schema.Struct({
  account: Account,
  plan: Plan,
  interval: Schema.NullOr(Schema.Literals(["month", "year"])),
  periodEnd: Schema.NullOr(Schema.DateFromString),
  ending: Schema.Boolean,
});
export type Me = typeof Me.Type;

export const ProbeResult = Schema.Struct({ plan: Plan });

export class AccountGroup extends HttpApiGroup.make("account")
  .add(
    HttpApiEndpoint.get("me", "/me", { success: Me }).annotate(RequiredScopes, [
      "profile",
      "email",
    ]),
  )
  .add(
    HttpApiEndpoint.get("probe", "/probe", {
      success: ProbeResult,
      error: SubscriptionRequired,
    }).annotate(RequiredScopes, ["profile"]),
  )
  .middleware(BearerAuth) {}

export class ZotlitApi extends HttpApi.make("zotlit-api")
  .add(AccountGroup)
  .middleware(ClientVersion) {}
