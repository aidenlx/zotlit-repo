import { DateTime, Option } from "effect";
import { describe, expect, it } from "vitest";

import type { Me } from "@zotlit/cloud-contract";
import * as m from "@zotlit/plugin-messages/messages.ts";

import {
  attemptEndNotice,
  entryAction,
  revealsAccountRow,
  signInView,
  startEndNotice,
} from "./sign-in-model.ts";
import type { SignedOutNotice } from "./state.ts";
import { AccountRead, AccountState, Warning } from "./state.ts";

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
  it.each([
    "none",
    "cancelled",
    "failed",
    "endedByServer",
    "code-expired",
  ] as const)(
    "offers the sign-in with no reason line, which the notice gives, after a %s end",
    (notice) => {
      expect(signInView(signedOut(notice))).toEqual({ kind: "start" });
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
    expect(
      signInView(signedIn(AccountRead.Loading({ last: Option.none() }))),
    ).toEqual({
      kind: "done",
    });
  });
});

describe("a press on an account entry", () => {
  it.each([
    ["signed out", signedOut("none"), "sign-in"],
    ["a browser sign-in waits", browserAttempt, "sign-in"],
    ["a code sign-in waits", codeAttempt, "sign-in"],
    [
      "the account loads",
      signedIn(AccountRead.Loading({ last: Option.none() })),
      "reveal-account-row",
    ],
    [
      "the account was read",
      signedIn(AccountRead.Read({ me: ADA, warning: Warning.None() })),
      "reveal-account-row",
    ],
    [
      "the account was never read",
      signedIn(AccountRead.Unread({ warning: Warning.Other() })),
      "reveal-account-row",
    ],
  ] as const)("while %s gives %s", (_case, state, action) => {
    expect(entryAction(state)).toBe(action);
  });
});

describe("the account row after a sign-in", () => {
  it.each([browserAttempt, codeAttempt])(
    "is revealed when the sign-in that the settings started ends signed in %#",
    (attempt) => {
      expect(
        revealsAccountRow(
          attempt,
          signedIn(AccountRead.Loading({ last: Option.none() })),
          {
            startedInSettings: true,
            desktop: true,
          },
        ),
      ).toBe(true);
    },
  );

  it.each([browserAttempt, codeAttempt])(
    "is not revealed on Mobile when the sign-in that the settings started ends signed in %#",
    (attempt) => {
      expect(
        revealsAccountRow(
          attempt,
          signedIn(AccountRead.Loading({ last: Option.none() })),
          {
            startedInSettings: true,
            desktop: false,
          },
        ),
      ).toBe(false);
    },
  );

  it("is not revealed when the sign-in started in the Library View or the command", () => {
    expect(
      revealsAccountRow(
        browserAttempt,
        signedIn(AccountRead.Loading({ last: Option.none() })),
        {
          startedInSettings: false,
          desktop: true,
        },
      ),
    ).toBe(false);
  });

  it.each([
    ["a failed sign-in", browserAttempt, signedOut("failed")],
    ["a cancelled code", codeAttempt, signedOut("cancelled")],
    [
      "a read of the account",
      signedIn(AccountRead.Loading({ last: Option.none() })),
      signedIn(AccountRead.Read({ me: ADA, warning: Warning.None() })),
    ],
  ] as const)("is not revealed after %s", (_case, before, after) => {
    expect(
      revealsAccountRow(before, after, {
        startedInSettings: true,
        desktop: true,
      }),
    ).toBe(false);
  });
});

describe("the notice of a sign-in that ends while it starts", () => {
  it("says the sign-in failed when the page or the code could not be had", () => {
    expect(startEndNotice(browserAttempt, signedOut("failed"))).toBe(
      m.notice_account_sign_in_failed(),
    );
    expect(startEndNotice(signedOut("none"), signedOut("failed"))).toBe(
      m.notice_account_sign_in_failed(),
    );
  });

  it("gives none when the start left the state as it was", () => {
    const failed = signedOut("failed");
    expect(startEndNotice(failed, failed)).toBeUndefined();
  });

  it.each([
    ["waits for the browser", browserAttempt],
    ["shows a code", codeAttempt],
    ["was cancelled", signedOut("cancelled")],
  ] as const)("gives none when the sign-in %s", (_case, after) => {
    expect(startEndNotice(signedOut("none"), after)).toBeUndefined();
  });
});

describe("the notice at the end of a code sign-in", () => {
  it("says signed in after the code was allowed", () => {
    expect(
      attemptEndNotice(
        codeAttempt,
        signedIn(AccountRead.Loading({ last: Option.none() })),
      ),
    ).toBe(m.notice_account_signed_in());
  });

  it.each([
    ["code-expired", m.settings_account_code_expired()],
    ["failed", m.notice_account_sign_in_failed()],
    ["cancelled", m.notice_account_sign_in_cancelled()],
  ] as const)("gives the reason of a %s code", (notice, text) => {
    expect(attemptEndNotice(codeAttempt, signedOut(notice))).toBe(text);
  });

  it("gives none for a Cancel in the plugin", () => {
    expect(attemptEndNotice(codeAttempt, signedOut("none"))).toBeUndefined();
  });

  it("gives none at the end of a browser sign-in, whose callback shows its own notice", () => {
    expect(
      attemptEndNotice(
        browserAttempt,
        signedIn(AccountRead.Loading({ last: Option.none() })),
      ),
    ).toBeUndefined();
    expect(
      attemptEndNotice(browserAttempt, signedOut("failed")),
    ).toBeUndefined();
  });
});
