import { Effect, Option, Stream } from "effect";

import { AccountEntry } from "@zotlit/obsidian-kit/account-entry.ts";
import type { AccountEntryState } from "@zotlit/obsidian-kit/account-entry.ts";
import { held } from "@zotlit/obsidian-kit/view-atoms.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

export const accountEntryStateAtom = held<AccountEntryState | null>(
  Stream.unwrap(
    Effect.map(AccountEntry, (entry) =>
      Option.match(entry, {
        onNone: () => Stream.empty,
        onSome: ({ changes }) => changes,
      }),
    ),
  ),
  null,
);

export function accountEntryLabel(state: AccountEntryState | null): string {
  if (state?.kind === "signed-out") return m.library_view_account_sign_in();
  if (state?.kind === "signing-in") return m.library_view_account_signing_in();
  if (!state?.identity) return m.library_view_account_action();
  const { name, email } = state.identity;
  return name.trim() === "" ? email : name;
}
