import type { Effect, Option, Redacted } from "effect";
import { Context, Schema } from "effect";

import type { Transaction } from "./oauth.ts";

export const PendingRoute = Schema.Struct({
  state: Schema.String,
  vaultId: Schema.String,
  expires: Schema.Finite,
});
export type PendingRoute = typeof PendingRoute.Type;

export class PendingStore extends Context.Service<
  PendingStore,
  {
    readonly routes: Effect.Effect<readonly PendingRoute[]>;
    route(state: string): Effect.Effect<Option.Option<PendingRoute>>;
    transaction(state: string): Effect.Effect<Option.Option<Transaction>>;
    begin(route: PendingRoute, transaction: Transaction): Effect.Effect<void>;
    end(state: string): Effect.Effect<void>;
  }
>()("zotlit/account/PendingStore") {}

export class TokenStoreFailed extends Schema.TaggedError<
  TokenStoreFailed,
  { readonly brand: unique symbol }
>()("TokenStoreFailed", {}) {}

export class TokenStore extends Context.Service<
  TokenStore,
  {
    readonly read: Effect.Effect<Option.Option<Redacted.Redacted>>;
    write(record: Redacted.Redacted): Effect.Effect<void, TokenStoreFailed>;
    readonly clear: Effect.Effect<void, TokenStoreFailed>;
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

export class Browser extends Context.Service<
  Browser,
  {
    open(url: string): Effect.Effect<void, BrowserOpenFailed>;
    readonly close: Effect.Effect<void>;
    endSession(url: string): Effect.Effect<void, BrowserOpenFailed>;
  }
>()("zotlit/account/Browser") {}
