import type { Option, Redacted, Stream } from "effect";
import { Context, Effect, Schema } from "effect";

import type { AccountPage } from "@zotlit/device-grant/cloud.ts";

import type { Transaction } from "./oauth.ts";

export const PendingRoute = Schema.Struct({
  state: Schema.String,
  vaultId: Schema.String,
  expires: Schema.Finite,
  withdrawn: Schema.optionalKey(Schema.Literal(true)),
});
export type PendingRoute = typeof PendingRoute.Type;

export class PendingStore extends Context.Service<
  PendingStore,
  {
    readonly routes: Effect.Effect<readonly PendingRoute[]>;
    route(state: string): Effect.Effect<Option.Option<PendingRoute>>;
    transaction(state: string): Effect.Effect<Option.Option<Transaction>>;
    begin(route: PendingRoute, transaction: Transaction): Effect.Effect<void>;
    withdraw(state: string): Effect.Effect<void>;
    end(state: string): Effect.Effect<void>;
  }
>()("zotlit/account/PendingStore") {}

export class TokenStore extends Context.Service<
  TokenStore,
  {
    readonly read: Effect.Effect<Option.Option<Redacted.Redacted>>;
    write(record: Redacted.Redacted): Effect.Effect<void>;
    readonly clear: Effect.Effect<void>;
  }
>()("zotlit/account/TokenStore") {}

export class RevocationStore extends Context.Service<
  RevocationStore,
  TokenStore["Service"]
>()("zotlit/account/RevocationStore") {}

export class BrowserOpenFailed extends Schema.TaggedError<
  BrowserOpenFailed,
  { readonly brand: unique symbol }
>()("BrowserOpenFailed", {}) {}

export type PageEnd = "returned-by-link" | "ended-in-plugin";

export class Browser extends Context.Service<
  Browser,
  {
    open(page: AccountPage): Effect.Effect<void, BrowserOpenFailed>;
    close(end: PageEnd): Effect.Effect<void>;
    endSession(url: string): Effect.Effect<void, BrowserOpenFailed>;
    readonly closedByUser: Stream.Stream<void>;
    readonly closedWithoutReturn: Stream.Stream<void>;
  }
>()("zotlit/account/Browser") {}

export const Online = Context.Reference<Effect.Effect<boolean>>(
  "zotlit/account/Online",
  {
    defaultValue: () =>
      Effect.sync(
        () => typeof navigator === "undefined" || navigator.onLine !== false,
      ),
  },
);
