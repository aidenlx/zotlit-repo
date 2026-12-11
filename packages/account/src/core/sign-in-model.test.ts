import { DateTime, Option } from "effect";
import { describe, expect, it } from "vitest";

import { AccountId } from "@zotlit/cloud-contract";
import type { Account as CloudAccount } from "@zotlit/cloud-contract";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { AccountPage } from "./cloud.ts";
import {
  attemptEndNotice,
  callbackNotice,
  closesDialog,
  entryAction,
  revealsAccountRow,
  signInView,
  startEndNotice,
} from "./sign-in-model.ts";
import type { CallbackFailure, SignedOutNotice } from "./state.ts";
import {
  AccountRead,
  AccountState,
  CallbackOutcome,
  Via,
  Warning,
} from "./state.ts";

const ADA: CloudAccount = {
  object: "account",
  id: AccountId.make("account-1"),
  email: "ada@example.edu",
  name: "Ada",
  plan_ends_at: DateTime.toDateUtc(DateTime.makeUnsafe("2099-06-15T12:00:00Z")),
};
const CONFIG = {
  accountOrigin: "https://account.test",
  apiOrigin: "https://api.test",
  apiAudience: "https://api.test/",
  issuer: "https://account.test/api/auth",
};
const CODE = {
  userCode: "WDJBMJHT",
  verificationUri: "https://account.test/device" as AccountPage,
  verificationUriComplete:
    "https://account.test/device?user_code=WDJBMJHT" as AccountPage,
};

const RETRY_AT = DateTime.toEpochMillis(
  DateTime.makeUnsafe("2026-12-07T09:30:00Z"),
);

const attemptVia = (via: Via) =>
  AccountState.SigningIn({ attempt: { id: "state-1", config: CONFIG, via } });
const browserAttempt = attemptVia(Via.Browser());
const gettingCode = attemptVia(Via.Getting());
const codeAttempt = attemptVia(Via.Shown({ code: CODE }));
const refusedCode = (wait: "running" | "ended") =>
  attemptVia(Via.Refused({ kind: "limit", retryAt: RETRY_AT, wait }));
const signedOut = (notice: SignedOutNotice) =>
  AccountState.SignedOut({ notice, revocationPending: false });
const signedIn = (account: AccountRead) => AccountState.SignedIn({ account });

describe("the view of the Sign-in dialog", () => {
  it.each([
    "none",
    "cancelled",
    "failed",
    "endedByServer",
    "codeExpired",
    "codeAnswerLost",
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

  it("says that it gets a code until the cloud answers", () => {
    expect(signInView(gettingCode)).toEqual({ kind: "getting" });
  });

  it("shows the time to try again after a refused code, with Try again off until then", () => {
    expect(signInView(refusedCode("running"))).toEqual({
      kind: "refused",
      text: m.account_sign_in_code_refused({ time: RETRY_AT }),
      tryAgain: "off",
    });
    expect(signInView(refusedCode("ended"))).toEqual({
      kind: "refused",
      text: m.account_sign_in_code_refused({ time: RETRY_AT }),
      tryAgain: "on",
    });
  });

  it("shows that the cloud is not available, not too many codes, after a 503 to the code request", () => {
    expect(
      signInView(
        attemptVia(
          Via.Refused({
            kind: "unavailable",
            retryAt: RETRY_AT,
            wait: "running",
          }),
        ),
      ),
    ).toEqual({
      kind: "refused",
      text: m.settings_account_unavailable({ time: RETRY_AT }),
      tryAgain: "off",
    });
  });

  it.each([
    ["too many codes", "limit", m.account_sign_in_code_refused],
    ["an unavailable cloud", "unavailable", m.settings_account_unavailable],
  ] as const)(
    "rounds the time to try again after %s up to the next minute",
    (_, kind, message) => {
      expect(
        signInView(
          attemptVia(
            Via.Refused({
              kind,
              retryAt: DateTime.toEpochMillis(
                DateTime.makeUnsafe("2026-12-07T09:01:30Z"),
              ),
              wait: "running",
            }),
          ),
        ),
      ).toEqual({
        kind: "refused",
        text: message({
          time: DateTime.toEpochMillis(
            DateTime.makeUnsafe("2026-12-07T09:02:00Z"),
          ),
        }),
        tryAgain: "off",
      });
    },
  );

  it("is done when signed in", () => {
    expect(
      signInView(signedIn(AccountRead.Loading({ last: Option.none() }))),
    ).toEqual({
      kind: "done",
    });
  });
});

describe("the close of the Sign-in dialog", () => {
  it.each([browserAttempt, codeAttempt])(
    "closes when the sign-in succeeds",
    (before) => {
      expect(
        closesDialog(
          before,
          signedIn(AccountRead.Loading({ last: Option.none() })),
        ),
      ).toBe(true);
    },
  );

  it("closes with no notice when the code request gets no answer (CodeAnswerLost)", () => {
    const after = signedOut("codeAnswerLost");
    expect(closesDialog(gettingCode, after)).toBe(true);
    expect(startEndNotice(gettingCode, after)).toBeUndefined();
    expect(attemptEndNotice(gettingCode, after)).toBeUndefined();
  });

  it.each<[string, AccountState, AccountState]>([
    ["a failed code request", gettingCode, signedOut("failed")],
    ["an expired code", codeAttempt, signedOut("codeExpired")],
    ["a refused code", gettingCode, refusedCode("running")],
    ["a Cancel of a browser sign-in", browserAttempt, signedOut("cancelled")],
  ])("stays open with the next view after %s", (_, before, after) => {
    expect(closesDialog(before, after)).toBe(false);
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
    ["codeExpired", m.settings_account_code_expired()],
    ["failed", m.notice_account_sign_in_failed()],
  ] as const)("gives the reason of a %s code", (notice, text) => {
    expect(attemptEndNotice(codeAttempt, signedOut(notice))).toBe(text);
  });

  it("gives none for a Cancel of the code in the plugin, which closes the dialog", () => {
    expect(
      attemptEndNotice(codeAttempt, signedOut("cancelled")),
    ).toBeUndefined();
  });

  it.each([
    ["while it gets a code", gettingCode],
    ["after a refused code", refusedCode("ended")],
  ] as const)("gives none for a Cancel %s", (_case, before) => {
    expect(attemptEndNotice(before, signedOut("cancelled"))).toBeUndefined();
  });

  it("says the sign-in is cancelled after a Cancel of a browser sign-in in the plugin", () => {
    expect(attemptEndNotice(browserAttempt, signedOut("cancelled"))).toBe(
      m.notice_account_sign_in_cancelled(),
    );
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

const loading = signedIn(AccountRead.Loading({ last: Option.none() }));
const failedWith = (reason: CallbackFailure) =>
  CallbackOutcome.Failed({ reason });

describe("the notice of a callback", () => {
  it("says signed in after the exchange", () => {
    expect(callbackNotice(CallbackOutcome.SignedIn(), loading)).toBe(
      m.notice_account_signed_in(),
    );
  });

  it.each([
    ["the server ended the session", signedOut("endedByServer")],
    ["the person signed out", signedOut("none")],
  ] as const)(
    "gives none after the exchange when the vault is signed out again because %s",
    (_case, state) => {
      expect(callbackNotice(CallbackOutcome.SignedIn(), state)).toBeUndefined();
    },
  );

  it.each([
    ["refused", m.notice_account_sign_in_failed()],
    ["exchange", m.notice_account_sign_in_failed()],
    ["issuer", m.notice_account_sign_in_failed()],
    ["expired", m.notice_account_sign_in_link_expired()],
    ["used", m.notice_account_sign_in_link_used()],
    ["unknown-state", m.notice_account_sign_in_link_unknown()],
  ] as const)(
    "gives the notice of a %s failure while signed out",
    (reason, text) => {
      expect(callbackNotice(failedWith(reason), signedOut("none"))).toBe(text);
    },
  );

  it("says the person cancelled the sign-in in Obsidian when its callback comes", () => {
    expect(
      callbackNotice(CallbackOutcome.Withdrawn(), signedOut("cancelled")),
    ).toBe(m.notice_account_sign_in_withdrawn());
  });

  it("gives none in the vault that did not start the sign-in", () => {
    expect(
      callbackNotice(failedWith("other-vault"), signedOut("none")),
    ).toBeUndefined();
    expect(callbackNotice(failedWith("other-vault"), loading)).toBeUndefined();
  });

  it("gives none for an unknown link while the vault is signed in", () => {
    expect(
      callbackNotice(failedWith("unknown-state"), loading),
    ).toBeUndefined();
  });

  it("says the person cancelled the sign-in in Obsidian also while the vault is signed in", () => {
    expect(callbackNotice(CallbackOutcome.Withdrawn(), loading)).toBe(
      m.notice_account_sign_in_withdrawn(),
    );
  });

  it("keeps the used-link notice while signed in, which says to sign in only if ZotLit is not signed in", () => {
    expect(callbackNotice(failedWith("used"), loading)).toBe(
      m.notice_account_sign_in_link_used(),
    );
  });
});
