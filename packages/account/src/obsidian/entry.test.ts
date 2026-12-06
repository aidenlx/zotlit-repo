import { DateTime } from "effect";
import { describe, expect, it } from "vitest";

import { entryState } from "./entry.ts";

import { AccountRead, AccountState } from "#core/state.ts";

const ME = {
  account: { id: "account-1", email: "ada@example.edu", name: "Ada" },
  planUntil: DateTime.toDateUtc(DateTime.makeUnsafe("2099-06-15T12:00:00Z")),
};

describe("the account entry of the Library View", () => {
  it("is signed out while signed out", () => {
    expect(entryState(AccountState.SignedOut({ notice: "none" }))).toEqual({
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
          },
        }),
      ),
    ).toEqual({ kind: "signing-in" });
  });

  it.each([
    ["the account loads", AccountRead.Loading()],
    ["the account was never read", AccountRead.Unread({ failure: "other" })],
  ])("is signed in with no name while %s", (_case, account) => {
    expect(entryState(AccountState.SignedIn({ account }))).toEqual({
      kind: "signed-in",
      identity: null,
    });
  });

  it("gives the name and the e-mail address of a read account", () => {
    expect(
      entryState(
        AccountState.SignedIn({
          account: AccountRead.Read({ me: ME, failure: "connection" }),
        }),
      ),
    ).toEqual({
      kind: "signed-in",
      identity: { name: "Ada", email: "ada@example.edu" },
    });
  });
});
