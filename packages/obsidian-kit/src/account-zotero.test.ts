import { Redacted } from "effect";
import { describe, expect, it } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";

import type { AccountZoteroState } from "./account-zotero.ts";
import { accountZoteroText } from "./account-zotero.ts";

describe("the text of the Zotero connection of the account", () => {
  it("tells what to do in each state that needs the researcher, and nothing when connected or signed out", () => {
    const states: AccountZoteroState[] = [
      { kind: "signed-out" },
      {
        kind: "connected",
        userId: 1,
        userName: "ada",
        access: {},
        key: Redacted.make("key"),
      },
      { kind: "not-connected" },
      { kind: "refused" },
      { kind: "unavailable", reason: { kind: "offline" } },
      { kind: "unavailable", reason: { kind: "update-required" } },
      { kind: "unavailable", reason: { kind: "cloud", retryAt: undefined } },
      { kind: "unavailable", reason: { kind: "zotero", retryAt: 0 } },
    ];

    expect(states.map((state) => accountZoteroText(state))).toEqual([
      undefined,
      undefined,
      m.account_zotero_not_connected(),
      m.account_zotero_key_refused(),
      m.settings_account_load_failed_connection(),
      m.settings_account_update_required(),
      m.account_zotero_read_failed(),
      m.account_zotero_unavailable(),
    ]);
  });
});
