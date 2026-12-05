import { DateTime } from "effect";
import { describe, expect, it } from "vitest";

import type { Me } from "@zotlit/cloud-contract";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { accountRows, planText } from "./page-model.ts";
import { AccountRead, AccountState } from "./state.ts";

const PLAN_UNTIL = DateTime.toDateUtc(
  DateTime.makeUnsafe("2099-06-15T12:00:00Z"),
);
const ADA: Me = {
  account: { id: "account-1", email: "ada@example.edu", name: "Ada" },
  planUntil: PLAN_UNTIL,
};

const signedIn = (account: AccountRead) => AccountState.SignedIn({ account });

const actionsOf = (state: AccountState) =>
  accountRows(state).flatMap(({ action }) => (action ? [action.kind] : []));

describe("the rows of the Account page", () => {
  it("offers the sign-in and says that the browser opens while signed out", () => {
    const rows = accountRows(AccountState.SignedOut({ notice: "none" }));

    expect(rows).toEqual([
      {
        id: "settings_account_sign_in",
        name: m.settings_account_sign_in_name(),
        desc: m.settings_account_sign_in_desc(),
        action: {
          kind: "sign-in",
          label: m.settings_account_sign_in_action(),
          primary: true,
        },
      },
    ]);
  });

  it.each([
    ["cancelled", m.settings_account_sign_in_cancelled()],
    ["failed", m.settings_account_sign_in_failed()],
    ["code-expired", m.settings_account_code_expired()],
  ] as const)(
    "keeps the sign-in beside the line of a %s sign-in",
    (notice, warning) => {
      const state = AccountState.SignedOut({ notice });

      expect(accountRows(state).map((row) => row.warning)).toEqual([warning]);
      expect(actionsOf(state)).toEqual(["sign-in"]);
    },
  );

  it("offers only a way to cancel while the browser has the sign-in", () => {
    const state = AccountState.SigningIn({
      attempt: {
        id: "state-1",
        config: {
          accountOrigin: "https://account.test",
          apiOrigin: "https://api.test",
          apiAudience: "https://api.test/",
          issuer: "https://account.test/api/auth",
        },
      },
    });

    expect(accountRows(state).map((row) => row.desc)).toEqual([
      m.settings_account_waiting_desc(),
      m.settings_account_use_code_desc(),
    ]);
    expect(actionsOf(state)).toEqual(["cancel", "sign-in-code"]);
  });

  it("names the address and the code below it, and offers only a way to cancel", () => {
    const state = AccountState.SigningIn({
      attempt: {
        id: "state-1",
        config: {
          accountOrigin: "https://account.test",
          apiOrigin: "https://api.test",
          apiAudience: "https://api.test/",
          issuer: "https://account.test/api/auth",
        },
        code: {
          userCode: "WDJBMJHT",
          verificationUri: "https://account.test/device",
          verificationUriComplete:
            "https://account.test/device?user_code=WDJBMJHT",
        },
      },
    });

    expect(accountRows(state).map((row) => row.desc)).toEqual([
      m.settings_account_code_desc({
        address: "https://account.test/device",
      }),
    ]);
    expect(actionsOf(state)).toEqual(["cancel"]);
  });

  it("gives the code row the code to read and shortcuts that open the code page, copy the link with the code, and copy the code", () => {
    const state = AccountState.SigningIn({
      attempt: {
        id: "state-1",
        config: {
          accountOrigin: "https://account.test",
          apiOrigin: "https://api.test",
          apiAudience: "https://api.test/",
          issuer: "https://account.test/api/auth",
        },
        code: {
          userCode: "WDJBMJHT",
          verificationUri: "https://account.test/device",
          verificationUriComplete:
            "https://account.test/device?user_code=WDJBMJHT",
        },
      },
    });

    const [row] = accountRows(state);
    expect(row?.code).toBe("WDJB-MJHT");
    expect(row?.shortcuts).toEqual([
      {
        kind: "open-code-page",
        label: m.settings_account_code_open_action(),
        primary: true,
      },
      {
        kind: "copy",
        label: m.settings_account_code_copy_link_action(),
        text: "https://account.test/device?user_code=WDJBMJHT",
        copied: m.settings_account_code_link_copied(),
      },
      {
        kind: "copy",
        label: m.settings_account_code_copy_action(),
        text: "WDJB-MJHT",
        copied: m.settings_account_code_copied(),
      },
    ]);
  });

  it("offers no code shortcuts outside the code sign-in", () => {
    const states = [
      AccountState.SignedOut({ notice: "none" }),
      signedIn(AccountRead.Read({ me: ADA, failure: "none" })),
    ];

    expect(
      states.flatMap((state) =>
        accountRows(state).flatMap(({ code, shortcuts }) =>
          code === undefined && shortcuts === undefined ? [] : [state._tag],
        ),
      ),
    ).toEqual([]);
  });

  it("shows the e-mail address and the plan of the signed-in account", () => {
    const rows = accountRows(
      signedIn(AccountRead.Read({ me: ADA, failure: "none" })),
    );

    expect(
      rows.map(({ id, desc, warning }) => ({ id, desc, warning })),
    ).toEqual([
      {
        id: "settings_account_email",
        desc: "ada@example.edu",
        warning: undefined,
      },
      {
        id: "settings_account_plan",
        desc: planText(ADA),
        warning: undefined,
      },
      {
        id: "settings_account_sign_out",
        desc: "",
        warning: undefined,
      },
    ]);
  });

  it.each([
    ["while the account loads", AccountRead.Loading()],
    [
      "when the account was never read",
      AccountRead.Unread({ failure: "connection" }),
    ],
    ["beside the account", AccountRead.Read({ me: ADA, failure: "none" })],
  ])("offers the sign-out in the last row %s", (_case, account) => {
    expect(accountRows(signedIn(account)).at(-1)).toEqual({
      id: "settings_account_sign_out",
      name: m.settings_account_sign_out_name(),
      desc: "",
      action: {
        kind: "sign-out",
        label: m.settings_account_sign_out_action(),
        primary: false,
      },
    });
  });

  it("says that the account loads, with the sign-out as its one action, until the first read ends", () => {
    const loading = signedIn(AccountRead.Loading());
    const unread = signedIn(AccountRead.Unread({ failure: "other" }));

    expect(
      accountRows(loading).map(({ desc, warning }) => ({ desc, warning })),
    ).toEqual([
      { desc: m.settings_account_loading_desc(), warning: undefined },
      { desc: "", warning: undefined },
    ]);
    expect(actionsOf(loading)).toEqual(["sign-out"]);
    expect(accountRows(unread)).not.toEqual(accountRows(loading));
  });

  it("keeps the last account beside the failure line when a read failed", () => {
    const state = signedIn(AccountRead.Read({ me: ADA, failure: "other" }));

    expect(accountRows(state).map((row) => row.warning)).toEqual([
      m.settings_account_load_failed(),
      undefined,
      undefined,
    ]);
    expect(actionsOf(state)).toEqual(["refresh", "sign-out"]);
  });

  it("shows the failure line alone when the account was never read", () => {
    const state = signedIn(AccountRead.Unread({ failure: "other" }));

    expect(
      accountRows(state).map(({ desc, warning }) => ({ desc, warning })),
    ).toEqual([
      { desc: "", warning: m.settings_account_load_failed() },
      { desc: "", warning: undefined },
    ]);
    expect(actionsOf(state)).toEqual(["refresh", "sign-out"]);
  });

  it("names the connection only for a read that did not reach the cloud", () => {
    const state = signedIn(
      AccountRead.Read({ me: ADA, failure: "connection" }),
    );

    expect(accountRows(state)[0]?.warning).toBe(
      m.settings_account_load_failed_connection(),
    );
    expect(m.settings_account_load_failed()).not.toBe(
      m.settings_account_load_failed_connection(),
    );
  });

  it("tells a researcher whose sign-in ended to sign in again", () => {
    const state = AccountState.SignedOut({ notice: "ended" });

    expect(accountRows(state)[0]?.warning).toBe(
      m.settings_account_sign_in_ended(),
    );
    expect(actionsOf(state)).toEqual(["sign-in"]);
  });
});

describe("the plan line", () => {
  it.each([
    ["an account without a plan", null, m.settings_account_plan_none()],
    [
      "an account with an active plan",
      PLAN_UNTIL,
      m.settings_account_plan_until({ date: PLAN_UNTIL.getTime() }),
    ],
  ] as const)("names %s", (_case, planUntil, text) => {
    expect(planText({ ...ADA, planUntil })).toBe(text);
  });

  it("writes the last day of the plan in English", () => {
    expect(planText(ADA)).toMatch(/^Plan active until .*2099$/);
  });
});
