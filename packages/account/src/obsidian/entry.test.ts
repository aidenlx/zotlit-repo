import { DateTime, Option } from "effect";
import { describe, expect, it } from "vitest";

import { AccountId } from "@zotlit/cloud-contract";
import type { Account as CloudAccount } from "@zotlit/cloud-contract";

import { entryState } from "./entry.ts";

import { AccountRead, AccountState, Via, Warning } from "#core/state.ts";

const ME: CloudAccount = {
  object: "account",
  id: AccountId.make("account-1"),
  email: "ada@example.edu",
  name: "Ada",
  plan_ends_at: DateTime.toDateUtc(DateTime.makeUnsafe("2099-06-15T12:00:00Z")),
};

describe("the account entry of the Library View", () => {
  it("is signed out while signed out", () => {
    expect(
      entryState(
        AccountState.SignedOut({ notice: "none", revocationPending: false }),
      ),
    ).toEqual({
      kind: "signed-out",
    });
  });

  it("is signing in while a sign-in waits", () => {
    expect(
      entryState(
        AccountState.SigningIn({
          attempt: {
            id: "state-1",
            config: {
              accountOrigin: "https://account.test",
              apiOrigin: "https://api.test",
              apiAudience: "https://api.test/",
              issuer: "https://account.test/api/auth",
            },
            via: Via.Browser(),
          },
        }),
      ),
    ).toEqual({ kind: "signing-in" });
  });

  it.each([
    ["the account loads", AccountRead.Loading({ last: Option.none() })],
    [
      "the account was never read",
      AccountRead.Unread({ warning: Warning.Other() }),
    ],
  ])("is signed in with no name while %s", (_case, account) => {
    expect(entryState(AccountState.SignedIn({ account }))).toEqual({
      kind: "signed-in",
      identity: null,
    });
  });

  it("keeps the name and the e-mail address of the last read while the account loads again", () => {
    expect(
      entryState(
        AccountState.SignedIn({
          account: AccountRead.Loading({ last: Option.some(ME) }),
        }),
      ),
    ).toEqual({
      kind: "signed-in",
      identity: { name: "Ada", email: "ada@example.edu" },
    });
  });

  it("gives the name and the e-mail address of a read account", () => {
    expect(
      entryState(
        AccountState.SignedIn({
          account: AccountRead.Read({ me: ME, warning: Warning.Connection() }),
        }),
      ),
    ).toEqual({
      kind: "signed-in",
      identity: { name: "Ada", email: "ada@example.edu" },
    });
  });
});
