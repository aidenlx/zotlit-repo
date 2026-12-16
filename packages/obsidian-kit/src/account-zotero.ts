import type { Effect, Option, Redacted } from "effect";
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

export class AccountZotero extends Context.Service<
  AccountZotero,
  Option.Option<{
    readonly current: Effect.Effect<AccountZoteroState>;
    readonly refresh: Effect.Effect<AccountZoteroState>;
    readonly reportRefused: Effect.Effect<AccountZoteroState>;
  }>
>()("zotlit/account/AccountZotero") {}

export function accountZoteroText(
  state: AccountZoteroState,
): string | undefined {
  switch (state.kind) {
    case "signed-out":
    case "connected":
      return undefined;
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
        case "cloud":
          return m.account_zotero_read_failed();
        case "zotero":
          return m.account_zotero_unavailable();
      }
  }
}
