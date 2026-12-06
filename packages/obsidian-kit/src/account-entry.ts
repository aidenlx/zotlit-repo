import type { Effect, Option, Stream } from "effect";
import { Context } from "effect";

export interface AccountIdentity {
  readonly name: string;
  readonly email: string;
}

export type AccountEntryState =
  | { readonly kind: "signed-out" }
  | { readonly kind: "signing-in" }
  | { readonly kind: "signed-in"; readonly identity: AccountIdentity | null };

export class AccountEntry extends Context.Service<
  AccountEntry,
  Option.Option<{
    readonly changes: Stream.Stream<AccountEntryState>;
    activate(anchor: HTMLElement): Effect.Effect<void>;
  }>
>()("zotlit/account/AccountEntry") {}

declare module "./view-atoms.ts" {
  interface ViewServiceRegistry {
    AccountEntry: AccountEntry;
  }
}
