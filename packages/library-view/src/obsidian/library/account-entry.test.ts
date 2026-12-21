import { describe, expect, it } from "vitest";

import { accountEntryLabel } from "./account-entry.ts";

describe("the label of the account entry", () => {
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
});
