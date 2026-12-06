import { DateTime } from "effect";
import { describe, expect, it } from "vitest";

import type { Me } from "@zotlit/cloud-contract";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { planText } from "./page-model.ts";
import { accountMenu, attemptEndNotice, signInView } from "./sign-in-model.ts";
import type { SignedOutNotice } from "./state.ts";
import { AccountRead, AccountState } from "./state.ts";

const ADA: Me = {
  account: { id: "account-1", email: "ada@example.edu", name: "Ada" },
  planUntil: DateTime.toDateUtc(DateTime.makeUnsafe("2099-06-15T12:00:00Z")),
};
const CONFIG = {
  accountOrigin: "https://account.test",
  apiOrigin: "https://api.test",
  apiAudience: "https://api.test/",
  issuer: "https://account.test/api/auth",
};
const CODE = {
  userCode: "WDJBMJHT",
  verificationUri: "https://account.test/device",
  verificationUriComplete: "https://account.test/device?user_code=WDJBMJHT",
};

const browserAttempt = AccountState.SigningIn({
  attempt: { id: "state-1", config: CONFIG },
});
const codeAttempt = AccountState.SigningIn({
  attempt: { id: "state-1", config: CONFIG, code: CODE },
});
const signedOut = (notice: SignedOutNotice) =>
  AccountState.SignedOut({ notice });
const signedIn = (account: AccountRead) => AccountState.SignedIn({ account });

describe("the view of the Sign-in dialog", () => {
  it("offers the sign-in with no reason line while signed out", () => {
    expect(signInView(signedOut("none"))).toEqual({ kind: "start" });
  });

  it.each([
    ["cancelled", m.settings_account_sign_in_cancelled()],
    ["failed", m.settings_account_sign_in_failed()],
    ["ended", m.settings_account_sign_in_ended()],
    ["code-expired", m.settings_account_code_expired()],
  ] as const)(
    "gives the reason line of a %s sign-in with the sign-in",
    (notice, warning) => {
      expect(signInView(signedOut(notice))).toEqual({
        kind: "start",
        warning,
      });
    },
  );

  it("waits for the browser until a code is issued", () => {
    expect(signInView(browserAttempt)).toEqual({ kind: "waiting" });
  });

  it("shows the grouped code, its address and the link with the code", () => {
    expect(signInView(codeAttempt)).toEqual({
      kind: "code",
      code: "WDJB-MJHT",
      address: "https://account.test/device",
      link: "https://account.test/device?user_code=WDJBMJHT",
    });
  });

  it("is done when signed in", () => {
    expect(signInView(signedIn(AccountRead.Loading()))).toEqual({
      kind: "done",
    });
  });
});

describe("the account Menu", () => {
  it("is not given before the sign-in ends", () => {
    expect(accountMenu(signedOut("none"))).toBeUndefined();
    expect(accountMenu(browserAttempt)).toBeUndefined();
  });

  it("says that the account loads and offers only the sign-out", () => {
    expect(accountMenu(signedIn(AccountRead.Loading()))).toEqual({
      lines: [m.settings_account_loading_desc()],
      items: [
        {
          kind: "sign-out",
          label: m.settings_account_sign_out_action(),
          icon: "log-out",
        },
      ],
    });
  });

  it("names the e-mail address and the plan, then Check again, Manage account and Sign out", () => {
    expect(
      accountMenu(signedIn(AccountRead.Read({ me: ADA, failure: "none" }))),
    ).toEqual({
      lines: ["ada@example.edu", planText(ADA)],
      items: [
        {
          kind: "refresh",
          label: m.settings_account_refresh_action(),
          icon: "refresh-cw",
        },
        {
          kind: "manage-account",
          label: m.account_menu_manage_action(),
          icon: "external-link",
        },
        {
          kind: "sign-out",
          label: m.settings_account_sign_out_action(),
          icon: "log-out",
        },
      ],
    });
  });

  it("puts the failure line first and keeps Check again after a failed read", () => {
    const read = accountMenu(
      signedIn(AccountRead.Read({ me: ADA, failure: "connection" })),
    );
    const unread = accountMenu(
      signedIn(AccountRead.Unread({ failure: "other" })),
    );

    expect(read?.lines).toEqual([
      m.settings_account_load_failed_connection(),
      "ada@example.edu",
      planText(ADA),
    ]);
    expect(unread?.lines).toEqual([m.settings_account_load_failed()]);
    expect(unread?.items.map(({ kind }) => kind)).toEqual([
      "refresh",
      "manage-account",
      "sign-out",
    ]);
  });
});

describe("the notice at the end of a code sign-in", () => {
  it.each([true, false])(
    "says signed in after the code was allowed, with the dialog open: %s",
    (dialogOpen) => {
      expect(
        attemptEndNotice(
          codeAttempt,
          signedIn(AccountRead.Loading()),
          dialogOpen,
        ),
      ).toBe(m.notice_account_signed_in());
    },
  );

  it.each([
    ["code-expired", m.settings_account_code_expired()],
    ["failed", m.notice_account_sign_in_failed()],
    ["cancelled", m.notice_account_sign_in_cancelled()],
  ] as const)(
    "gives the reason of a %s code only while the dialog is closed",
    (notice, text) => {
      expect(attemptEndNotice(codeAttempt, signedOut(notice), false)).toBe(
        text,
      );
      expect(
        attemptEndNotice(codeAttempt, signedOut(notice), true),
      ).toBeUndefined();
    },
  );

  it("gives none for a Cancel in the plugin", () => {
    expect(
      attemptEndNotice(codeAttempt, signedOut("none"), false),
    ).toBeUndefined();
  });

  it("gives none at the end of a browser sign-in, whose callback shows its own notice", () => {
    expect(
      attemptEndNotice(browserAttempt, signedIn(AccountRead.Loading()), false),
    ).toBeUndefined();
    expect(
      attemptEndNotice(browserAttempt, signedOut("failed"), false),
    ).toBeUndefined();
  });
});
