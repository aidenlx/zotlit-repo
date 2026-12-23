import type { Effect, Option, Redacted, Stream } from "effect";
import { Context } from "effect";

import * as m from "@zotlit/plugin-messages/messages.ts";

export interface ZoteroAccess {
  readonly user?: {
    readonly library?: boolean;
    readonly notes?: boolean;
    readonly files?: boolean;
    readonly write?: boolean;
  };
  readonly groups?: {
    readonly [group: string]: {
      readonly library?: boolean;
      readonly write?: boolean;
    };
  };
}

export type ZoteroUnavailable =
  | { readonly kind: "offline" }
  | { readonly kind: "update-required" }
  | { readonly kind: "not-allowed" }
  | { readonly kind: "cloud"; readonly retryAt: number | undefined }
  | { readonly kind: "zotero"; readonly retryAt: number | undefined };

export type AccountZoteroState =
  | { readonly kind: "signed-out" }
  | { readonly kind: "not-connected" }
  | {
      readonly kind: "connected";
      readonly userId: number;
      readonly userName: string;
      readonly access: ZoteroAccess;
      readonly key: Redacted.Redacted<string>;
    }
  | { readonly kind: "refused" }
  | { readonly kind: "unavailable"; readonly reason: ZoteroUnavailable };

export type AccountWithoutKey = Exclude<
  AccountZoteroState,
  { readonly kind: "signed-out" | "connected" }
>;

export class AccountZotero extends Context.Service<
  AccountZotero,
  Option.Option<{
    readonly signedIn: Effect.Effect<boolean>;
    /** One element for each sign-in and each sign-out, after the old key is gone. */
    readonly changes: Stream.Stream<void>;
    /** The held answer, or one request to ZotLit Cloud. */
    readonly current: Effect.Effect<AccountZoteroState>;
    readonly refresh: Effect.Effect<AccountZoteroState>;
    readonly openAccountPage: Effect.Effect<void, Error>;
    readonly pageClosed: Stream.Stream<void>;
    /** The account page at its entry that asks Zotero for edit access again. */
    readonly openAccessPage: Effect.Effect<void, Error>;
    /** After Zotero refused `key`: reads the connection again, one time for each held key. */
    renew(key: Redacted.Redacted<string>): Effect.Effect<AccountZoteroState>;
    /** After Zotero refused `key`: renews it the first time, and tells ZotLit Cloud the second time. */
    reportRefused(
      key: Redacted.Redacted<string>,
    ): Effect.Effect<AccountZoteroState>;
  }>
>()("zotlit/account/AccountZotero") {}

export function accountZoteroText(state: AccountWithoutKey): string {
  switch (state.kind) {
    case "not-connected":
      return m.account_zotero_not_connected();
    case "refused":
      return m.account_zotero_key_refused();
    case "unavailable":
      switch (state.reason.kind) {
        case "offline":
          return m.settings_account_load_failed_connection();
        case "update-required":
          return m.settings_account_update_required();
        case "not-allowed":
          return m.settings_account_refused();
        case "cloud":
          return m.account_zotero_read_failed();
        case "zotero":
          return m.account_zotero_unavailable();
      }
  }
}
