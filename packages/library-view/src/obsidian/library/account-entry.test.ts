import { describe, expect, it } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";

import { accountEntryLabel } from "./account-entry.ts";

describe("the label of the account entry", () => {
  it("asks a signed-out researcher to sign in", () => {
    expect(accountEntryLabel({ kind: "signed-out" })).toBe(
      m.library_view_account_sign_in(),
    );
  });

  it("says Signing in… while a sign-in waits", () => {
    expect(accountEntryLabel({ kind: "signing-in" })).toBe(
      m.library_view_account_signing_in(),
    );
  });

  it("names the signed-in account by its name", () => {
    expect(
      accountEntryLabel({
        kind: "signed-in",
        identity: { name: "Ada Lovelace", email: "ada@example.edu" },
      }),
    ).toBe("Ada Lovelace");
  });

  it.each(["", "  "])(
    "names the e-mail address when the name is %j",
    (name) => {
      expect(
        accountEntryLabel({
          kind: "signed-in",
          identity: { name, email: "ada@example.edu" },
        }),
      ).toBe("ada@example.edu");
    },
  );

  it.each([
    ["before the account state arrives", null],
    [
      "while the signed-in account is unread",
      { kind: "signed-in", identity: null } as const,
    ],
  ])("says Account %s", (_case, state) => {
    expect(accountEntryLabel(state)).toBe(m.library_view_account_action());
  });
});
